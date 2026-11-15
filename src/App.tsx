import { useCallback, useEffect, useState } from 'react';
import { Loader2, MessageSquare, Settings, Users } from 'lucide-react';
import type { Room } from 'matrix-js-sdk';
import type { Session } from '@supabase/supabase-js';
import { config, missingConfig } from './lib/config';
import { ensureProfile, fetchMatrixCredentials, provisionMatrixUser, supabase, type Profile } from './lib/supabase';
import { createEncryptedRoom, findDirectRoom, getClient, loginWithCredentials, resumeSession, stopMatrix } from './lib/matrixClient';
import { useRooms } from './hooks/useMatrixRooms';
import { useMatrixCall } from './hooks/useMatrixCall';
import AuthScreen from './screens/AuthScreen';
import ChatsTab from './screens/ChatsTab';
import ContactsTab from './screens/ContactsTab';
import SettingsTab from './screens/SettingsTab';
import ChatRoom from './screens/ChatRoom';
import CallOverlay from './components/CallOverlay';

type Tab = 'chats' | 'contacts' | 'settings';
type Boot = { phase: 'loading' } | { phase: 'signedout' } | { phase: 'error'; message: string } | { phase: 'ready'; profile: Profile };

function ConfigMissing({ keys }: { keys: string[] }) {
  return (
    <div className="h-full flex flex-col items-center justify-center px-8 text-center gap-3">
      <h1 className="text-xl font-semibold">App not configured</h1>
      <p className="text-sm text-ink-300">This build is missing: <span className="font-mono">{keys.join(', ')}</span>. Add them as GitHub Actions secrets (or a local .env) and rebuild.</p>
    </div>
  );
}

export default function App() {
  const missing = missingConfig();
  const [boot, setBoot] = useState<Boot>({ phase: 'loading' });
  const [tab, setTab] = useState<Tab>('chats');
  const [openRoomId, setOpenRoomId] = useState<string | null>(null);
  const ready = boot.phase === 'ready';
  const rooms = useRooms(ready);
  const call = useMatrixCall(ready);
  const [toast, setToast] = useState<string | null>(null);

  const startMatrix = useCallback(async (session: Session) => {
    try {
      const profile = await ensureProfile(session.user.id, (session.user.user_metadata?.username as string) || session.user.email?.split('@')[0] || 'user');
      let client = await resumeSession();
      if (!client) {
        await provisionMatrixUser();
        const creds = await fetchMatrixCredentials();
        client = await loginWithCredentials(creds);
      }
      const { data } = await supabase.from('profiles').select('*').eq('id', session.user.id).single();
      setBoot({ phase: 'ready', profile: (data as Profile) ?? profile });
    } catch (e) {
      setBoot({ phase: 'error', message: (e as Error).message || 'Could not connect' });
    }
  }, []);

  useEffect(() => {
    if (missing.length) return;
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) startMatrix(data.session); else setBoot({ phase: 'signedout' });
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' && session) { setBoot((b) => (b.phase === 'ready' ? b : { phase: 'loading' })); startMatrix(session); }
      if (event === 'SIGNED_OUT') { stopMatrix({ logout: true }); setBoot({ phase: 'signedout' }); setOpenRoomId(null); }
    });
    return () => sub.subscription.unsubscribe();
  }, [missing.length, startMatrix]);

  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(null), 3500); return () => clearTimeout(t); } }, [toast]);

  const openChatWith = async (p: Profile) => {
    if (!p.matrix_user_id) return setToast('That user has not finished setting up yet.');
    try {
      const existing = findDirectRoom(p.matrix_user_id);
      const id = existing?.roomId ?? await createEncryptedRoom({ invite: [p.matrix_user_id], direct: true });
      setTab('chats'); setOpenRoomId(id);
    } catch (e) { setToast((e as Error).message); }
  };

  const startCall = async (type: 'voice' | 'video') => {
    if (!openRoomId) return;
    try { await call.startCall(openRoomId, type); } catch (e) { setToast((e as Error).message); }
  };

  if (missing.length) return <ConfigMissing keys={missing} />;
  if (boot.phase === 'loading') return <div className="h-full flex items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-ink-300" /></div>;
  if (boot.phase === 'signedout') return <AuthScreen />;
  if (boot.phase === 'error') {
    return (
      <div className="h-full flex flex-col items-center justify-center px-8 text-center gap-4">
        <p className="text-red-400 text-sm">{boot.message}</p>
        <button className="btn btn-primary" onClick={() => { setBoot({ phase: 'loading' }); supabase.auth.getSession().then(({ data }) => data.session ? startMatrix(data.session) : setBoot({ phase: 'signedout' })); }}>Try again</button>
        <button className="btn btn-ghost" onClick={() => supabase.auth.signOut()}>Sign out</button>
      </div>
    );
  }

  const openRoom: Room | null = openRoomId ? getClient()?.getRoom(openRoomId) ?? null : null;
  const tabs: { id: Tab; label: string; icon: typeof Users }[] = [
    { id: 'chats', label: 'Chats', icon: MessageSquare },
    { id: 'contacts', label: 'Contacts', icon: Users },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="h-full relative flex flex-col px-safe">
      {openRoom ? (
        <ChatRoom room={openRoom} onBack={() => setOpenRoomId(null)} onCall={startCall} />
      ) : (
        <>
          <header className="pt-safe bg-ink-900 border-b border-ink-700"><h1 className="h-14 flex items-center px-4 text-lg font-bold capitalize">{tab}</h1></header>
          <main className="flex-1 scroll-y">
            {tab === 'chats' && <ChatsTab rooms={rooms} onOpen={(r) => setOpenRoomId(r.roomId)} />}
            {tab === 'contacts' && <ContactsTab me={boot.profile} onChat={openChatWith} />}
            {tab === 'settings' && <SettingsTab me={boot.profile} onSignOut={() => supabase.auth.signOut()} />}
          </main>
          <nav className="grid grid-cols-3 bg-ink-900 border-t border-ink-700 pb-safe">
            {tabs.map(({ id, label, icon: Icon }) => (
              <button key={id} onClick={() => setTab(id)} className={`h-14 flex flex-col items-center justify-center gap-0.5 text-[11px] ${tab === id ? 'text-zinc-100' : 'text-ink-500'}`}>
                <Icon className="h-5 w-5" />{label}
              </button>
            ))}
          </nav>
        </>
      )}
      {toast && <div className="absolute left-4 right-4 bottom-24 z-50 rounded-xl bg-ink-700 px-4 py-3 text-sm shadow-lg">{toast}</div>}
      {call.call && <CallOverlay view={call.call} onAnswer={call.answer} onHangup={call.hangup} onToggleMute={call.toggleMute} onToggleVideo={call.toggleVideo} onFlip={call.flipCamera} />}
    </div>
  );
}
