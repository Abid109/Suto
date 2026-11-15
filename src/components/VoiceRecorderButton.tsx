import { Lock, Mic, Send, Trash2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useVoiceRecorder } from '../hooks/useVoiceRecorder';
import type { VoiceInput } from '../lib/matrixClient';

const fmt = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;

/**
 * Press and hold to record, release to send. Slide up to lock (hands-free),
 * slide left to cancel. Once locked, use the bin / send buttons.
 */
export default function VoiceRecorderButton({ onSend, onError }: { onSend: (v: VoiceInput) => void; onError: (m: string) => void }) {
  const r = useVoiceRecorder();
  const origin = useRef<{ x: number; y: number } | null>(null);
  const dir = useRef<'none' | 'cancel' | 'lock'>('none');

  useEffect(() => { if (r.error) onError(r.error); }, [r.error]); // eslint-disable-line react-hooks/exhaustive-deps

  const finishAndSend = async () => { const v = await r.finish(); if (v) onSend(v); };

  if (r.state === 'locked') {
    return (
      <div className="flex items-center gap-3 flex-1 h-12 rounded-xl bg-ink-800 border border-ink-700 px-3">
        <button className="p-2 text-red-400" onClick={() => r.cancel()} aria-label="Discard"><Trash2 className="h-5 w-5" /></button>
        <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse" />
        <span className="font-mono text-sm">{fmt(r.elapsedMs)}</span>
        <div className="flex-1 h-6 flex items-center"><div className="h-1 rounded-full bg-zinc-100 transition-all" style={{ width: `${10 + r.level * 90}%` }} /></div>
        <button className="h-9 w-9 rounded-full bg-zinc-100 text-ink-950 flex items-center justify-center" onClick={finishAndSend} aria-label="Send voice message"><Send className="h-4 w-4" /></button>
      </div>
    );
  }

  const recording = r.state === 'recording';
  return (
    <>
      {recording && (
        <div className="flex items-center gap-3 flex-1 h-12 rounded-xl bg-ink-800 border border-ink-700 px-4">
          <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse" />
          <span className="font-mono text-sm">{fmt(r.elapsedMs)}</span>
          <div className="flex-1 h-6 flex items-center"><div className="h-1 rounded-full bg-zinc-100 transition-all" style={{ width: `${10 + r.level * 90}%` }} /></div>
          <span className="text-xs text-ink-300 flex items-center gap-1"><Lock className="h-3 w-3" />slide up · ‹ cancel</span>
        </div>
      )}
      <button
        className={`h-12 w-12 shrink-0 rounded-full flex items-center justify-center touch-none transition ${recording ? 'bg-red-500 scale-125' : 'bg-ink-700'}`}
        aria-label="Hold to record voice message"
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          origin.current = { x: e.clientX, y: e.clientY };
          dir.current = 'none';
          r.start().then(() => undefined);
        }}
        onPointerMove={(e) => {
          if (!origin.current || r.state !== 'recording') return;
          const dx = e.clientX - origin.current.x, dy = e.clientY - origin.current.y;
          if (dy < -70) { dir.current = 'lock'; } else if (dx < -90) { dir.current = 'cancel'; } else dir.current = 'none';
        }}
        onPointerUp={async () => {
          origin.current = null;
          if (r.state !== 'recording') return;
          if (dir.current === 'lock') r.lock();
          else if (dir.current === 'cancel') await r.cancel();
          else await finishAndSend();
        }}
        onPointerCancel={() => { origin.current = null; r.cancel(); }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <Mic className="h-5 w-5" />
      </button>
    </>
  );
}
