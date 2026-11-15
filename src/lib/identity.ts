import { store } from './storage';
import { fingerprint, type Identity } from './crypto';

// The private key lives only in this app's private storage (and, if the user opts in,
// in an encrypted backup). It is never sent to Supabase in the clear.
const idKey = (uid: string) => `sotto.identity.${uid}`;
const pinKey = (uid: string, peer: string) => `sotto.pin.${uid}.${peer}`;

export const loadIdentity = (uid: string) => store.get<Identity>(idKey(uid));
export const saveIdentity = (uid: string, id: Identity) => store.set(idKey(uid), id);
export const eraseIdentity = (uid: string) => store.remove(idKey(uid));

/** Trust-on-first-use: remember the fingerprint of each contact's key so a change is noticed. */
export async function checkPin(uid: string, peerId: string, peerKey: JsonWebKey): Promise<'new' | 'same' | 'changed'> {
  const fp = await fingerprint(peerKey);
  const pinned = await store.get<string>(pinKey(uid, peerId));
  if (!pinned) { await store.set(pinKey(uid, peerId), fp); return 'new'; }
  return pinned === fp ? 'same' : 'changed';
}

export async function acceptNewKey(uid: string, peerId: string, peerKey: JsonWebKey) {
  await store.set(pinKey(uid, peerId), await fingerprint(peerKey));
}
