import { useEffect, useState, useSyncExternalStore } from 'react';
import { Video, VideoOff } from 'lucide-react';
import { LocalMediaPreview } from './local-media-preview';
import { useMediaSetup } from './media-setup-preferences';

export function LocalCameraControl({ accountId }: { accountId: string }) {
  const [preview] = useState(() => new LocalMediaPreview('camera'));
  const camera = useSyncExternalStore(preview.subscribe, preview.getSnapshot, preview.getSnapshot);
  const setup = useMediaSetup(accountId, 'camera', preview.stop);
  const stream = preview.getStream();
  const enabled = camera.status === 'on';

  useEffect(() => preview.stop, [preview]);

  async function toggle() {
    await preview.toggle();
    if (preview.getSnapshot().status === 'on') setup.remember();
  }

  const label = enabled
    ? 'Turn camera preview off'
    : camera.status === 'requesting'
      ? 'Cancel camera access'
      : 'Turn camera preview on';

  return (
    <div className="office-camera-control">
      <button
        type="button"
        className={`media-control ${enabled ? 'enabled' : 'muted'}`}
        aria-label={label}
        aria-pressed={enabled}
        aria-describedby="office-camera-help"
        title={label}
        onClick={() => void toggle()}
      >
        {enabled ? (
          <Video size={19} aria-hidden="true" />
        ) : (
          <VideoOff size={19} aria-hidden="true" />
        )}
      </button>
      {stream && (
        <video
          className="office-camera-preview"
          aria-label="Private camera preview"
          autoPlay
          muted
          playsInline
          ref={(element) => {
            if (element && element.srcObject !== stream) element.srcObject = stream;
          }}
        />
      )}
      <small id="office-camera-help" role="status" data-camera-error={Boolean(camera.message)}>
        {camera.message ||
          (enabled ? 'Camera preview is private.' : setup.message || 'Camera preview is off.')}
      </small>
    </div>
  );
}
