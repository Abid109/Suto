import { generateIdentity, deriveConversationKey, encryptJson, decryptJson, encryptFile, decryptFile, createBackup, restoreBackup, safetyNumber, fingerprint, samePublicKey } from '../src/lib/crypto.ts';
let pass = 0, fail = 0;
const t = async (name: string, fn: () => Promise<boolean>) => { try { (await fn()) ? (pass++, console.log('PASS', name)) : (fail++, console.log('FAIL', name)); } catch (e) { fail++; console.log('FAIL', name, (e as Error).message); } };
const rejects = async (p: Promise<unknown>) => { try { await p; return false; } catch { return true; } };

const alice = await generateIdentity(), bob = await generateIdentity(), eve = await generateIdentity();
const kA = await deriveConversationKey(alice.privateKey, alice.publicKey, bob.publicKey);
const kB = await deriveConversationKey(bob.privateKey, bob.publicKey, alice.publicKey);
const kE = await deriveConversationKey(eve.privateKey, eve.publicKey, alice.publicKey);
const aad = 'conv-1:alice';

await t('alice -> bob roundtrip', async () => { const b = await encryptJson(kA, { t: 'text', text: 'héllo 👋' }, aad); return (await decryptJson<any>(kB, b, aad)).text === 'héllo 👋'; });
await t('bob -> alice roundtrip', async () => { const b = await encryptJson(kB, { n: 42 }, aad); return (await decryptJson<any>(kA, b, aad)).n === 42; });
await t('third party cannot decrypt', async () => { const b = await encryptJson(kA, { x: 1 }, aad); return rejects(decryptJson(kE, b, aad)); });
await t('moved to another conversation fails (AAD)', async () => { const b = await encryptJson(kA, { x: 1 }, aad); return rejects(decryptJson(kB, b, 'conv-2:alice')); });
await t('changed sender fails (AAD)', async () => { const b = await encryptJson(kA, { x: 1 }, aad); return rejects(decryptJson(kB, b, 'conv-1:bob')); });
await t('flipped ciphertext byte fails', async () => { const b = await encryptJson(kA, { x: 1 }, aad); const raw = atob(b.ciphertext); const bad = btoa(String.fromCharCode(raw.charCodeAt(0) ^ 1) + raw.slice(1)); return rejects(decryptJson(kB, { ...b, ciphertext: bad }, aad)); });
await t('IVs are unique per message', async () => { const a = await encryptJson(kA, 1, aad), b = await encryptJson(kA, 1, aad); return a.iv !== b.iv && a.ciphertext !== b.ciphertext; });
await t('safety number identical both sides, 12x5 digits', async () => { const s1 = await safetyNumber(alice.publicKey, bob.publicKey), s2 = await safetyNumber(bob.publicKey, alice.publicKey); return s1 === s2 && /^(\d{5} ){11}\d{5}$/.test(s1); });
await t('safety number changes with a different key', async () => (await safetyNumber(alice.publicKey, bob.publicKey)) !== (await safetyNumber(alice.publicKey, eve.publicKey)));
await t('fingerprint stable + 32 hex', async () => { const f = await fingerprint(alice.publicKey); return f === (await fingerprint(alice.publicKey)) && /^[0-9a-f]{32}$/.test(f); });
await t('voice file roundtrip 1MB', async () => { const data = new Uint8Array(1_000_000); for (let i = 0; i < data.length; i += 65536) crypto.getRandomValues(data.subarray(i, Math.min(i + 65536, data.length))); const { data: ct, fileKey } = await encryptFile(data.buffer, 'conv-1'); const pt = new Uint8Array(await decryptFile(ct, fileKey, 'conv-1')); return pt.length === data.length && pt.every((v, i) => v === data[i]) && ct.byteLength === data.length + 16; });
await t('voice file wrong AAD fails', async () => { const { data: ct, fileKey } = await encryptFile(new Uint8Array(100).buffer, 'conv-1'); return rejects(decryptFile(ct, fileKey, 'conv-2')); });
await t('backup restores identical key', async () => { const bk = await createBackup(alice, 'correct horse battery', 100_000); const r = await restoreBackup(bk, 'correct horse battery'); return samePublicKey(r.publicKey, alice.publicKey) && r.privateKey.d === alice.privateKey.d; });
await t('backup wrong passphrase rejected', async () => { const bk = await createBackup(alice, 'correct horse battery', 100_000); return rejects(restoreBackup(bk, 'wrong passphrase!')); });
await t('backup blob contains no private key material', async () => { const bk = await createBackup(alice, 'pw-pw-pw-pw-pw', 100_000); return !JSON.stringify(bk).includes(alice.privateKey.d!); });
await t('restored key still decrypts old messages', async () => { const b = await encryptJson(kA, { s: 'old' }, aad); const r = await restoreBackup(await createBackup(alice, 'pw-pw-pw-pw-pw', 100_000), 'pw-pw-pw-pw-pw'); const k = await deriveConversationKey(r.privateKey, r.publicKey, bob.publicKey); return (await decryptJson<any>(k, b, aad)).s === 'old'; });
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
