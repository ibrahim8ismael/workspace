import type { Model } from 'mongoose';
import { z } from 'zod';
import {
  auditMirrorDigest,
  auditMirrorProjection,
  type AuditMirrorOutboxRecord,
} from './audit.service.js';

const RECEIPT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const ACKNOWLEDGEMENT_LIMIT = 4096;
const acknowledgementSchema = z
  .object({ eventId: z.uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();

async function readAcknowledgement(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  try {
    const data = new Uint8Array(ACKNOWLEDGEMENT_LIMIT);
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > data.length) return null;
      data.set(value, offset);
      offset += value.length;
    }
    return acknowledgementSchema.parse(
      JSON.parse(new TextDecoder().decode(data.subarray(0, offset))),
    );
  } finally {
    await reader.cancel();
  }
}

export class AuditMirrorDispatcher {
  private readonly baseUrl: URL;

  constructor(
    private readonly outbox: Model<AuditMirrorOutboxRecord>,
    destination: string,
    private readonly token: string,
    private readonly send: typeof fetch = fetch,
  ) {
    const url = new URL(destination);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !token ||
      !/^[A-Za-z0-9._~+/-]+=*$/.test(token)
    ) {
      throw new Error('Audit mirror requires an HTTPS destination and a bearer credential');
    }
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    this.baseUrl = url;
  }

  async dispatch(signal?: AbortSignal) {
    const events = await this.outbox
      .find({
        state: 'pending',
        $or: [{ nextAttemptAt: { $lte: new Date() } }, { nextAttemptAt: { $exists: false } }],
      })
      .sort({ nextAttemptAt: 1, createdAt: 1 })
      .limit(20)
      .lean();
    let acknowledged = 0;
    for (const event of events) {
      if (signal?.aborted) break;
      const match = { _id: event._id, state: 'pending', digest: event.digest } as const;
      const failure = await this.deliver(event, signal);
      if (signal?.aborted) break;
      if (failure) {
        const delay = Math.min(60 * 60_000, 5_000 * 2 ** Math.min(event.attempts ?? 0, 10));
        await this.outbox.updateOne(match, {
          $inc: { attempts: 1 },
          $set: { lastFailure: failure },
          $max: { nextAttemptAt: new Date(Date.now() + delay) },
        });
        if (failure === 'integrity-conflict') console.error('Audit mirror integrity conflict');
        continue;
      }
      const now = new Date();
      const result = await this.outbox.updateOne(match, {
        $set: {
          state: 'acknowledged',
          acknowledgedAt: now,
          expiresAt: new Date(now.getTime() + RECEIPT_RETENTION_MS),
        },
        $unset: { nextAttemptAt: '', lastFailure: '' },
      });
      acknowledged += result.modifiedCount;
    }
    return { attempted: events.length, acknowledged };
  }

  private async deliver(event: AuditMirrorOutboxRecord, signal?: AbortSignal) {
    const projection = auditMirrorProjection(event);
    if (
      projection.schemaVersion !== 1 ||
      event.eventId !== event._id ||
      !acknowledgementSchema.safeParse({ eventId: event.eventId, digest: event.digest }).success ||
      auditMirrorDigest(projection) !== event.digest
    )
      return 'integrity-conflict';

    const timeout = AbortSignal.timeout(5_000);
    let response: Response;
    try {
      response = await this.send(new URL(event.eventId, this.baseUrl), {
        method: 'PUT',
        redirect: 'error',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...projection, digest: event.digest }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      return 'transport-failure';
    }
    if (response.status !== 200 && response.status !== 201) {
      await response.body?.cancel().catch(() => {});
      return response.status === 409 ? 'integrity-conflict' : 'destination-rejected';
    }
    try {
      const ack = await readAcknowledgement(response);
      if (ack?.eventId !== event.eventId || ack.digest !== event.digest)
        return 'invalid-acknowledgement';
    } catch {
      return 'invalid-acknowledgement';
    }
    return null;
  }
}
