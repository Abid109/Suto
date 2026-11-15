import { Lock } from 'lucide-react';
import type { Room } from 'matrix-js-sdk';
import { roomTitle, requireClient } from '../lib/matrixClient';

const when = (ts: number) => {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

function preview(room: Room): string {
  const events = room.getLiveTimeline().getEvents();
  const last = [...events].reverse().find((e) => e.getType() === 'm.room.message' || e.getType() === 'm.room.encrypted');
  if (!last) return 'No messages yet';
  if (last.isDecryptionFailure()) return '🔒 Encrypted message';
  const c = last.getContent() as { msgtype?: string; body?: string };
  return c.msgtype === 'm.audio' ? '🎤 Voice message' : c.body || '';
}

export default function ChatsTab({ rooms, onOpen }: { rooms: Room[]; onOpen: (r: Room) => void }) {
  const me = requireClient().getUserId();
  if (!rooms.length) {
    return <div className="h-full flex flex-col items-center justify-center text-center px-10 gap-2">
      <Lock className="h-8 w-8 text-ink-500" />
      <p className="font-semibold">No chats yet</p>
      <p className="text-sm text-ink-500">Find people in the Contacts tab and start an encrypted chat.</p>
    </div>;
  }
  return (
    <ul className="divide-y divide-ink-800">
      {rooms.map((r) => {
        const unread = r.getUnreadNotificationCount() || 0;
        const lastSender = r.getLiveTimeline().getEvents().slice(-1)[0]?.getSender();
        return (
          <li key={r.roomId}>
            <button className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-ink-800" onClick={() => onOpen(r)}>
              <div className="h-12 w-12 shrink-0 rounded-full bg-ink-700 flex items-center justify-center font-semibold">{roomTitle(r).slice(0, 1).toUpperCase()}</div>
              <div className="flex-1 min-w-0">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold truncate">{roomTitle(r)}</span>
                  <span className="text-[11px] text-ink-500 shrink-0">{when(r.getLastActiveTimestamp())}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-ink-300 truncate">{lastSender === me ? 'You: ' : ''}{preview(r)}</span>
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
