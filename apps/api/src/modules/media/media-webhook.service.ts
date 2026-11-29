import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WebhookReceiver } from 'livekit-server-sdk';
import type { ApiEnvironment } from '../../platform/config/environment.js';
import { DatabaseService } from '../../platform/database/database.service.js';
import { fail, invariant } from '../../platform/http/errors.js';
import { MediaMeetingScreenShareLifecycleService } from './media-meeting-screen-share-lifecycle.service.js';
import type { MediaWebhookDisposition } from './media-webhook.models.js';
import { MEDIA_WEBHOOK_RETENTION_SECONDS, MediaWebhookModels } from './media-webhook.models.js';

const OBSERVED_EVENTS = new Set([
  'room_started',
  'room_finished',
  'participant_joined',
  'participant_left',
  'participant_connection_aborted',
  'track_published',
  'track_unpublished',
]);

interface VerifiedLiveKitEvent {
  id?: unknown;
  event?: unknown;
  createdAt?: unknown;
  room?: { name?: unknown } | null;
  participant?: { identity?: unknown; sid?: unknown } | null;
  track?: { name?: unknown; source?: unknown } | null;
}

function isDuplicateKeyError(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

@Injectable()
export class MediaWebhookService {
  constructor(
    @Inject(MediaWebhookModels) private readonly observations: MediaWebhookModels,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(MediaMeetingScreenShareLifecycleService)
    private readonly screenShareLifecycle: MediaMeetingScreenShareLifecycleService,
    private readonly config: ConfigService<ApiEnvironment, true>,
  ) {}

  async receive(rawBody: Buffer, authorization: string | undefined) {
    const apiKey = this.config.get('LIVEKIT_API_KEY', { infer: true });
    const apiSecret = this.config.get('LIVEKIT_API_SECRET', { infer: true });
    invariant(apiKey && apiSecret, 503, 'media_unavailable');
    invariant(rawBody.length > 0 && rawBody.length <= 64 * 1024, 400, 'validation_failed');

    let event: VerifiedLiveKitEvent;
    try {
      const verified = await new WebhookReceiver(apiKey, apiSecret).receive(
        rawBody.toString('utf8'),
        authorization,
      );
      event = verified as VerifiedLiveKitEvent;
    } catch {
      fail(401, 'unauthorized');
    }

    if (typeof event.event !== 'string' || !OBSERVED_EVENTS.has(event.event))
      return { disposition: 'ignored' as const };

    invariant(typeof event.id === 'string' && event.id.length <= 128, 400, 'validation_failed');
    invariant(
      typeof event.room?.name === 'string' &&
        event.room.name.length > 0 &&
        event.room.name.length <= 256,
      400,
      'validation_failed',
    );
    const occurredAtSeconds = Number(event.createdAt);
    invariant(
      Number.isSafeInteger(occurredAtSeconds) && occurredAtSeconds > 0,
      400,
      'validation_failed',
    );
    const occurredAt = new Date(occurredAtSeconds * 1000);
    invariant(Number.isFinite(occurredAt.getTime()), 400, 'validation_failed');
    invariant(
      event.participant?.identity === undefined ||
        (typeof event.participant.identity === 'string' &&
          event.participant.identity.length > 0 &&
          event.participant.identity.length <= 256),
      400,
      'validation_failed',
    );
    invariant(
      event.participant?.sid === undefined ||
        (typeof event.participant.sid === 'string' && event.participant.sid.length <= 256),
      400,
      'validation_failed',
    );
    invariant(
      event.track === undefined ||
        event.track === null ||
        ((event.track.name === undefined ||
          (typeof event.track.name === 'string' && event.track.name.length <= 256)) &&
          (event.track.source === undefined ||
            typeof event.track.source === 'number' ||
            typeof event.track.source === 'string')),
      400,
      'validation_failed',
    );

    const now = new Date();
    const retentionMs = MEDIA_WEBHOOK_RETENTION_SECONDS * 1000;
    if (occurredAt.getTime() <= now.getTime() - retentionMs) {
      return { disposition: 'ignored' as const };
    }

    await this.screenShareLifecycle.reconcileWebhook({
      eventName: event.event,
      roomName: event.room.name as string,
      occurredAt: occurredAt.getTime(),
      ...(typeof event.participant?.identity === 'string'
        ? { participantIdentity: event.participant.identity }
        : {}),
      ...(typeof event.participant?.sid === 'string' && event.participant.sid.length > 0
        ? { participantSid: event.participant.sid }
        : {}),
      ...(event.track && typeof event.track.name === 'string'
        ? {
            track: {
              name: event.track.name,
              ...(event.track.source !== undefined ? { source: event.track.source } : {}),
            },
          }
        : {}),
    });

    const expiresAt = new Date(now.getTime() + retentionMs);
    const participantIdentity = event.participant?.identity as string | undefined;
    const store = () =>
      this.db.transaction(async (session) => {
        const duplicate = await this.observations.events.findById(event.id).session(session).lean();
        if (duplicate) return { disposition: 'duplicate' as const };

        const roomName = event.room!.name as string;
        const cursor = await this.observations.roomCursors
          .findById(roomName)
          .session(session)
          .lean();
        let disposition: MediaWebhookDisposition;
        if (!cursor) {
          disposition = 'advanced';
          await this.observations.roomCursors.create(
            [
              {
                _id: roomName,
                eventId: event.id as string,
                eventName: event.event as string,
                occurredAt,
                updatedAt: now,
              },
            ],
            { session },
          );
        } else {
          const elapsed = occurredAt.getTime() - cursor.occurredAt.getTime();
          disposition = elapsed > 0 ? 'advanced' : elapsed < 0 ? 'late' : 'same_time';
          const updated = await this.observations.roomCursors.updateOne(
            { _id: roomName, occurredAt: cursor.occurredAt },
            {
              $max: { updatedAt: now },
              ...(elapsed > 0 && {
                $set: { eventId: event.id as string, eventName: event.event as string, occurredAt },
              }),
            },
            { session },
          );
          invariant(updated.matchedCount === 1, 409, 'conflict');
        }

        await this.observations.events.create(
          [
            {
              _id: event.id as string,
              eventName: event.event as string,
              roomName,
              ...(participantIdentity ? { participantIdentity } : {}),
              occurredAt,
              receivedAt: now,
              expiresAt,
              disposition,
            },
          ],
          { session },
        );
        return { disposition };
      });
    try {
      return await store();
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      return store();
    }
  }
}
