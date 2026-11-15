import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Phone, PhoneOff, RefreshCcw, Video, VideoOff, Volume2, VolumeX } from 'lucide-react';
import { CallState } from 'matrix-js-sdk/lib/webrtc/call';
import type { CallView } from '../hooks/useMatrixCall';

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

const statusText = (v: CallView, secs: number) => {
  switch (v.state) {
    case CallState.Ringing: return v.direction === 'incoming' ? `Incoming ${v.type} call` : 'Ringing…';
    case CallState.InviteSent: return 'Calling…';
    case CallState.Connected: return fmt(secs);
    case CallState.Ended: return 'Call ended';
    default: return 'Connecting…';
  }
};

function StreamAudio({ stream, speaker }: { stream: MediaStream | null; speaker: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => { if (ref.current) { ref.current.srcObject = stream; ref.current.play().catch(() => undefined); } }, [stream]);
  useEffect(() => {
    // Best effort: route to speaker/earpiece where the WebView exposes output selection.
    const el = ref.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    el?.setSinkId?.(speaker ? 'default' : 'communications').catch(() => undefined);
    if (el) el.volume = speaker ? 1 : 0.85;
  }, [speaker]);
  return <audio ref={ref} autoPlay />;
}

function VideoEl({ stream, mirror, muted, className }: { stream: MediaStream | null; mirror?: boolean; muted?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (ref.current) ref.current.srcObject = stream; }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} className={className} style={mirror ? { transform: 'scaleX(-1)' } : undefined} />;
}

interface Props {
  view: CallView;
  onAnswer: () => void;
  onHangup: () => void;
  onToggleMute: () => void;
  onToggleVideo: () => void;
  onFlip: () => void;
}

/** Full-screen incoming / outgoing / active call UI. */
export default function CallOverlay({ view, onAnswer, onHangup, onToggleMute, onToggleVideo, onFlip }: Props) {
  const [secs, setSecs] = useState(0);
  const [speaker, setSpeaker] = useState(view.type === 'video');
  useEffect(() => {
    if (!view.startedAt) { setSecs(0); return; }
    const t = window.setInterval(() => setSecs(Math.floor((Date.now() - view.startedAt!) / 1000)), 500);
    return () => window.clearInterval(t);
  }, [view.startedAt]);

  const incomingRinging = view.direction === 'incoming' && view.state === CallState.Ringing;
  const showRemoteVideo = view.type === 'video' && !!view.remoteStream && view.remoteStream.getVideoTracks().length > 0;
  const showLocalVideo = view.type === 'video' && !!view.localStream && !view.videoMuted;

  return (
    <div className="fixed inset-0 z-[100] bg-ink-950 text-zinc-100 flex flex-col pt-safe pb-safe">
      <StreamAudio stream={view.remoteStream} speaker={speaker} />
      {showRemoteVideo && <VideoEl stream={view.remoteStream} className="absolute inset-0 h-full w-full object-cover" />}
      {showRemoteVideo && <div className="absolute inset-0 bg-gradient-to-b from-black/60 via-transparent to-black/70" />}

      <div className="relative flex-1 flex flex-col items-center justify-center gap-3 px-8">
        {!showRemoteVideo && (
          <div className="h-28 w-28 rounded-full bg-ink-700 flex items-center justify-center text-4xl font-semibold">
            {view.peerName.slice(0, 1).toUpperCase()}
          </div>
        )}
        <h2 className="text-2xl font-semibold">{view.peerName}</h2>
        <p className="text-sm text-ink-300 font-mono">{statusText(view, secs)}</p>
        <p className="text-xs text-ink-500">End-to-end encrypted · DTLS-SRTP</p>
      </div>

      {showLocalVideo && (
        <VideoEl stream={view.localStream} mirror muted className="absolute right-4 top-[calc(var(--sat)+16px)] h-40 w-28 rounded-2xl object-cover border border-white/20 bg-black" />
      )}

      <div className="relative px-6 pb-8">
        {incomingRinging ? (
          <div className="flex justify-around">
            <RoundButton label="Decline" danger onClick={onHangup}><PhoneOff className="h-7 w-7" /></RoundButton>
            <RoundButton label="Accept" ok onClick={onAnswer}>{view.type === 'video' ? <Video className="h-7 w-7" /> : <Phone className="h-7 w-7" />}</RoundButton>
          </div>
        ) : (
          <div className="flex items-center justify-center gap-4">
            <RoundButton label={view.muted ? 'Unmute' : 'Mute'} active={view.muted} onClick={onToggleMute}>{view.muted ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />}</RoundButton>
            <RoundButton label={speaker ? 'Speaker' : 'Earpiece'} active={speaker} onClick={() => setSpeaker((s) => !s)}>{speaker ? <Volume2 className="h-6 w-6" /> : <VolumeX className="h-6 w-6" />}</RoundButton>
            {view.type === 'video' && (
              <>
                <RoundButton label={view.videoMuted ? 'Camera on' : 'Camera off'} active={view.videoMuted} onClick={onToggleVideo}>{view.videoMuted ? <VideoOff className="h-6 w-6" /> : <Video className="h-6 w-6" />}</RoundButton>
                <RoundButton label="Flip" onClick={onFlip}><RefreshCcw className="h-6 w-6" /></RoundButton>
              </>
            )}
            <RoundButton label="End" danger onClick={onHangup}><PhoneOff className="h-7 w-7" /></RoundButton>
          </div>
        )}
      </div>
    </div>
  );
}

function RoundButton({ children, onClick, label, danger, ok, active }: { children: React.ReactNode; onClick: () => void; label: string; danger?: boolean; ok?: boolean; active?: boolean }) {
  const bg = danger ? 'bg-red-600' : ok ? 'bg-green-600' : active ? 'bg-zinc-100 text-ink-950' : 'bg-white/15';
  return (
    <button onClick={onClick} aria-label={label} className="flex flex-col items-center gap-1.5">
      <span className={`h-16 w-16 rounded-full flex items-center justify-center transition active:scale-95 ${bg}`}>{children}</span>
      <span className="text-[11px] text-ink-300">{label}</span>
    </button>
  );
}
