import { Lock } from 'lucide-react';
import { chat, type ChatMessage, type ChatSnapshot, type Conversation } from '../lib/chatStore';

const when = (ts: number) => {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

const preview = (m?: ChatMessage) => {
  if (!m) return 'No messages yet';
  if (m.kind === 'voice') return '🎤 Voice message';
  if (m.kind === 'undecryptable') return '🔒 Encrypted message';
  return m.text ?? '';
};

export default function ChatsTab({ snap, onOpen }: { snap: ChatSnapshot; onOpen: (c: Conversation) => void }) {
  const rows = snap.conversations
    .map((c) => ({ c, last: snap.messages[c.id]?.slice(-1)[0] }))
    .sort((a, b) => (b.last?.createdAt ?? b.c.createdAt) - (a.last?.createdAt ?? a.c.createdAt));

  if (!rows.length) {
    return <div className="h-full flex flex-col items-center justify-center text-center px-10 gap-2">
      <Lock className="h-8 w-8 text-ink-500" />
      <p className="font-semibold">No chats yet</p>
      <p className="text-sm text-ink-500">Find people in the Contacts tab and start an encrypted chat.</p>
    </div>;
  }
  return (
    <ul className="divide-y divide-ink-800">
      {rows.map(({ c, last }) => {
        const unread = chat.unreadCount(c.id);
        return (
          <li key={c.id}>
            <button className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-ink-800" onClick={() => onOpen(c)}>
              <div className="h-12 w-12 shrink-0 rounded-full bg-ink-700 flex items-center justify-center font-semibold">{c.peer.username.slice(0, 1).toUpperCase()}</div>
              <div className="flex-1 min-w-0">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold truncate">@{c.peer.username}</span>
                  <span className="text-[11px] text-ink-500 shrink-0">{when(last?.createdAt ?? 0)}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-ink-300 truncate">{snap.typing[c.id] ? 'typing…' : `${last?.senderId === chat.userId ? 'You: ' : ''}${preview(last)}`}</span>
                  {unread > 0 && <span className="min-w-5 h-5 px-1.5 rounded-full bg-zinc-100 text-ink-950 text-[11px] font-bold flex items-center justify-center">{unread}</span>}
                </div>
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
