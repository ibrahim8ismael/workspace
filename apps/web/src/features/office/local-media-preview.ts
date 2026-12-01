import type { MediaInput } from './media-setup-preferences';

export type LocalMediaPreviewState = {
  status: 'off' | 'requesting' | 'on' | 'error';
  message: string;
};

/** Owns local preview capture and always releases it when the preview stops. */
export class LocalMediaPreview {
  private state: LocalMediaPreviewState = { status: 'off', message: '' };
  private stream: MediaStream | null = null;
  private generation = 0;
  private listeners = new Set<() => void>();

  constructor(
    private readonly input: MediaInput,
    private readonly capture = () =>
      navigator.mediaDevices.getUserMedia({
        audio: input === 'microphone',
        video: input === 'camera',
      }),
  ) {}

  getSnapshot = () => this.state;
  getStream = () => this.stream;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  async toggle() {
    if (this.state.status === 'on' || this.state.status === 'requesting') {
      this.stop();
      return;
    }
    const generation = ++this.generation;
    this.update({ status: 'requesting', message: '' });
    try {
      const stream = await this.capture();
      if (generation !== this.generation) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const tracks =
        this.input === 'microphone' ? stream.getAudioTracks() : stream.getVideoTracks();
      if (!tracks.some((track) => track.readyState === 'live')) {
        stream.getTracks().forEach((track) => track.stop());
        throw new Error('No live media track');
      }
      this.stream = stream;
      tracks.forEach((track) => track.addEventListener('ended', this.onEnded));
      this.update({ status: 'on', message: '' });
    } catch (error) {
      if (generation !== this.generation) return;
      const denied =
        error instanceof Error && ['NotAllowedError', 'SecurityError'].includes(error.name);
      this.update({
        status: 'error',
        message: denied
          ? `${this.input === 'microphone' ? 'Microphone' : 'Camera'} access was denied. Allow it in browser settings, then try again.`
          : `Could not open your ${this.input}. Check your device and try again.`,
      });
    }
  }

  stop = () => {
    ++this.generation;
    const stream = this.stream;
    this.stream = null;
    stream?.getTracks().forEach((track) => {
      track.removeEventListener('ended', this.onEnded);
      track.stop();
    });
    this.update({ status: 'off', message: '' });
  };

  private onEnded = () => {
    this.stop();
    this.update({
      status: 'error',
      message: `Your ${this.input} disconnected. Check your device and try again.`,
    });
  };

  private update(state: LocalMediaPreviewState) {
    this.state = state;
    this.listeners.forEach((listener) => listener());
  }
}
