import { useEffect, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { safetyNumber } from '../lib/crypto';

/** Both people see the same 60 digits only if neither side's key was swapped. */
export default function SafetyNumberModal({ peerName, mine, theirs, onClose }: { peerName: string; mine: JsonWebKey; theirs: JsonWebKey; onClose: () => void }) {
  const [number, setNumber] = useState('');
  useEffect(() => { safetyNumber(mine, theirs).then(setNumber); }, [mine, theirs]);
  const groups = number.split(' ');

  return (
    <div className="fixed inset-0 z-[90] bg-black/70 flex items-end justify-center" onClick={onClose}>
      <div className="w-full max-w-md bg-ink-900 border border-ink-700 rounded-t-3xl pb-safe" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between p-5 border-b border-ink-700">
          <h2 className="font-semibold flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-green-400" />Verify @{peerName}</h2>
          <button onClick={onClose} aria-label="Close" className="p-2"><X className="h-5 w-5" /></button>
        </div>
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-4 gap-2 font-mono text-lg text-center">
            {groups.map((g, i) => <div key={i} className="rounded-lg bg-ink-800 py-2">{g}</div>)}
          </div>
          <p className="text-sm text-ink-300">If @{peerName} sees exactly the same numbers on their phone, nobody has tampered with your keys. Compare them in person or over a call you trust.</p>
        </div>
      </div>
    </div>
  );
}
