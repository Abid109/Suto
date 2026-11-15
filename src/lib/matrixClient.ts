import * as sdk from 'matrix-js-sdk';
import type { MatrixClient, Room, MatrixEvent } from 'matrix-js-sdk';
import { config } from './config';
import { store } from './storage';
import { decryptAttachment, encryptAttachment, type EncryptedFile } from './mediaCrypto';
import type { MatrixCredentials } from './supabase';

const SESSION_KEY = 'sotto.matrix.session';
const RECOVERY_KEY = 'sotto.matrix.recovery';

export interface MatrixSession {
  baseUrl: string;
  userId: string;
  accessToken: string;
  deviceId: string;
}

// ---- Single-client guarantee --------------------------------------------------
// Two MatrixClients opening the same IndexedDB crypto store corrupt it in Android
// WebView, so everything goes through this one module-level instance. Concurrent
// callers share the same in-flight start-up promise.
let client: MatrixClient | null = null;
let starting: Promise<MatrixClient> | null = null;
let recoveryKeyCache: { keyId: string; privateKey: Uint8Array } | null = null;

export const getClient = (): MatrixClient | null => client;
export const requireClient = (): MatrixClient => {
  if (!client) throw new Error('Matrix client is not running');
  return client;
};

const randomDeviceId = () => 'SOTTO' + Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();

const cryptoCallbacks = {
  getSecretStorageKey: async ({ keys }: { keys: Record<string, unknown> }): Promise<[string, Uint8Array] | null> => {
    if (recoveryKeyCache && keys[recoveryKeyCache.keyId]) return [recoveryKeyCache.keyId, recoveryKeyCache.privateKey];
    return null;
  },
};

// Put the configured TURN server (VITE_TURN_*) ahead of whatever the homeserver advertises,
// which is what makes calls work across cellular <-> Wi-Fi NATs.
function addConfiguredTurn(c: MatrixClient) {
  if (!config.turnUrl) return;
  const original = c.getTurnServers.bind(c);
  c.getTurnServers = () => [
    { urls: config.turnUrl.split(',').map((u) => u.trim()), username: config.turnUsername, credential: config.turnCredential } as never,
    ...original(),
  ];
}

async function launch(session: MatrixSession, opts: { password?: string; localpart?: string } = {}): Promise<MatrixClient> {
  const syncStore = new sdk.IndexedDBStore({
    indexedDB: window.indexedDB,
    localStorage: window.localStorage,
    dbName: `sotto-sync-${session.userId}`,
  });
  const c = sdk.createClient({
    baseUrl: session.baseUrl,
    userId: session.userId,
    accessToken: session.accessToken,
    deviceId: session.deviceId,
    store: syncStore,
    timelineSupport: true,
    cryptoCallbacks: cryptoCallbacks as never,
    fallbackICEServerAllowed: true,
    iceCandidatePoolSize: 10,
  });
  addConfiguredTurn(c);
  await syncStore.startup();

  // Modern Rust crypto stack. (No legacy initCrypto / client.crypto.)
  await c.initRustCrypto({ cryptoDatabasePrefix: `sotto-crypto-${session.userId}` });
  const cryptoApi = c.getCrypto();
  if (!cryptoApi) throw new Error('Rust crypto failed to initialise');

  const saved = await store.get<{ keyId: string; key: string }>(RECOVERY_KEY);
  if (saved) {
    recoveryKeyCache = { keyId: saved.keyId, privateKey: Uint8Array.from(atob(saved.key), (ch) => ch.charCodeAt(0)) };
  }

  // Auto-join invites.
  c.on(sdk.RoomMemberEvent.Membership, (_ev, member) => {
    if (member.userId === c.getUserId() && member.membership === 'invite') {
      c.joinRoom(member.roomId).catch((e) => console.warn('auto-join failed', e));
    }
  });

  client = c;
  await c.startClient({ initialSyncLimit: 30, lazyLoadMembers: true });

  // First login on this device: cross-signing + secret storage + key backup.
  if (opts.password && opts.localpart) {
    bootstrapEncryption(c, opts.localpart, opts.password).catch((e) => console.warn('bootstrap encryption failed', e));
  }
  return c;
}

async function bootstrapEncryption(c: MatrixClient, localpart: string, password: string) {
  const cryptoApi = c.getCrypto()!;
  const uia = async (makeRequest: (auth: unknown) => Promise<unknown>) => {
    await makeRequest({ type: 'm.login.password', identifier: { type: 'm.id.user', user: localpart }, password });
  };
  if (!(await cryptoApi.isCrossSigningReady())) {
    await cryptoApi.bootstrapCrossSigning({ authUploadDeviceSigningKeys: uia as never, setupNewCrossSigning: true });
  }
  if (!(await cryptoApi.isSecretStorageReady())) {
    const generated = await cryptoApi.createRecoveryKeyFromPassphrase();
    const keyId = 'sotto.' + Date.now().toString(36);
    recoveryKeyCache = { keyId, privateKey: generated.privateKey };
    await store.set(RECOVERY_KEY, {
      keyId,
      key: btoa(String.fromCharCode(...generated.privateKey)),
      encoded: generated.encodedPrivateKey,
    });
    await cryptoApi.bootstrapSecretStorage({
      createSecretStorageKey: async () => generated,
      setupNewSecretStorage: true,
      setupNewKeyBackup: true,
    });
  }
}

/** Log in with the credentials issued by the edge function, on a fresh per-device ID. */
export async function loginWithCredentials(creds: MatrixCredentials): Promise<MatrixClient> {
  if (client) return client;
  if (starting) return starting;
  starting = (async () => {
    const temp = sdk.createClient({ baseUrl: config.matrixBaseUrl });
    const deviceId = randomDeviceId();
    const res = await temp.login('m.login.password', {
      identifier: { type: 'm.id.user', user: creds.localpart },
      password: creds.password,
      device_id: deviceId,
      initial_device_display_name: 'Sotto Android',
    });
    const session: MatrixSession = {
      baseUrl: config.matrixBaseUrl,
      userId: res.user_id,
      accessToken: res.access_token,
      deviceId: res.device_id,
    };
    await store.set(SESSION_KEY, session);
    return launch(session, { password: creds.password, localpart: creds.localpart });
  })().finally(() => { starting = null; });
  return starting;
}

/** Resume a saved session on app start. Returns null if there is none. */
export async function resumeSession(): Promise<MatrixClient | null> {
  if (client) return client;
  if (starting) return starting;
  const session = await store.get<MatrixSession>(SESSION_KEY);
  if (!session) return null;
  starting = launch(session).finally(() => { starting = null; });
  return starting;
}

export async function stopMatrix(opts: { logout?: boolean } = {}): Promise<void> {
  const c = client;
  client = null;
  if (!c) { await store.remove(SESSION_KEY); return; }
  try {
    c.stopClient();
    if (opts.logout) await c.logout(true);
  } catch (e) { console.warn(e); }
  if (opts.logout) {
    await store.remove(SESSION_KEY);
    await store.remove(RECOVERY_KEY);
    recoveryKeyCache = null;
    try { await c.clearStores(); } catch { /* ignore */ }
  }
}

export async function getRecoveryKey(): Promise<string | null> {
  const saved = await store.get<{ encoded?: string }>(RECOVERY_KEY);
  return saved?.encoded ?? null;
}

// ---- Rooms ---------------------------------------------------------------------

const ENCRYPTION_STATE = [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }];

export async function createEncryptedRoom(opts: { invite: string[]; name?: string; direct?: boolean }): Promise<string> {
  const c = requireClient();
  const { room_id } = await c.createRoom({
    name: opts.name,
    invite: opts.invite,
    is_direct: !!opts.direct,
    visibility: sdk.Visibility.Private,
    preset: sdk.Preset.TrustedPrivateChat,
    initial_state: ENCRYPTION_STATE as never,
  });
  if (opts.direct && opts.invite[0]) {
    const existing = (c.getAccountData('m.direct' as never)?.getContent() ?? {}) as Record<string, string[]>;
    existing[opts.invite[0]] = [...(existing[opts.invite[0]] ?? []), room_id];
    await c.setAccountData('m.direct' as never, existing as never);
  }
  return room_id;
}

export function findDirectRoom(userId: string): Room | null {
  const c = requireClient();
  const direct = (c.getAccountData('m.direct' as never)?.getContent() ?? {}) as Record<string, string[]>;
  for (const id of direct[userId] ?? []) {
    const r = c.getRoom(id);
    if (r && r.getMyMembership() === 'join') return r;
  }
  return null;
}

export const isRoomEncrypted = (roomId: string) => !!requireClient().isRoomEncrypted(roomId);

export function roomTitle(room: Room): string {
  const c = requireClient();
  const direct = (c.getAccountData('m.direct' as never)?.getContent() ?? {}) as Record<string, string[]>;
  const isDirect = Object.values(direct).some((ids) => ids.includes(room.roomId));
  if (isDirect) {
    const other = room.getJoinedMembers().find((m) => m.userId !== c.getUserId()) ?? room.getMembers().find((m) => m.userId !== c.getUserId());
    if (other) return other.name || other.userId;
  }
  return room.name || 'Encrypted chat';
}

export const sendText = (roomId: string, body: string) => requireClient().sendTextMessage(roomId, body);

export function setTyping(roomId: string, typing: boolean) {
  return requireClient().sendTyping(roomId, typing, 5000).catch(() => undefined);
}

export function markRead(room: Room) {
  const c = requireClient();
  const events = room.getLiveTimeline().getEvents();
  const last = [...events].reverse().find((e) => e.getSender() !== c.getUserId() && !e.isSending());
  if (last) c.sendReadReceipt(last).catch(() => undefined);
}

// ---- Voice messages ------------------------------------------------------------

export interface VoiceInput { blob: Blob; mimeType: string; durationMs: number; waveform: number[] }

export async function sendVoiceMessage(roomId: string, v: VoiceInput): Promise<void> {
  const c = requireClient();
  const plain = await v.blob.arrayBuffer();
  const encrypted = isRoomEncrypted(roomId);
  let content: Record<string, unknown>;

  const audioMeta = { duration: v.durationMs, waveform: v.waveform };
  if (encrypted) {
    const { ciphertext, info } = await encryptAttachment(plain);
    const up = await c.uploadContent(new Blob([ciphertext], { type: 'application/octet-stream' }), { includeFilename: false, type: 'application/octet-stream' });
    const file: EncryptedFile = { ...info, url: up.content_uri, mimetype: v.mimeType };
    content = { msgtype: 'm.audio', body: 'Voice message', file, info: { mimetype: v.mimeType, size: plain.byteLength, duration: v.durationMs } };
  } else {
    const up = await c.uploadContent(v.blob, { type: v.mimeType, includeFilename: false });
    content = { msgtype: 'm.audio', body: 'Voice message', url: up.content_uri, info: { mimetype: v.mimeType, size: plain.byteLength, duration: v.durationMs } };
  }
  content['org.matrix.msc1767.text'] = 'Voice message';
  content['org.matrix.msc1767.audio'] = audioMeta;
  content['org.matrix.msc3245.voice'] = {};
  await c.sendMessage(roomId, content as never);
}

async function downloadMxc(mxc: string): Promise<ArrayBuffer> {
  const c = requireClient();
  const m = /^mxc:\/\/([^/]+)\/(.+)$/.exec(mxc);
  if (!m) throw new Error('Bad mxc url');
  const base = c.baseUrl.replace(/\/+$/, '');
  const headers = { Authorization: `Bearer ${c.getAccessToken()}` };
  for (const path of [`/_matrix/client/v1/media/download/${m[1]}/${m[2]}`, `/_matrix/media/v3/download/${m[1]}/${m[2]}`]) {
    const res = await fetch(base + path, { headers });
    if (res.ok) return res.arrayBuffer();
  }
  throw new Error('Could not download media');
}

export interface VoicePayload { src: Blob; durationMs: number; waveform: number[] }

export async function loadVoice(ev: MatrixEvent): Promise<VoicePayload> {
  const content = ev.getContent() as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const mime = content.info?.mimetype || 'audio/ogg';
  let buf: ArrayBuffer;
  if (content.file) {
    const enc = await downloadMxc(content.file.url);
    buf = await decryptAttachment(enc, content.file);
  } else if (content.url) {
    buf = await downloadMxc(content.url);
  } else throw new Error('No audio in message');
  const meta = content['org.matrix.msc1767.audio'] ?? {};
  return {
    src: new Blob([buf], { type: mime }),
    durationMs: content.info?.duration ?? meta.duration ?? 0,
    waveform: Array.isArray(meta.waveform) ? meta.waveform : [],
  };
}
