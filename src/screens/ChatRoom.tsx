import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, Check, CheckCheck, Phone, Send, ShieldCheck, Video } from 'lucide-react';
import { chat, type ChatSnapshot, type VoiceInput } from '../lib/chatStore';
import { acceptNewKey, checkPin } from '../lib/identity';
import type { Identity } from '../lib/crypto';
import VoicePlayer from '../components/VoicePlayer';
import VoiceRecorderButton from '../components/VoiceRecorderButton';
import SafetyNumberModal from '../components/SafetyNumberModal';

const timeOf = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

interface Props {
  conversationId: string;
  snap: ChatSnapshot;
  me: string;
  identity: Identity;
  onBack: () => void;
  onCall: (type: 'voice' | 'video') => void;
}

export default function ChatRoom({ conversationId, snap, me, identity, onBack, onCall }: Props) {
  const conv = snap.conversations.find((c) => c.id === conversationId);
  const messages = snap.messages[conversationId] ?? [];
  const [text, setText] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [showSafety, setShowSafety] = useState(false);
  const [keyChanged, setKeyChanged] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const lastId = messages[messages.length - 1]?.id;
  const peerKey = conv?.peer.publicKey ?? null;

  // Open: pull history, refresh the contact's key, and warn if it differs from the one we trusted.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await chat.loadHistory(conversationId);
        const peer = await chat.refreshPeer(conversationId);
        if (alive && peer?.publicKey) setKeyChanged((await checkPin(me, peer.id, peer.publicKey)) === 'changed');
      } catch (e) { if (alive) setToast((e as Error).message); }
    })();
    return () => { alive = false; };
  }, [conversationId, me]);

  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); void chat.markRead(conversationId); }, [lastId, conversationId]);
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(null), 3500); return () => clearTimeout(t); } }, [toast]);

  if (!conv) return null;

  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setText('');
    try { await chat.sendText(conversationId, body); } catch (e) { setToast((e as Error).message || 'Failed to send'); }
  };
  const sendVoice = async (v: VoiceInput) => {
    try { await chat.sendVoice(conversationId, v); } catch (e) { setToast((e as Error).message || 'Voice message failed'); }
  };

  return (
    <div className="h-full flex flex-col bg-ink-950">
      <header className="flex items-center gap-1 px-2 pt-safe border-b border-ink-700 bg-ink-900">
        <div className="flex items-center gap-1 h-14 w-full">
          <button onClick={onBack} className="p-3" aria-label="Back"><ArrowLeft className="h-5 w-5" /></button>
          <button className="flex-1 min-w-0 text-left" onClick={() => peerKey && setShowSafety(true)}>
            <div className="font-semibold truncate">@{conv.peer.username}</div>
            <div className="text-[11px] flex items-center gap-1 text-green-400">
              <ShieldCheck className="h-3 w-3" />
              {snap.typing[conversationId] ? 'typing…' : 'End-to-end encrypted · tap to verify'}
            </div>
          </button>
          <button onClick={() => onCall('voice')} className="p-3" aria-label="Voice call"><Phone className="h-5 w-5" /></button>
          <button onClick={() => onCall('video')} className="p-3" aria-label="Video call"><Video className="h-5 w-5" /></button>
        </div>
      </header>

      {keyChanged && peerKey && (
        <div className="mx-3 mt-3 rounded-xl bg-amber-950 border border-amber-800 p-3 text-sm text-amber-200 space-y-2">
          <div className="flex items-start gap-2"><AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />@{conv.peer.username}'s safety number changed. They may have a new phone, or someone may be impersonating them. Verify before trusting new messages.</div>
          <div className="flex gap-2">
            <button className="btn btn-ghost h-9 text-xs" onClick={() => setShowSafety(true)}>Compare numbers</button>
            <button className="btn btn-ghost h-9 text-xs" onClick={async () => { await acceptNewKey(me, conv.peer.id, peerKey); setKeyChanged(false); }}>I trust the new key</button>
          </div>
        </div>
      )}
      {!peerKey && <div className="mx-3 mt-3 rounded-xl bg-ink-800 p-3 text-sm text-ink-300">@{conv.peer.username} hasn't finished setting up encryption yet. You can chat once they open the app.</div>}

      <div className="flex-1 scroll-y px-3 py-4 space-y-1.5">
        {messages.length === 0 && <p className="text-center text-sm text-ink-500 mt-10">No messages yet. Say hi 👋</p>}
        {messages.map((m) => {
          const own = m.senderId === me;
          return (
            <div key={m.id} className={`flex ${own ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[80%] rounded-2xl px-3.5 py-2 text-[15px] ${own ? 'bg-zinc-100 text-ink-950 rounded-br-md' : 'bg-ink-700 rounded-bl-md'}`}>
                {m.kind === 'undecryptable' ? <span className="italic opacity-70">🔒 Can't decrypt this message</span>
                  : m.kind === 'voice' ? <VoicePlayer message={m} own={own} />
                  : <span className="whitespace-pre-wrap break-words">{m.text}</span>}
                <div className={`flex items-center justify-end gap-1 text-[10px] mt-0.5 ${own ? 'text-ink-500' : 'text-ink-300'}`}>
                  {timeOf(m.createdAt)}
                  {own && (m.status === 'sending' ? <span>sending…</span> : m.status === 'failed' ? <span className="text-red-500">failed</span>
                    : m.readAt ? <CheckCheck className="h-3 w-3 text-sky-500" /> : <Check className="h-3 w-3" />)}
                </div>
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>

      {toast && <div className="mx-4 mb-2 rounded-xl bg-red-950 border border-red-800 text-red-200 text-sm px-3 py-2">{toast}</div>}

      <footer className="flex items-center gap-2 px-3 py-2 pb-[calc(var(--sab)+8px)] border-t border-ink-700 bg-ink-900">
        <input className="input flex-1 min-w-0" placeholder="Message" value={text} disabled={!peerKey}
          onChange={(e) => { setText(e.target.value); chat.sendTyping(conversationId); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
        {text.trim()
          ? <button onClick={send} className="h-12 w-12 shrink-0 rounded-full bg-zinc-100 text-ink-950 flex items-center justify-center" aria-label="Send"><Send className="h-5 w-5" /></button>
          : peerKey && <VoiceRecorderButton onSend={sendVoice} onError={setToast} />}
      </footer>
      {showSafety && peerKey && <SafetyNumberModal peerName={conv.peer.username} mine={identity.publicKey} theirs={peerKey} onClose={() => setShowSafety(false)} />}
    </div>
  );
}
