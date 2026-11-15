import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Pause, Play } from 'lucide-react';
import type { MatrixEvent } from 'matrix-js-sdk';
import { loadVoice, type VoicePayload } from '../lib/matrixClient';

const fmt = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;

/** Downloads, decrypts client-side, and plays a voice note with a waveform scrubber. */
export default function VoicePlayer({ event, own }: { event: MatrixEvent; own: boolean }) {
  const [payload, setPayload] = useState<VoicePayload | null>(null);
  const [error, setError] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const audio = useRef<HTMLAudioElement | null>(null);
  const url = useRef<string | null>(null);

  const meta = useMemo(() => {
    const c = event.getContent() as { info?: { duration?: number }; 'org.matrix.msc1767.audio'?: { duration?: number; waveform?: number[] } };
    return { duration: c.info?.duration ?? c['org.matrix.msc1767.audio']?.duration ?? 0, waveform: c['org.matrix.msc1767.audio']?.waveform ?? [] };
  }, [event]);

  useEffect(() => () => { audio.current?.pause(); if (url.current) URL.revokeObjectURL(url.current); }, []);

  const toggle = async () => {
    try {
      if (!audio.current) {
        const p = payload ?? await loadVoice(event);
        setPayload(p);
        url.current = URL.createObjectURL(p.src);
        const a = new Audio(url.current);
        a.ontimeupdate = () => setProgress(a.duration ? a.currentTime / a.duration : 0);
        a.onended = () => { setPlaying(false); setProgress(0); };
        audio.current = a;
      }
      if (audio.current.paused) { await audio.current.play(); setPlaying(true); } else { audio.current.pause(); setPlaying(false); }
    } catch { setError(true); }
  };

  const bars = (payload?.waveform.length ? payload.waveform : meta.waveform);
  const shown = bars.length ? bars : Array(32).fill(300);
  const duration = payload?.durationMs || meta.duration;
  const loading = !payload && !audio.current && playing;

  return (
    <div className="flex items-center gap-3 min-w-[220px]">
      <button onClick={toggle} className={`h-10 w-10 shrink-0 rounded-full flex items-center justify-center ${own ? 'bg-ink-950/20' : 'bg-white/10'}`} aria-label={playing ? 'Pause' : 'Play'}>
        {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 ml-0.5" />}
      </button>
      <div className="flex-1">
        <div className="flex items-center gap-[2px] h-8" onClick={(e) => {
          const a = audio.current; if (!a?.duration) return;
          const r = e.currentTarget.getBoundingClientRect();
          a.currentTime = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * a.duration;
        }}>
          {shown.slice(0, 48).map((v, i, arr) => (
            <span key={i} className="flex-1 rounded-full" style={{ height: `${Math.max(12, (v / 1024) * 100)}%`, background: 'currentColor', opacity: i / arr.length <= progress ? 1 : 0.35 }} />
          ))}
        </div>
        <div className="text-[11px] opacity-70 font-mono mt-0.5">{error ? 'Could not play' : fmt(duration)}</div>
      </div>
    </div>
  );
}
