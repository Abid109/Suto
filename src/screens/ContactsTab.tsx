import { useCallback, useEffect, useState } from 'react';
import { Check, MessageCircle, Search, UserPlus, X } from 'lucide-react';
import { getFriendships, getProfilesByIds, removeFriendship, respondToRequest, searchProfiles, sendFriendRequest, supabase, type Friendship, type Profile } from '../lib/supabase';

interface Props { me: Profile; onChat: (p: Profile) => void }

const Avatar = ({ name }: { name: string }) => <div className="h-11 w-11 shrink-0 rounded-full bg-ink-700 flex items-center justify-center font-semibold">{name.slice(0, 1).toUpperCase()}</div>;

export default function ContactsTab({ me, onChat }: Props) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Profile[]>([]);
  const [friendships, setFriendships] = useState<Friendship[]>([]);
  const [profiles, setProfiles] = useState<Record<string, Profile>>({});
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const f = await getFriendships(me.id);
      setFriendships(f);
      const ids = [...new Set(f.flatMap((x) => [x.requester, x.addressee]).filter((id) => id !== me.id))];
      const ps = await getProfilesByIds(ids);
      setProfiles(Object.fromEntries(ps.map((p) => [p.id, p])));
    } catch (e) { setErr((e as Error).message); }
  }, [me.id]);

  useEffect(() => {
    load();
    const ch = supabase.channel('friendships-' + me.id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'friendships' }, () => load())
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [load, me.id]);

  useEffect(() => {
    const t = setTimeout(async () => {
      try { setResults(await searchProfiles(q, me.id)); setErr(null); } catch (e) { setErr((e as Error).message); }
    }, 250);
    return () => clearTimeout(t);
  }, [q, me.id]);

  const rel = (id: string) => friendships.find((f) => (f.requester === id && f.addressee === me.id) || (f.requester === me.id && f.addressee === id));
  const act = async (fn: () => Promise<void>) => { try { await fn(); await load(); } catch (e) { setErr((e as Error).message); } };

  const incoming = friendships.filter((f) => f.status === 'pending' && f.addressee === me.id);
  const friends = friendships.filter((f) => f.status === 'accepted');
  const other = (f: Friendship) => profiles[f.requester === me.id ? f.addressee : f.requester];

  return (
    <div className="p-4 space-y-5">
      <div className="relative">
        <Search className="h-4 w-4 absolute left-4 top-4 text-ink-500" />
        <input className="input pl-10" placeholder="Search by username" value={q} onChange={(e) => setQ(e.target.value)} autoCapitalize="none" />
      </div>
      {err && <p className="text-sm text-red-400">{err}</p>}

      {q.trim().length >= 2 && (
        <section className="space-y-1">
          <h3 className="text-xs uppercase tracking-wider text-ink-500 mb-2">Results</h3>
          {results.length === 0 && <p className="text-sm text-ink-500">No users found.</p>}
          {results.map((p) => {
            const r = rel(p.id);
            return (
              <div key={p.id} className="flex items-center gap-3 py-2">
                <Avatar name={p.username} />
                <div className="flex-1 min-w-0"><div className="font-medium truncate">@{p.username}</div></div>
                {!r && <button className="btn btn-ghost h-9 px-3 text-xs" onClick={() => act(() => sendFriendRequest(me.id, p.id))}><UserPlus className="h-4 w-4" />Add</button>}
                {r?.status === 'pending' && <span className="text-xs text-ink-500">{r.requester === me.id ? 'Requested' : 'Wants to connect'}</span>}
                {r?.status === 'accepted' && p.matrix_user_id && <button className="btn btn-primary h-9 px-3 text-xs" onClick={() => onChat(p)}><MessageCircle className="h-4 w-4" />Chat</button>}
              </div>
            );
          })}
        </section>
      )}

      {incoming.length > 0 && (
        <section className="space-y-1">
          <h3 className="text-xs uppercase tracking-wider text-ink-500 mb-2">Requests</h3>
          {incoming.map((f) => (
            <div key={f.id} className="flex items-center gap-3 py-2">
              <Avatar name={other(f)?.username ?? '?'} />
              <div className="flex-1 truncate font-medium">@{other(f)?.username ?? '…'}</div>
              <button className="p-2 rounded-full bg-ink-700" aria-label="Decline" onClick={() => act(() => removeFriendship(f.id))}><X className="h-4 w-4" /></button>
              <button className="p-2 rounded-full bg-zinc-100 text-ink-950" aria-label="Accept" onClick={() => act(() => respondToRequest(f.id, 'accepted'))}><Check className="h-4 w-4" /></button>
            </div>
          ))}
        </section>
      )}

      <section className="space-y-1">
        <h3 className="text-xs uppercase tracking-wider text-ink-500 mb-2">Friends</h3>
        {friends.length === 0 && <p className="text-sm text-ink-500">No friends yet. Search above to add someone.</p>}
        {friends.map((f) => {
          const p = other(f);
          if (!p) return null;
          return (
            <div key={f.id} className="flex items-center gap-3 py-2">
              <Avatar name={p.username} />
              <div className="flex-1 truncate font-medium">@{p.username}</div>
              <button className="btn btn-primary h-9 px-3 text-xs" disabled={!p.matrix_user_id} onClick={() => onChat(p)}><MessageCircle className="h-4 w-4" />Chat</button>
            </div>
          );
        })}
      </section>
    </div>
  );
}
