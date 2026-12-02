import { useEffect, useRef } from 'react';
import type { ConversationUpdate } from '@gather/contracts';
import type { RoomCameraTrack } from './proximity-audio-session';

function CameraVideo({ camera, name }: { camera: RoomCameraTrack; name: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const { track } = camera;
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    track.attach(video);
    void video.play().catch(() => undefined);
    return () => {
      track.detach(video);
      video.srcObject = null;
    };
  }, [track]);

  return <video ref={ref} aria-label={`${name}'s camera`} autoPlay muted playsInline />;
}

export function OfficeMeetingView({
  participants,
  localId,
  cameraTracks,
  speakingIds,
}: {
  participants: ConversationUpdate['participants'];
  localId: string;
  cameraTracks: readonly RoomCameraTrack[];
  speakingIds: readonly string[];
}) {
  const cameras = new Map(cameraTracks.map((camera) => [camera.identity, camera]));
  return (
    <ul className="office-meeting-participants" aria-label="Meeting video tiles">
      {participants.map(({ participationId, displayName }) => {
        const camera = cameras.get(participationId);
        const ownTile = participationId === localId;
        const initials = displayName
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((part) => Array.from(part)[0])
          .join('');
        return (
          <li
            className="office-meeting-tile"
            key={participationId}
            data-speaking={speakingIds.includes(participationId)}
            data-local={ownTile}
          >
            {camera ? (
              <CameraVideo camera={camera} name={displayName} />
            ) : (
              <span className="office-meeting-avatar" aria-hidden="true">
                {initials}
              </span>
            )}
            <span className="office-meeting-participant-name">
              {displayName}
              {ownTile ? ' (you)' : ''}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
