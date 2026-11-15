import { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Loader2, LogOut } from 'lucide-react';
import { createBackup, fingerprint, type Identity } from '../lib/crypto';
import { getKeyBackup, saveKeyBackup, type Profile } from '../lib/supabase';

interface Props { me: Profile; identity: Identity; onSignOut: (erase: boolean) => void }

export default function SettingsTab({ me, identity, onSignOut }: Props) {
  const [fp, setFp] = useState('');
  const [backedUp, setBackedUp] = useState<boolean | null>(null);
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmErase, setConfirmErase] = useState(false);

  useEffect(() => { fingerprint(identity.publicKey).then((f) => setFp(f.replace(/(.{8})/g, '$1 ').trim())); }, [identity]);
  useEffect(() => { getKeyBackup(me.id).then((b) => setBackedUp(!!b)).catch(() => setBackedUp(null)); }, [me.id]);

  const backup = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (pass.length < 10) return setMsg('Use at least 10 characters. A long phrase of several words is best.');
    if (pass !== pass2) return setMsg('The passphrases do not match.');
    setBusy(true);
    try {
      await saveKeyBackup(me.id, await createBackup(identity, pass));
      setBackedUp(true); setPass(''); setPass2('');
      setMsg('Backup saved. Remember the passphrase: nobody, including us, can recover it.');
    } catch (err) { setMsg((err as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="p-4 space-y-4">
      <div className="rounded-2xl bg-ink-800 p-4 space-y-1">
        <div className="font-semibold text-lg">@{me.username}</div>
        <div className="text-[11px] text-ink-500">Key fingerprint</div>
        <div className="text-xs font-mono text-ink-300 break-words">{fp}</div>
      </div>

      <form onSubmit={backup} className="rounded-2xl bg-ink-800 p-4 space-y-3">
        <div className="flex items-center gap-2 font-semibold">
          <KeyRound className="h-4 w-4" />Key backup
          {backedUp && <span className="ml-auto text-xs text-green-400 flex items-center gap-1"><CheckCircle2 className="h-3.5 w-3.5" />Saved</span>}
        </div>
        <p className="text-sm text-ink-300">Your private key exists only on this phone. Without a backup, losing the phone means losing your message history. The backup is encrypted with a passphrase before it leaves the device.</p>
        <input className="input" type="password" placeholder="New backup passphrase" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" />
        <input className="input" type="password" placeholder="Repeat passphrase" value={pass2} onChange={(e) => setPass2(e.target.value)} autoComplete="new-password" />
        <button className="btn btn-primary w-full" disabled={busy || !pass}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}{backedUp ? 'Replace backup' : 'Create backup'}</button>
        {msg && <p className="text-xs text-ink-300">{msg}</p>}
      </form>

      <button className="btn btn-ghost w-full" onClick={() => onSignOut(false)}><LogOut className="h-4 w-4" />Sign out</button>
      {confirmErase
        ? <button className="btn w-full bg-red-950 text-red-300 border border-red-900" onClick={() => onSignOut(true)}>Confirm: sign out and erase keys</button>
        : <button className="w-full text-sm text-ink-500" onClick={() => setConfirmErase(true)}>Sign out and erase keys from this phone</button>}
      {confirmErase && !backedUp && <p className="text-xs text-amber-400">You have no backup. Erasing the keys makes your messages permanently unreadable.</p>}
    </div>
  );
}
