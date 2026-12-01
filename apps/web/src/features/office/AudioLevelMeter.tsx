import { useEffect, useState } from 'react';

const barScales = [0.5, 0.8, 1, 0.68, 0.9, 0.62, 0.78, 0.46, 0.72];

export function AudioLevelMeter({ stream }: { stream: MediaStream | null }) {
  const [level, setLevel] = useState(0);

  useEffect(() => {
    if (!stream || !window.AudioContext) return;
    let context: AudioContext;
    try {
      context = new window.AudioContext();
    } catch {
      return;
    }
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    const source = context.createMediaStreamSource(stream);
    const samples = new Uint8Array(analyser.fftSize);
    source.connect(analyser);
    void context.resume().catch(() => undefined);

    let frame = 0;
    let lastUpdate = 0;
    const measure = (time: number) => {
      analyser.getByteTimeDomainData(samples);
      let squareTotal = 0;
      for (const sample of samples) {
        const value = (sample - 128) / 128;
        squareTotal += value * value;
      }
      if (time - lastUpdate >= 60) {
        setLevel(Math.min(1, Math.sqrt(squareTotal / samples.length) * 4));
        lastUpdate = time;
      }
      frame = window.requestAnimationFrame(measure);
    };
    frame = window.requestAnimationFrame(measure);

    return () => {
      window.cancelAnimationFrame(frame);
      source.disconnect();
      analyser.disconnect();
      void context.close().catch(() => undefined);
    };
  }, [stream]);

  return (
    <div className="office-audio-level" aria-hidden="true">
      {barScales.map((scale, index) => (
        <span
          key={index}
          style={{ height: `${Math.max(5, 72 * (stream ? level : 0) * scale)}px` }}
        />
      ))}
    </div>
  );
}
