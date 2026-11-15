import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Loader2, MessageSquare, Settings, Users } from 'lucide-react';
import type { Session } from '@supabase/supabase-js';
import { missingConfig } from './lib/config';
import { generateIdentity, restoreBackup, samePublicKey, type Identity } from './lib/crypto';
import { eraseIdentity, loadIdentity, saveIdentity } from './lib/identity';
import { chat } from './lib/chatStore';
import { ensureProfile, getKeyBackup, getProfile, publishPublicKey, supabase, type Profile } from './lib/supabase';
import { useCall } from './hooks/useCall';
import AuthScreen from './screens/AuthScreen';
import ChatsTab from './screens/ChatsTab';
import ContactsTab from './screens/ContactsTab';
import SettingsTab from './screens/SettingsTab';
import ChatRoom from './screens/ChatRoom';
import KeySetupScreen from './screens/KeySetupScreen';
import CallOverlay from './components/CallOverlay';

type Tab = 'chats' | 'contacts' | 'settings';
type Boot =
  | { phase: 'loading' }
  | { phase: 'signedout' }
  | { phase: 'error'; message: string }
  | { phase: 'keysetup'; profile: Profile; reason: 'new-device' | 'mismatch'; hasBackup: boolean }
  | { phase: 'ready'; profile: Profile; identity: Identity };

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
  const [openId, setOpenId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const snap = useSyncExternalStore(chat.subscribe, chat.getSnapshot);
  const userId = boot.phase === 'ready' ? boot.profile.id : null;
  const call = useCall(userId);

  const finishReady = useCallback(async (profile: Profile, identity: Identity) => {
    await chat.start(profile, identity);
    setBoot({ phase: 'ready', profile, identity });
  }, []);

  const startSession = useCallback(async (session: Session) => {
    try {
      const uid = session.user.id;
      let profile = await ensureProfile(uid, (session.user.user_metadata?.username as string) || session.user.email?.split('@')[0] || 'user');
      const local = await loadIdentity(uid);

      if (local && samePublicKey(local.publicKey, profile.public_key)) return await finishReady(profile, local);

      if (local && !profile.public_key) { // keys exist here but were never published
        await publishPublicKey(uid, local.publicKey);
        profile = (await getProfile(uid)) ?? profile;
        return await finishReady(profile, local);
      }
      if (!local && !profile.public_key) { // brand-new account
        const fresh = await generateIdentity();
        await saveIdentity(uid, fresh);
        await publishPublicKey(uid, fresh.publicKey);
        profile = (await getProfile(uid)) ?? profile;
        return await finishReady(profile, fresh);
      }
      // Keys exist on the server but this device doesn't match them.
      const hasBackup = !!(await getKeyBackup(uid));
      setBoot({ phase: 'keysetup', profile, reason: local ? 'mismatch' : 'new-device', hasBackup });
    } catch (e) {
      setBoot({ phase: 'error', message: (e as Error).message || 'Could not start' });
    }
  }, [finishReady]);

  useEffect(() => {
    if (missing.length) return;
    supabase.auth.getSession().then(({ data }) => { if (data.session) void startSession(data.session); else setBoot({ phase: 'signedout' }); });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' && session) setBoot((b) => (b.phase === 'ready' ? b : { phase: 'loading' }));
      if (event === 'SIGNED_IN' && session) void startSession(session);
      if (event === 'SIGNED_OUT') { void chat.stop(); setBoot({ phase: 'signedout' }); setOpenId(null); }
    });
    return () => sub.subscription.unsubscribe();
  }, [missing.length, startSession]);

  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(null), 3500); return () => clearTimeout(t); } }, [toast]);

  const signOut = async (erase: boolean) => {
    if (erase && boot.phase === 'ready') await eraseIdentity(boot.profile.id);
    await supabase.auth.signOut();
  };

  const openChatWith = async (p: Profile) => {
    try { setOpenId(await chat.openConversation(p.id)); setTab('chats'); } catch (e) { setToast((e as Error).message); }
  };

  const startCall = async (type: 'voice' | 'video') => {
    if (!openId) return;
    try { await call.startCall(openId, type); } catch (e) { setToast((e as Error).message); }
  };

  if (missing.length) return <ConfigMissing keys={missing} />;
  if (boot.phase === 'loading') return <div className="h-full flex items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-ink-300" /></div>;
  if (boot.phase === 'signedout') return <AuthScreen />;
  if (boot.phase === 'error') {
    return (
      <div className="h-full flex flex-col items-center justify-center px-8 text-center gap-4">
        <p className="text-red-400 text-sm">{boot.message}</p>
        <button className="btn btn-primary" onClick={() => { setBoot({ phase: 'loading' }); supabase.auth.getSession().then(({ data }) => (data.session ? startSession(data.session) : setBoot({ phase: 'signedout' }))); }}>Try again</button>
        <button className="btn btn-ghost" onClick={() => supabase.auth.signOut()}>Sign out</button>
      </div>
    );
  }
  if (boot.phase === 'keysetup') {
    const { profile } = boot;
    return (
      <KeySetupScreen
        hasBackup={boot.hasBackup} reason={boot.reason} onSignOut={() => supabase.auth.signOut()}
        onRestore={async (pass) => {
          const backup = await getKeyBackup(profile.id);
          if (!backup) throw new Error('No backup found');
          const id = await restoreBackup(backup, pass);
          if (!samePublicKey(id.publicKey, profile.public_key)) throw new Error('That backup is older than your current keys. Reset keys instead.');
          await saveIdentity(profile.id, id);
          await finishReady(profile, id);
        }}
        onReset={async () => {
          const fresh = await generateIdentity();
          await saveIdentity(profile.id, fresh);
          await publishPublicKey(profile.id, fresh.publicKey);
          await finishReady({ ...profile, public_key: fresh.publicKey }, fresh);
        }}
      />
    );
  }

  const { profile, identity } = boot;
  const unreadTotal = snap.conversations.reduce((n, c) => n + chat.unreadCount(c.id), 0);
  const tabs: { id: Tab; label: string; icon: typeof Users }[] = [
    { id: 'chats', label: 'Chats', icon: MessageSquare },
    { id: 'contacts', label: 'Contacts', icon: Users },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="h-full relative flex flex-col px-safe">
      {openId ? (
        <ChatRoom conversationId={openId} snap={snap} me={profile.id} identity={identity} onBack={() => setOpenId(null)} onCall={startCall} />
      ) : (
        <>
          <header className="pt-safe bg-ink-900 border-b border-ink-700"><h1 className="h-14 flex items-center px-4 text-lg font-bold capitalize">{tab}</h1></header>
          <main className="flex-1 scroll-y">
            {tab === 'chats' && <ChatsTab snap={snap} onOpen={(c) => setOpenId(c.id)} />}
            {tab === 'contacts' && <ContactsTab me={profile} onChat={openChatWith} />}
            {tab === 'settings' && <SettingsTab me={profile} identity={identity} onSignOut={signOut} />}
          </main>
          <nav className="grid grid-cols-3 bg-ink-900 border-t border-ink-700 pb-safe">
            {tabs.map(({ id, label, icon: Icon }) => (
              <button key={id} onClick={() => setTab(id)} className={`relative h-14 flex flex-col items-center justify-center gap-0.5 text-[11px] ${tab === id ? 'text-zinc-100' : 'text-ink-500'}`}>
                <Icon className="h-5 w-5" />{label}
                {id === 'chats' && unreadTotal > 0 && <span className="absolute top-2 left-1/2 ml-2 min-w-4 h-4 px-1 rounded-full bg-zinc-100 text-ink-950 text-[10px] font-bold flex items-center justify-center">{unreadTotal}</span>}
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
