import { useState } from 'react';
import { Copy, KeyRound, LogOut } from 'lucide-react';
import { getClient, getRecoveryKey } from '../lib/matrixClient';
import type { Profile } from '../lib/supabase';

export default function SettingsTab({ me, onSignOut }: { me: Profile; onSignOut: () => void }) {
  const [key, setKey] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const c = getClient();

  const reveal = async () => {
    const k = await getRecoveryKey();
    if (k) setKey(k); else setMsg('No recovery key stored on this device.');
  };

  return (
    <div className="p-4 space-y-4">
      <div className="rounded-2xl bg-ink-800 p-4 space-y-1">
        <div className="font-semibold text-lg">@{me.username}</div>
        <div className="text-xs font-mono text-ink-300 break-all">{me.matrix_user_id}</div>
        <div className="text-xs font-mono text-ink-500">Device {c?.getDeviceId()}</div>
      </div>

      <div className="rounded-2xl bg-ink-800 p-4 space-y-3">
        <div className="flex items-center gap-2 font-semibold"><KeyRound className="h-4 w-4" />Recovery key</div>
        <p className="text-sm text-ink-300">Needed to read old messages if you sign in on a new device. Store it somewhere safe; anyone with it can read your history.</p>
        {key ? (
          <div className="space-y-2">
            <p className="font-mono text-sm break-words bg-ink-950 rounded-xl p-3">{key}</p>
            <button className="btn btn-ghost w-full" onClick={() => { navigator.clipboard?.writeText(key); setMsg('Copied'); }}><Copy className="h-4 w-4" />Copy</button>
          </div>
        ) : <button className="btn btn-ghost w-full" onClick={reveal}>Show recovery key</button>}
        {msg && <p className="text-xs text-ink-300">{msg}</p>}
      </div>

      <button className="btn w-full bg-red-950 text-red-300 border border-red-900" onClick={onSignOut}><LogOut className="h-4 w-4" />Sign out</button>
    </div>
  );
}
