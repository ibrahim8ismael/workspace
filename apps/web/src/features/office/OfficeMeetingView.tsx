import { useEffect, useRef } from 'react';
import type { ConversationUpdate } from '@gather/contracts';
import type { ProximityRemoteVideoTrack, ProximityVideoTrack } from './proximity-audio-session';

function CameraVideo({ track, name }: { track: ProximityVideoTrack; name: string }) {
  const ref = useRef<HTMLVideoElement>(null);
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
  localCameraTrack,
  remoteVideoTracks,
  speakingIds,
}: {
  participants: ConversationUpdate['participants'];
  localId: string;
  localCameraTrack: ProximityVideoTrack | null;
  remoteVideoTracks: readonly ProximityRemoteVideoTrack[];
  speakingIds: readonly string[];
}) {
  return (
    <ul className="office-meeting-participants" aria-label="Meeting video tiles">
      {participants.map(({ participationId, displayName }) => {
        const ownTile = participationId === localId;
        const camera = ownTile
          ? localCameraTrack
          : remoteVideoTracks.find(({ identity, muted }) => identity === participationId && !muted)
              ?.track;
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
              <CameraVideo track={camera} name={displayName} />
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
