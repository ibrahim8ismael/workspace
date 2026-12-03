import { useState } from 'react';
import { DoorClosed, Lock, LockOpen, X } from 'lucide-react';
import { OFFICE_LIMITS } from '@gather/contracts';
import type {
  RoomAccess,
  RoomEntryRequest,
  RoomItemsChange,
  TemporaryRoomItems,
} from '@gather/contracts';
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
  ownedRoomItems,
  client,
}: {
  participationId: string;
  rooms: RoomAccess['rooms'];
  entries: readonly RoomEntryRequest[];
  ownedRoomItems?: TemporaryRoomItems['rooms'][number];
  client: OfficeClient;
}) {
  const room = rooms.find(
    (room) => room.kind !== 'meeting' && room.managerParticipationId === participationId,
  );
  const roomItems = room && ownedRoomItems?.roomId === room.roomId ? ownedRoomItems : undefined;
  const requests = entries.filter(
    ({ audience, status }) => audience === 'manager' && status === 'pending',
  );
  const visitor = entries.find(({ audience }) => audience === 'requester');
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState('');
  const [dismissed, setDismissed] = useState('');

  async function run(
    key: string,
    action: () => Promise<void>,
    failure = 'Could not update room access. Try again.',
  ) {
    setPending(key);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(
        cause instanceof Error && ['conflict', 'stale_version'].includes(cause.message)
          ? 'The room changed. Try again.'
          : failure,
      );
    } finally {
      setPending(undefined);
    }
  }

  function changeItems(items: NonNullable<typeof roomItems>, action: RoomItemsChange['action']) {
    void run(
      items.roomId,
      () =>
        client.changeRoomItems({ roomId: items.roomId, action, expectedVersion: items.version }),
      action === 'clean'
        ? 'Could not clean this desk. Try again while inside your room.'
        : 'Could not place the plant. Try another tile inside your room.',
    );
  }

  const lockAction = room?.locked ? 'Unlock room' : 'Lock room';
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
            data-locked={room.locked}
            disabled={pending === room.roomId}
            onClick={() =>
              void run(room.roomId, () =>
                client.setRoomLock(room.roomId, !room.locked, room.version),
              )
            }
          >
            {room.locked ? <Lock size={15} aria-hidden /> : <LockOpen size={15} aria-hidden />}
            {lockAction}
          </button>
          {roomItems && (
            <div className="room-item-controls" role="group" aria-label="Temporary room items">
              <button
                type="button"
                className="room-lock-toggle"
                disabled={
                  pending === room.roomId ||
                  roomItems.items.length >= OFFICE_LIMITS.maxTemporaryItemsPerRoom
                }
                onClick={() => changeItems(roomItems, 'place')}
              >
                Place plant
              </button>
              <button
                type="button"
                className="room-lock-toggle"
                disabled={pending === room.roomId || roomItems.items.length === 0}
                onClick={() => changeItems(roomItems, 'clean')}
              >
                Clean Desk
              </button>
              <span role="status" className="room-lock-label">
                {roomItems.items.length} temporary {roomItems.items.length === 1 ? 'item' : 'items'}
              </span>
            </div>
          )}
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
