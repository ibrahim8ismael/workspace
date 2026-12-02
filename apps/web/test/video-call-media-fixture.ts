import { Room, RoomEvent, Track, TrackEvent } from 'livekit-client';
import type { RemoteVideoTrack } from 'livekit-client';

type Grant = { serverUrl: string; token: string };
type FixtureMessage =
  { kind: 'start'; grant: Grant } | { kind: 'camera'; enabled: boolean } | { kind: 'hangup' };

declare global {
  interface Window {
    __videoCallFixture: {
      status: string;
      error: string;
      identity: string;
      localCameraPublished: boolean;
      localMicrophonePublished: boolean;
      remoteCameraOwners: string[];
      remoteCameraMuted: string[];
      remoteCameraFrames: number;
      remoteAudioOwners: string[];
      remoteAudioSamples: number;
    };
  }
}

window.__videoCallFixture = {
  status: 'off',
  error: '',
  identity: '',
  localCameraPublished: false,
  localMicrophonePublished: false,
  remoteCameraOwners: [],
  remoteCameraMuted: [],
  remoteCameraFrames: 0,
  remoteAudioOwners: [],
  remoteAudioSamples: 0,
};

let room: Room | undefined;
let microphoneContext: AudioContext | undefined;
let microphoneOscillator: OscillatorNode | undefined;
const remoteAudio = new Map<string, { context: AudioContext; timer: number }>();
const remoteCameras = new Map<
  string,
  { track: import('livekit-client').RemoteVideoTrack; element: HTMLVideoElement }
>();
const mutedRemoteCameras = new Set<string>();

async function start(grant: Grant) {
  room = new Room({
    adaptiveStream: false,
    dynacast: false,
    publishDefaults: { preConnectBuffer: false },
  });
  room.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
    if (track.kind === Track.Kind.Video && track.source === Track.Source.Camera) {
      const element = document.getElementById('remote-camera') as HTMLVideoElement;
      track.attach(element);
      element.autoplay = true;
      element.playsInline = true;
      void element.play().catch(() => undefined);
      remoteCameras.set(participant.identity, { track: track as RemoteVideoTrack, element });
      window.__videoCallFixture.remoteCameraOwners = [...remoteCameras.keys()];
      const callback = () => {
        if (!remoteCameras.has(participant.identity)) return;
        window.__videoCallFixture.remoteCameraFrames += 1;
        element.requestVideoFrameCallback(callback);
      };
      element.requestVideoFrameCallback(callback);
      return;
    }
    if (track.kind !== Track.Kind.Audio) return;
    const element = track.attach() as HTMLAudioElement;
    element.autoplay = true;
    document.body.append(element);
    void element.play().catch(() => undefined);
    const context = new AudioContext();
    const source = context.createMediaStreamSource(new MediaStream([track.mediaStreamTrack]));
    const analyser = context.createAnalyser();
    source.connect(analyser);
    analyser.connect(context.destination);
    const samples = new Float32Array(analyser.fftSize);
    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      if (samples.some((sample) => Math.abs(sample) > 0.01))
        window.__videoCallFixture.remoteAudioSamples += 1;
    }, 20);
    remoteAudio.set(participant.identity, { context, timer });
    window.__videoCallFixture.remoteAudioOwners = [...remoteAudio.keys()];
    track.once(TrackEvent.Ended, () => {
      window.clearInterval(timer);
      track.detach(element);
      element.remove();
      remoteAudio.delete(participant.identity);
      window.__videoCallFixture.remoteAudioOwners = [...remoteAudio.keys()];
      void context.close();
    });
  });
  room.on(RoomEvent.TrackUnsubscribed, (track, _publication, participant) => {
    if (track.kind === Track.Kind.Video && track.source === Track.Source.Camera) {
      const remote = remoteCameras.get(participant.identity);
      if (remote) {
        track.detach(remote.element);
        remote.element.srcObject = null;
      }
      remoteCameras.delete(participant.identity);
      mutedRemoteCameras.delete(participant.identity);
      window.__videoCallFixture.remoteCameraOwners = [...remoteCameras.keys()];
      window.__videoCallFixture.remoteCameraMuted = [...mutedRemoteCameras];
      return;
    }
    if (track.kind !== Track.Kind.Audio) return;
    const remote = remoteAudio.get(participant.identity);
    if (!remote) return;
    window.clearInterval(remote.timer);
    remoteAudio.delete(participant.identity);
    window.__videoCallFixture.remoteAudioOwners = [...remoteAudio.keys()];
    void remote.context.close();
  });
  const updateRemoteCameraMute = (
    publication: import('livekit-client').TrackPublication,
    participant: import('livekit-client').Participant,
    muted: boolean,
  ) => {
    const track = publication.track;
    if (!track) return;
    if (track.kind !== Track.Kind.Video || track.source !== Track.Source.Camera) return;
    if (!remoteCameras.has(participant.identity)) return;
    if (muted) mutedRemoteCameras.add(participant.identity);
    else mutedRemoteCameras.delete(participant.identity);
    window.__videoCallFixture.remoteCameraMuted = [...mutedRemoteCameras];
  };
  room.on(RoomEvent.TrackMuted, (publication, participant) =>
    updateRemoteCameraMute(publication, participant, true),
  );
  room.on(RoomEvent.TrackUnmuted, (publication, participant) =>
    updateRemoteCameraMute(publication, participant, false),
  );
  room.on(RoomEvent.LocalTrackPublished, (publication, participant) => {
    if (participant !== room?.localParticipant) return;
    if (publication.source === Track.Source.Camera)
      window.__videoCallFixture.localCameraPublished = true;
    if (publication.source === Track.Source.Microphone)
      window.__videoCallFixture.localMicrophonePublished = true;
  });
  room.on(RoomEvent.LocalTrackUnpublished, (publication, participant) => {
    if (participant !== room?.localParticipant) return;
    if (publication.source === Track.Source.Camera)
      window.__videoCallFixture.localCameraPublished = false;
    if (publication.source === Track.Source.Microphone)
      window.__videoCallFixture.localMicrophonePublished = false;
  });
  room.on(RoomEvent.Disconnected, () => {
    window.__videoCallFixture.status = 'off';
  });
  window.__videoCallFixture.status = 'connecting';
  try {
    await room.connect(grant.serverUrl, grant.token);
    window.__videoCallFixture.identity = room.localParticipant.identity;
    microphoneContext = new AudioContext();
    await microphoneContext.resume();
    const destination = microphoneContext.createMediaStreamDestination();
    microphoneOscillator = microphoneContext.createOscillator();
    microphoneOscillator.frequency.value = 440;
    microphoneOscillator.connect(destination);
    microphoneOscillator.start();
    await room.localParticipant.publishTrack(destination.stream.getAudioTracks()[0]!, {
      source: Track.Source.Microphone,
    });
    await room.localParticipant.setCameraEnabled(true);
    window.__videoCallFixture.status = 'connected';
  } catch (error) {
    window.__videoCallFixture.status = 'error';
    window.__videoCallFixture.error = error instanceof Error ? error.message : String(error);
    throw error;
  }
}

async function stop() {
  microphoneOscillator?.stop();
  microphoneOscillator = undefined;
  await room?.disconnect();
  room = undefined;
  await microphoneContext?.close();
  microphoneContext = undefined;
  for (const { context, timer } of remoteAudio.values()) {
    window.clearInterval(timer);
    await context.close();
  }
  remoteAudio.clear();
  remoteCameras.clear();
  mutedRemoteCameras.clear();
  window.__videoCallFixture.remoteAudioOwners = [];
  window.__videoCallFixture.remoteCameraOwners = [];
  window.__videoCallFixture.remoteCameraMuted = [];
  window.__videoCallFixture.localCameraPublished = false;
  window.__videoCallFixture.localMicrophonePublished = false;
  window.__videoCallFixture.status = 'off';
}

window.addEventListener('message', (event: MessageEvent<FixtureMessage>) => {
  if (event.origin !== location.origin) return;
  if (event.data.kind === 'start') void start(event.data.grant);
  else if (event.data.kind === 'camera')
    void room?.localParticipant.setCameraEnabled(event.data.enabled);
  else if (event.data.kind === 'hangup') void stop();
});
