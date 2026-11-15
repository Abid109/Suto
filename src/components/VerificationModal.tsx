import { useEffect, useState } from 'react';
import { CheckCircle2, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { CryptoEvent } from 'matrix-js-sdk/lib/crypto-api/CryptoEvent';
import type { Device } from 'matrix-js-sdk/lib/models/device';
import { requireClient } from '../lib/matrixClient';

interface DeviceRow { device: Device; verified: boolean; fingerprint: string }

const group = (fp: string) => fp.replace(/(.{4})/g, '$1 ').trim();

/** Per-user device list with fingerprints ("safety numbers") and emoji (SAS) verification. */
export default function VerificationModal({ userId, onClose }: { userId: string; onClose: () => void }) {
  const [rows, setRows] = useState<DeviceRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [emoji, setEmoji] = useState<{ list: [string, string][]; confirm: () => void; mismatch: () => void } | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const load = async () => {
    try {
      const crypto = requireClient().getCrypto();
      if (!crypto) throw new Error('Encryption is not ready');
      const map = await crypto.getUserDeviceInfo([userId], true);
      const devices = [...(map.get(userId)?.values() ?? [])];
      const out: DeviceRow[] = [];
      for (const device of devices) {
        const st = await crypto.getDeviceVerificationStatus(userId, device.deviceId);
        out.push({ device, verified: !!st?.crossSigningVerified || !!st?.signedByOwner, fingerprint: device.getFingerprint() ?? '' });
      }
      setRows(out);
    } catch (e) { setError((e as Error).message); }
  };
  useEffect(() => { load(); }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

  const runSas = async (req: unknown) => {
    setStatus('Waiting for the other device…');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = req as any;
    const startWhenReady = async () => {
      const verifier = await r.startVerification('m.sas.v1');
      verifier.on('show_sas', (sas: { sas: { emoji?: [string, string][] }; confirm: () => void; mismatch: () => void }) => {
        setStatus(null);
        setEmoji({ list: sas.sas.emoji ?? [], confirm: sas.confirm, mismatch: sas.mismatch });
      });
      await verifier.verify();
      setEmoji(null);
      setStatus('Verified ✔');
      load();
    };
    if (r.phase === 3 /* Ready */) await startWhenReady();
    else r.on('change', () => { if (r.phase === 3 && !r.verifier) startWhenReady().catch((e) => setError(e.message)); });
  };

  const verify = async (deviceId: string) => {
    try {
      setError(null);
      const req = await requireClient().getCrypto()!.requestDeviceVerification(userId, deviceId);
      await runSas(req);
    } catch (e) { setError((e as Error).message); setStatus(null); }
  };

  useEffect(() => {
    const c = requireClient();
    const onReq = (req: unknown) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const r = req as any;
      if (r.otherUserId === userId) r.accept().then(() => runSas(r)).catch((e: Error) => setError(e.message));
    };
    c.on(CryptoEvent.VerificationRequestReceived, onReq as never);
    return () => { c.off(CryptoEvent.VerificationRequestReceived, onReq as never); };
  }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="fixed inset-0 z-[90] bg-black/70 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="w-full max-w-md max-h-[85%] bg-ink-900 border border-ink-700 rounded-t-3xl sm:rounded-3xl flex flex-col pb-safe" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between p-5 border-b border-ink-700">
          <div>
            <h2 className="font-semibold">Verify devices</h2>
            <p className="text-xs text-ink-300 font-mono break-all">{userId}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-2"><X className="h-5 w-5" /></button>
        </div>
        <div className="scroll-y p-5 space-y-4">
          {emoji ? (
            <div className="space-y-4 text-center">
              <p className="text-sm text-ink-300">Check that these emoji match on both devices.</p>
              <div className="grid grid-cols-4 gap-3">
                {emoji.list.map(([e, name]) => (<div key={name} className="rounded-xl bg-ink-800 py-3"><div className="text-3xl">{e}</div><div className="text-[10px] text-ink-300 mt-1">{name}</div></div>))}
              </div>
              <div className="flex gap-3">
                <button className="btn btn-ghost flex-1" onClick={() => { emoji.mismatch(); setEmoji(null); }}>They don't match</button>
                <button className="btn btn-primary flex-1" onClick={() => { emoji.confirm(); }}>They match</button>
              </div>
            </div>
          ) : (
            <>
              {status && <p className="text-sm text-ink-300 flex items-center gap-2"><CheckCircle2 className="h-4 w-4" />{status}</p>}
              {error && <p className="text-sm text-red-400">{error}</p>}
              {!rows && !error && <p className="text-sm text-ink-300">Loading devices…</p>}
              {rows?.length === 0 && <p className="text-sm text-ink-300">No devices found for this user yet.</p>}
              {rows?.map(({ device, verified, fingerprint }) => (
                <div key={device.deviceId} className="rounded-2xl bg-ink-800 p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {verified ? <ShieldCheck className="h-5 w-5 text-green-400 shrink-0" /> : <ShieldAlert className="h-5 w-5 text-amber-400 shrink-0" />}
                      <span className="text-sm font-medium truncate">{device.displayName || device.deviceId}</span>
                    </div>
                    {!verified && <button className="btn btn-ghost h-9 px-3 text-xs" onClick={() => verify(device.deviceId)}>Verify</button>}
                  </div>
                  <p className="text-[11px] text-ink-500 font-mono">ID {device.deviceId}</p>
                  <p className="text-[11px] text-ink-300 font-mono break-words leading-5">Safety number: {group(fingerprint)}</p>
                </div>
              ))}
              <p className="text-xs text-ink-500">Compare safety numbers in person or over a trusted channel, or verify with emoji.</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
