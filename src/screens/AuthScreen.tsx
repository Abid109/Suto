import { useState } from 'react';
import { Loader2, ShieldCheck } from 'lucide-react';
import { ensureProfile, normalizeUsername, supabase } from '../lib/supabase';

export default function AuthScreen() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signup');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null); setInfo(null); setBusy(true);
    try {
      if (mode === 'signup') {
        const name = normalizeUsername(username);
        if (!/^[a-z0-9_]{3,24}$/.test(name)) throw new Error('Username must be 3-24 letters, numbers or _');
        if (password.length < 8) throw new Error('Password must be at least 8 characters');
        const { data, error } = await supabase.auth.signUp({ email, password, options: { data: { username: name } } });
        if (error) throw error;
        if (!data.session) { setInfo('Check your email to confirm your account, then sign in.'); setMode('signin'); return; }
        await ensureProfile(data.user!.id, name);
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally { setBusy(false); }
  };

  return (
    <div className="h-full flex flex-col justify-center px-6 pt-safe pb-safe max-w-md mx-auto w-full">
      <div className="flex flex-col items-center mb-8">
        <img src="/icon.png" alt="" className="h-20 w-20 rounded-[22px] mb-4" />
        <h1 className="text-2xl font-bold">Sotto</h1>
        <p className="text-sm text-ink-300 flex items-center gap-1.5 mt-1"><ShieldCheck className="h-4 w-4" />End-to-end encrypted messaging</p>
      </div>
      <form onSubmit={submit} className="space-y-3">
        {mode === 'signup' && <input className="input" placeholder="Username" value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" autoCorrect="off" required />}
        <input className="input" type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
        <input className="input" type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required />
        {err && <p className="text-sm text-red-400">{err}</p>}
        {info && <p className="text-sm text-green-400">{info}</p>}
        <button className="btn btn-primary w-full h-12" disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}{mode === 'signup' ? 'Create account' : 'Sign in'}</button>
      </form>
      <button className="mt-4 text-sm text-ink-300" onClick={() => { setMode(mode === 'signup' ? 'signin' : 'signup'); setErr(null); }}>
        {mode === 'signup' ? 'Already have an account? Sign in' : 'New here? Create an account'}
      </button>
    </div>
  );
}
