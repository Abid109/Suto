// End-to-end encryption primitives (Web Crypto only, no dependencies).
//
// Each user has one long-term ECDH P-256 key pair. For a 1:1 conversation both people
// derive the same AES-256-GCM key:  ECDH(my private, their public) -> HKDF.
// Supabase only ever sees public keys and ciphertext.

const enc = new TextEncoder();
const dec = new TextDecoder();

export interface Identity { publicKey: JsonWebKey; privateKey: JsonWebKey }
export interface EncryptedBlob { ciphertext: string; iv: string }
export interface KeyBackup { v: 1; salt: string; iv: string; iterations: number; ciphertext: string }

// ── base64 helpers ─────────────────────────────────────────────────────────────
export const b64 = (data: ArrayBuffer | Uint8Array): string => {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
export const unb64 = (s: string): Uint8Array => {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));

/** Only the fields that identify a P-256 public key, in a stable shape. */
export const canonicalPublic = (jwk: JsonWebKey): JsonWebKey => ({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y });
const publicString = (jwk: JsonWebKey) => `${jwk.x}.${jwk.y}`;

// ── identity ───────────────────────────────────────────────────────────────────
export async function generateIdentity(): Promise<Identity> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicKey = canonicalPublic(await crypto.subtle.exportKey('jwk', kp.publicKey));
  const privateKey = await crypto.subtle.exportKey('jwk', kp.privateKey);
  return { publicKey, privateKey };
}

export const isValidPublicKey = (jwk: unknown): jwk is JsonWebKey => {
  const k = jwk as JsonWebKey | null;
  return !!k && k.kty === 'EC' && k.crv === 'P-256' && typeof k.x === 'string' && typeof k.y === 'string';
};

export const samePublicKey = (a: JsonWebKey | null | undefined, b: JsonWebKey | null | undefined) =>
  !!a && !!b && a.x === b.x && a.y === b.y;

/** Short hex fingerprint of one public key. */
export async function fingerprint(pub: JsonWebKey): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(publicString(pub))));
  return Array.from(h.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Safety number for a conversation: 60 digits in 12 groups of 5, identical on both phones
 * iff both people hold the same two public keys. Compare it out loud or in person.
 */
export async function safetyNumber(a: JsonWebKey, b: JsonWebKey): Promise<string> {
  const [first, second] = [publicString(a), publicString(b)].sort();
  const h = new Uint8Array(await crypto.subtle.digest('SHA-512', enc.encode(`sotto-safety-v1|${first}|${second}`)));
  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    let n = 0;
    for (let j = 0; j < 5; j++) n = (n * 256 + h[i * 5 + j]) % 100000;
    groups.push(String(n).padStart(5, '0'));
  }
  return groups.join(' ');
}

// ── conversation key ───────────────────────────────────────────────────────────
export async function deriveConversationKey(myPrivate: JsonWebKey, myPublic: JsonWebKey, theirPublic: JsonWebKey): Promise<CryptoKey> {
  if (!isValidPublicKey(theirPublic)) throw new Error('Peer public key is invalid');
  const priv = await crypto.subtle.importKey('jwk', myPrivate, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const pub = await crypto.subtle.importKey('jwk', canonicalPublic(theirPublic), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const hkdfKey = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  // Bind the key to both identities, in a canonical order, so it is the same for both sides.
  const [first, second] = [publicString(myPublic), publicString(theirPublic)].sort();
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('sotto-dm-v1'), info: enc.encode(`${first}|${second}`) },
    hkdfKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

// ── message encryption ─────────────────────────────────────────────────────────
/** `aad` is authenticated but not stored: we use `<conversationId>:<senderId>` so the server
 *  cannot move a message to another chat or change who sent it. */
export async function encryptJson(key: CryptoKey, value: unknown, aad: string): Promise<EncryptedBlob> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, enc.encode(JSON.stringify(value)));
  return { ciphertext: b64(ct), iv: b64(iv) };
}

export async function decryptJson<T>(key: CryptoKey, blob: EncryptedBlob, aad: string): Promise<T> {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv), additionalData: enc.encode(aad) }, key, unb64(blob.ciphertext));
  return JSON.parse(dec.decode(pt)) as T;
}

// ── voice-note file encryption (fresh random key per file) ─────────────────────
export interface FileKey { key: string; iv: string }

export async function encryptFile(plain: ArrayBuffer, aad: string): Promise<{ data: ArrayBuffer; fileKey: FileKey }> {
  const raw = randomBytes(32);
  const iv = randomBytes(12);
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, plain);
  return { data, fileKey: { key: b64(raw), iv: b64(iv) } };
}

export async function decryptFile(data: ArrayBuffer, fileKey: FileKey, aad: string): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', unb64(fileKey.key), 'AES-GCM', false, ['decrypt']);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(fileKey.iv), additionalData: enc.encode(aad) }, key, data);
}

// ── passphrase-protected key backup ────────────────────────────────────────────
const ITERATIONS = 600_000;

async function passphraseKey(passphrase: string, salt: Uint8Array, iterations: number) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

export async function createBackup(identity: Identity, passphrase: string, iterations = ITERATIONS): Promise<KeyBackup> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await passphraseKey(passphrase, salt, iterations);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(identity)));
  return { v: 1, salt: b64(salt), iv: b64(iv), iterations, ciphertext: b64(ct) };
}

export async function restoreBackup(backup: KeyBackup, passphrase: string): Promise<Identity> {
  if (backup.v !== 1 || backup.iterations < 100_000 || backup.iterations > 5_000_000) throw new Error('Unsupported backup');
  const key = await passphraseKey(passphrase, unb64(backup.salt), backup.iterations);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(backup.iv) }, key, unb64(backup.ciphertext));
    const id = JSON.parse(dec.decode(pt)) as Identity;
    if (!isValidPublicKey(id.publicKey) || !id.privateKey?.d) throw new Error('bad');
    return id;
  } catch {
    throw new Error('Wrong passphrase');
  }
}
