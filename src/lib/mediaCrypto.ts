// Client-side attachment encryption per the Matrix spec (AES-256-CTR + SHA-256),
// used for voice notes in encrypted rooms.

export interface EncryptedFile {
  url: string;
  key: JsonWebKey & { kty: 'oct'; alg: 'A256CTR'; ext: true; key_ops: string[]; k: string };
  iv: string;
  hashes: { sha256: string };
  v: 'v2';
  mimetype?: string;
}

const b64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/=+$/, '');
};
const unb64 = (s: string) => {
  const std = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(std + '='.repeat((4 - (std.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export async function encryptAttachment(plain: ArrayBuffer): Promise<{ ciphertext: ArrayBuffer; info: Omit<EncryptedFile, 'url'> }> {
  const iv = new Uint8Array(16);
  crypto.getRandomValues(iv.subarray(0, 8)); // upper 8 bytes random, counter half stays zero
  const key = await crypto.subtle.generateKey({ name: 'AES-CTR', length: 256 }, true, ['encrypt', 'decrypt']);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-CTR', counter: iv, length: 64 }, key, plain);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', ciphertext));
  const jwk = (await crypto.subtle.exportKey('jwk', key)) as EncryptedFile['key'];
  return {
    ciphertext,
    info: { v: 'v2', key: { ...jwk, key_ops: ['encrypt', 'decrypt'], ext: true }, iv: b64(iv), hashes: { sha256: b64(hash) } },
  };
}

export async function decryptAttachment(ciphertext: ArrayBuffer, info: Omit<EncryptedFile, 'url'>): Promise<ArrayBuffer> {
  const expected = info.hashes?.sha256;
  if (!expected) throw new Error('Attachment has no hash');
  const actual = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', ciphertext)));
  if (actual !== expected.replace(/=+$/, '')) throw new Error('Attachment hash mismatch');
  const key = await crypto.subtle.importKey('jwk', info.key, { name: 'AES-CTR' }, false, ['decrypt']);
  return crypto.subtle.decrypt({ name: 'AES-CTR', counter: unb64(info.iv), length: 64 }, key, ciphertext);
}
