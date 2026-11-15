import { useCallback, useEffect, useRef, useState } from 'react';
import type { VoiceInput } from '../lib/matrixClient';

const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4', 'audio/webm'];
export const pickMimeType = (): string => {
  if (typeof MediaRecorder === 'undefined') return '';
  return MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
};

export type RecState = 'idle' | 'recording' | 'locked';

const WAVEFORM_POINTS = 64;
const downsample = (samples: number[]): number[] => {
  if (!samples.length) return Array(WAVEFORM_POINTS).fill(0);
  const out: number[] = [];
  for (let i = 0; i < WAVEFORM_POINTS; i++) {
    const a = Math.floor((i * samples.length) / WAVEFORM_POINTS);
    const b = Math.max(a + 1, Math.floor(((i + 1) * samples.length) / WAVEFORM_POINTS));
    const slice = samples.slice(a, b);
    out.push(Math.round(Math.min(1, Math.max(...slice)) * 1024)); // MSC3245 waveform range 0..1024
  }
  return out;
};

/** Hold-to-record voice recorder. start() on press, finish() on release, lock() to keep going hands-free. */
export function useVoiceRecorder() {
  const [state, setState] = useState<RecState>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const timer = useRef<number | null>(null);
  const startedAt = useRef(0);
  const samples = useRef<number[]>([]);
  const busy = useRef(false);

  const cleanup = useCallback(() => {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    ctx.current?.close().catch(() => undefined);
    ctx.current = null;
    rec.current = null;
    setLevel(0);
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const start = useCallback(async () => {
    if (busy.current || rec.current) return;
    busy.current = true;
    setError(null);
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      stream.current = s;
      const mimeType = pickMimeType();
      const r = new MediaRecorder(s, mimeType ? { mimeType } : undefined);
      rec.current = r;
      chunks.current = [];
      samples.current = [];
      r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      r.start(250);

      const ac = new AudioContext();
      ctx.current = ac;
      const analyser = ac.createAnalyser();
      analyser.fftSize = 256;
      ac.createMediaStreamSource(s).connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      startedAt.current = Date.now();
      timer.current = window.setInterval(() => {
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128) / 128);
        const amp = Math.min(1, peak * 1.8);
        samples.current.push(amp);
        setLevel(amp);
        setElapsedMs(Date.now() - startedAt.current);
      }, 100);
      setState('recording');
    } catch (e) {
      cleanup();
      setError((e as Error).name === 'NotAllowedError' ? 'Microphone permission denied' : 'Could not start recording');
      setState('idle');
    } finally {
      busy.current = false;
    }
  }, [cleanup]);

  const lock = useCallback(() => setState((s) => (s === 'recording' ? 'locked' : s)), []);

  const stopRecorder = useCallback(() => new Promise<Blob | null>((resolve) => {
    const r = rec.current;
    if (!r) return resolve(null);
    const type = r.mimeType || pickMimeType() || 'audio/webm';
    r.onstop = () => resolve(new Blob(chunks.current, { type }));
    if (r.state !== 'inactive') r.stop(); else resolve(new Blob(chunks.current, { type }));
  }), []);

  const finish = useCallback(async (): Promise<VoiceInput | null> => {
    const durationMs = Date.now() - startedAt.current;
    const wave = downsample(samples.current);
    const blob = await stopRecorder();
    cleanup();
    setState('idle');
    setElapsedMs(0);
    if (!blob || blob.size === 0 || durationMs < 600) return null; // ignore accidental taps
    return { blob, mimeType: blob.type.split(';')[0] || 'audio/webm', durationMs, waveform: wave };
  }, [cleanup, stopRecorder]);

  const cancel = useCallback(async () => {
    await stopRecorder();
    cleanup();
    setState('idle');
    setElapsedMs(0);
  }, [cleanup, stopRecorder]);

  return { state, elapsedMs, level, error, start, lock, finish, cancel };
}
