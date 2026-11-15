import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, CheckCheck, Phone, Send, ShieldCheck, ShieldOff, Video } from 'lucide-react';
import type { MatrixEvent, Room } from 'matrix-js-sdk';
import { EventType, MsgType } from 'matrix-js-sdk';
import { useMatrixTick } from '../hooks/useMatrixRooms';
import { isRoomEncrypted, markRead, requireClient, roomTitle, sendText, sendVoiceMessage, setTyping, type VoiceInput } from '../lib/matrixClient';
import VoicePlayer from '../components/VoicePlayer';
import VoiceRecorderButton from '../components/VoiceRecorderButton';
import VerificationModal from '../components/VerificationModal';

const timeOf = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

interface Props {
  room: Room;
  onBack: () => void;
  onCall: (type: 'voice' | 'video') => void;
}

export default function ChatRoom({ room, onBack, onCall }: Props) {
  useMatrixTick(true);
  const c = requireClient();
  const me = c.getUserId()!;
  const [text, setText] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [verifyUser, setVerifyUser] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const typingTimer = useRef<number | null>(null);
  const isTyping = useRef(false);

  const encrypted = isRoomEncrypted(room.roomId);
  const peer = room.getJoinedMembers().find((m) => m.userId !== me);

  const events = room.getLiveTimeline().getEvents().filter((e) => e.getType() === EventType.RoomMessage && !e.isRedacted());
  const lastId = events[events.length - 1]?.getId();

  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); markRead(room); }, [lastId, room]);
  useEffect(() => () => { if (isTyping.current) setTyping(room.roomId, false); }, [room.roomId]);
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(null), 3000); return () => clearTimeout(t); } }, [toast]);

  const typingNames = useMemo(() => room.getJoinedMembers().filter((m) => m.userId !== me && m.typing).map((m) => m.name), [room, events.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const readByOthers = (ev: MatrixEvent) => {
    const id = ev.getId();
    if (!id) return false;
    return room.getReceiptsForEvent(ev).some((r) => r.userId !== me);
  };

  const onType = (v: string) => {
    setText(v);
    if (!isTyping.current && v) { isTyping.current = true; setTyping(room.roomId, true); }
    if (typingTimer.current) window.clearTimeout(typingTimer.current);
    typingTimer.current = window.setTimeout(() => { isTyping.current = false; setTyping(room.roomId, false); }, 3000);
  };

  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setText('');
    isTyping.current = false; setTyping(room.roomId, false);
    try { await sendText(room.roomId, body); } catch (e) { setToast((e as Error).message || 'Failed to send'); setText(body); }
  };

  const sendVoice = async (v: VoiceInput) => {
    try { await sendVoiceMessage(room.roomId, v); } catch (e) { setToast((e as Error).message || 'Voice message failed'); }
  };

  return (
    <div className="h-full flex flex-col bg-ink-950">
      <header className="flex items-center gap-2 px-2 pt-safe border-b border-ink-700 bg-ink-900">
        <div className="flex items-center gap-1 h-14 w-full">
          <button onClick={onBack} className="p-3" aria-label="Back"><ArrowLeft className="h-5 w-5" /></button>
          <button className="flex-1 min-w-0 text-left" onClick={() => peer && setVerifyUser(peer.userId)}>
            <div className="font-semibold truncate">{roomTitle(room)}</div>
            <div className={`text-[11px] flex items-center gap-1 ${encrypted ? 'text-green-400' : 'text-amber-400'}`}>
              {encrypted ? <ShieldCheck className="h-3 w-3" /> : <ShieldOff className="h-3 w-3" />}
              {typingNames.length ? `${typingNames.join(', ')} typing…` : encrypted ? 'End-to-end encrypted · tap to verify' : 'Not encrypted'}
            </div>
          </button>
          <button onClick={() => onCall('voice')} className="p-3" aria-label="Voice call"><Phone className="h-5 w-5" /></button>
          <button onClick={() => onCall('video')} className="p-3" aria-label="Video call"><Video className="h-5 w-5" /></button>
        </div>
      </header>

      <div className="flex-1 scroll-y px-3 py-4 space-y-1.5">
        {events.length === 0 && <p className="text-center text-sm text-ink-500 mt-10">No messages yet. Say hi 👋</p>}
        {events.map((ev) => {
          const own = ev.getSender() === me;
          const content = ev.getContent() as { msgtype?: string; body?: string };
          const failed = ev.isDecryptionFailure();
          const voice = content.msgtype === MsgType.Audio;
          return (
            <div key={ev.getId() ?? ev.getTxnId()} className={`flex ${own ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[80%] rounded-2xl px-3.5 py-2 text-[15px] ${own ? 'bg-zinc-100 text-ink-950 rounded-br-md' : 'bg-ink-700 rounded-bl-md'}`}>
                {failed ? <span className="italic opacity-70">🔒 Unable to decrypt yet…</span>
                  : voice ? <VoicePlayer event={ev} own={own} />
                  : <span className="whitespace-pre-wrap break-words">{content.body}</span>}
                <div className={`flex items-center justify-end gap-1 text-[10px] mt-0.5 ${own ? 'text-ink-500' : 'text-ink-300'}`}>
                  {timeOf(ev.getTs())}
                  {own && (ev.status ? <span>sending…</span> : readByOthers(ev) ? <CheckCheck className="h-3 w-3 text-sky-500" /> : <Check className="h-3 w-3" />)}
                </div>
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>

      {toast && <div className="mx-4 mb-2 rounded-xl bg-red-950 border border-red-800 text-red-200 text-sm px-3 py-2">{toast}</div>}

      <footer className="flex items-center gap-2 px-3 py-2 pb-[calc(var(--sab)+8px)] border-t border-ink-700 bg-ink-900">
        <input className="input flex-1 min-w-0" placeholder="Message" value={text} onChange={(e) => onType(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        {text.trim()
          ? <button onClick={send} className="h-12 w-12 shrink-0 rounded-full bg-zinc-100 text-ink-950 flex items-center justify-center" aria-label="Send"><Send className="h-5 w-5" /></button>
          : <VoiceRecorderButton onSend={sendVoice} onError={setToast} />}
      </footer>
      {verifyUser && <VerificationModal userId={verifyUser} onClose={() => setVerifyUser(null)} />}
    </div>
  );
}
