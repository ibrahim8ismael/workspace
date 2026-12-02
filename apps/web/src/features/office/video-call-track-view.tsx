import { useEffect, useRef } from 'react';
import type { ProximityVideoTrack } from './proximity-audio-session';

type Props = {
  track: ProximityVideoTrack | null;
  label: string;
  muted?: boolean;
  trackMuted?: boolean;
};

export function VideoCallTrackView({ track, label, muted = false, trackMuted = false }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !track) return;
    track.attach(video);
    void video.play().catch(() => undefined);
    return () => {
      track.detach(video);
      video.pause();
      video.srcObject = null;
    };
  }, [track]);

  return track ? (
    <div className={`office-video-call-tile-wrap${trackMuted ? ' is-camera-muted' : ''}`}>
      <video
        ref={videoRef}
        className="office-video-call-tile"
        autoPlay
        playsInline
        muted={muted}
        aria-label={trackMuted ? `${label}, camera is off` : label}
      />
      {trackMuted && (
        <span className="office-video-call-camera-muted" role="status">
          Camera is off
        </span>
      )}
    </div>
  ) : (
    <div className="office-video-call-tile is-camera-off" role="img" aria-label={`${label} is off`}>
      Camera is off
    </div>
  );
}
