import { useState } from 'react';
import { DoorClosed, Lock, LockOpen, X } from 'lucide-react';
import type { RoomAccess, RoomEntryRequest } from '@gather/contracts';
import type { OfficeClient } from './office-client';

const entryMessages = {
  pending: 'Waiting for approval',
  approved: 'Approved. You can enter the room.',
  declined: 'Entry declined',
  expired: 'Request expired. Try entering again.',
  cancelled: 'Request cancelled',
  unlocked: 'The door is unlocked. You can enter.',
  entered: '',
} satisfies Record<RoomEntryRequest['status'], string>;

export function RoomAccessControls({
  participationId,
  rooms,
  entries,
  client,
}: {
  participationId: string;
  rooms: RoomAccess['rooms'];
  entries: readonly RoomEntryRequest[];
  client: OfficeClient;
}) {
  const room = rooms.find(
    (room) => room.kind !== 'meeting' && room.managerParticipationId === participationId,
  );
  const requests = entries.filter(
    ({ audience, status }) => audience === 'manager' && status === 'pending',
  );
  const visitor = entries.find(({ audience }) => audience === 'requester');
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState('');
  const [dismissed, setDismissed] = useState('');

  async function run(key: string, action: () => Promise<void>) {
    setPending(key);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(
        cause instanceof Error && ['conflict', 'stale_version'].includes(cause.message)
          ? 'Room access changed. Try again.'
          : 'Could not update room access. Try again.',
      );
    } finally {
      setPending(undefined);
    }
  }

  const lockLabel = room?.kind === 'private-office' ? 'desk' : 'room';
  const lockAction = `${room?.locked ? 'Unlock' : 'Lock'} ${lockLabel}`;
  const visitorStatus = visitor && entryMessages[visitor.status];
  return (
    <div className="room-access-overlay">
      {room && (
        <div className="room-lock-controls">
          <span className="room-lock-label">
            <DoorClosed size={13} aria-hidden="true" />
            {room.label}
          </span>
          <button
            type="button"
            className="room-lock-toggle"
            aria-label={lockAction}
            aria-pressed={room.locked}
            disabled={pending === room.roomId}
            onClick={() =>
              void run(room.roomId, () =>
                client.setRoomLock(room.roomId, !room.locked, room.version),
              )
            }
          >
            {room.locked ? <Lock size={14} /> : <LockOpen size={14} />}
            <span className="room-lock-tooltip" aria-hidden="true">
              {lockAction}
            </span>
          </button>
        </div>
      )}
      {requests.length > 0 && (
        <section className="room-entry-requests" aria-label="Room entry requests">
          {requests.map((request) => (
            <div className="room-entry-card" key={request.requestId}>
              <p role="status">
                <strong>{request.requesterName}</strong> wants to enter {request.roomLabel}.
              </p>
              <div className="room-entry-actions">
                <button
                  type="button"
                  aria-label={`Decline ${request.requesterName}`}
                  disabled={pending === request.requestId}
                  onClick={() =>
                    void run(request.requestId, () =>
                      client.respondToRoomEntry(request.requestId, 'decline'),
                    )
                  }
                >
                  Decline
                </button>
                <button
                  type="button"
                  aria-label={`Approve ${request.requesterName}`}
                  disabled={pending === request.requestId}
                  onClick={() =>
                    void run(request.requestId, () =>
                      client.respondToRoomEntry(request.requestId, 'approve'),
                    )
                  }
                >
                  Approve
                </button>
              </div>
            </div>
          ))}
        </section>
      )}
      {visitor && visitorStatus && dismissed !== `${visitor.requestId}:${visitor.status}` && (
        <div className="room-entry-card room-entry-visitor">
          <p role="status">
            <strong>{visitor.roomLabel}</strong>
            <span>{visitorStatus}</span>
          </p>
          {visitor.status === 'pending' ? (
            <button
              type="button"
              disabled={pending === visitor.requestId}
              onClick={() =>
                void run(visitor.requestId, () =>
                  client.respondToRoomEntry(visitor.requestId, 'cancel'),
                )
              }
            >
              Cancel
            </button>
          ) : (
            <button
              type="button"
              aria-label="Dismiss entry status"
              onClick={() => setDismissed(`${visitor.requestId}:${visitor.status}`)}
            >
              <X size={15} />
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="room-entry-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
