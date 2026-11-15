import { useState } from 'react';
import { KeyRound, Loader2 } from 'lucide-react';

interface Props {
  hasBackup: boolean;
  reason: 'new-device' | 'mismatch';
  onRestore: (passphrase: string) => Promise<void>;
  onReset: () => Promise<void>;
  onSignOut: () => void;
}

export default function KeySetupScreen({ hasBackup, reason, onRestore, onReset, onSignOut }: Props) {
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="h-full flex flex-col justify-center px-6 pt-safe pb-safe max-w-md mx-auto w-full gap-4">
      <div className="text-center space-y-2">
        <KeyRound className="h-10 w-10 mx-auto text-ink-300" />
        <h1 className="text-xl font-bold">{reason === 'mismatch' ? 'Your encryption keys changed' : 'Restore your encryption keys'}</h1>
        <p className="text-sm text-ink-300">
          {reason === 'mismatch'
            ? 'This account\'s keys were replaced on another device, so this phone can no longer read new messages.'
            : 'This is a new device. Your private keys never leave your devices, so they must be restored to read your history.'}
        </p>
      </div>

      {hasBackup ? (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(() => onRestore(pass)); }}>
          <input className="input" type="password" placeholder="Backup passphrase" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" required />
          <button className="btn btn-primary w-full h-12" disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}Restore from backup</button>
        </form>
      ) : (
        <p className="text-sm text-amber-400 text-center">No backup was found for this account.</p>
      )}

      {err && <p className="text-sm text-red-400 text-center">{err}</p>}

      <div className="rounded-2xl border border-ink-700 p-4 space-y-3">
        <p className="text-sm text-ink-300">Or start fresh with new keys. Old messages will stay unreadable, and your contacts will see a safety-number change.</p>
        {confirmReset
          ? <button className="btn w-full bg-red-950 text-red-300 border border-red-900" disabled={busy} onClick={() => run(onReset)}>Yes, reset my keys</button>
          : <button className="btn btn-ghost w-full" onClick={() => setConfirmReset(true)}>Reset keys</button>}
      </div>
      <button className="text-sm text-ink-500" onClick={onSignOut}>Sign out</button>
    </div>
  );
}
