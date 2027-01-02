// Sotto push relay (Supabase Edge Function). Deploy with: supabase functions deploy push --no-verify-jwt
// Secrets:
//   FCM_SERVICE_ACCOUNT = the Firebase service-account JSON (one line) for Android FCM wake-ups.
//   VAPID_PUBLIC_KEY    = base64url uncompressed 65-byte P-256 public key for Web Push (optional; enables web/PWA/iOS push).
//   VAPID_PRIVATE_KEY   = base64url 32-byte P-256 private scalar for Web Push.
//   VAPID_SUBJECT       = mailto:you@example.com or https://your-site (optional).
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
//
// It never sees a message: a push only says "kind=message|call|sync" and the chat id.
//   vapid:          returns the public VAPID key so web/PWA clients can subscribe to Web Push.
//   register:       an Android phone stores its FCM token under its user id, signed with its identity key (ECDSA P-256).
//   unregister:     deletes both FCM token and Web Push subscriptions for the user id (account deletion).
//   web_register:   a web/PWA/iOS browser stores its Web Push subscription under its user id, signed with its identity key.
//   web_unregister: removes a specific Web Push subscription endpoint, signed with its identity key.
//   send:           a sender asks for a wake-up push for other chat members (Android FCM + Web Push).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, authorization, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'content-type': 'application/json' } });
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64urlToBytes = (s: string) => {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  return b64(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
};
const b64url = (b: ArrayBuffer | Uint8Array) => {
  const u = new Uint8Array(b as ArrayBuffer);
  let s = '';
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const concat = (...arrs: Uint8Array[]) => {
  const total = arrs.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrs) { out.set(a, off); off += a.length; }
  return out;
};
const sameKey = (a: any, b: any) => a?.x === b?.x && a?.y === b?.y;
const MIN_GAP_MS = 4000;      // at most one wake-up per device every 4 s
const MAX_TARGETS = 50;

async function verify(pub: JsonWebKey, text: string, sigB64: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64(sigB64), new TextEncoder().encode(text));
  } catch { return false; }
}

async function checkUserKeyOwner(userId: string, pub: any): Promise<boolean> {
  const { data: fcmRow } = await db.from('push_tokens').select('pub').eq('user_id', userId).maybeSingle();
  if (fcmRow && !sameKey(fcmRow.pub, pub)) return false;
  const { data: webRow } = await db.from('web_push_subs').select('pub').eq('user_id', userId).limit(1).maybeSingle();
  if (webRow && !sameKey(webRow.pub, pub)) return false;
  return true;
}

// ── Firebase access token (service account, RS256 JWT) ──
let cached: { token: string; exp: number } | null = null;
async function fcmAccess(sa: any): Promise<string> {
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const head = enc({ alg: 'RS256', typ: 'JWT' });
  const body = enc({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const pem = String(sa.private_key).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const key = await crypto.subtle.importKey('pkcs8', b64(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${body}`)));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error('FCM auth failed');
  cached = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return cached.token;
}

async function sendFcm(sa: any, token: string, data: Record<string, string>): Promise<'ok' | 'gone' | 'fail'> {
  const access = await fcmAccess(sa);
  const ttl = data.kind === 'call' ? '45s' : data.kind === 'sync' ? '120s' : '3600s';
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: { token, data, android: { priority: 'HIGH', ttl } } }),
  });
  if (r.ok) return 'ok';
  const t = await r.text();
  return /UNREGISTERED|NOT_FOUND|INVALID_ARGUMENT/.test(t) ? 'gone' : 'fail';
}

// ── Web Push (RFC 8292 VAPID ES256 + RFC 8291 aes128gcm) ──
let vapidKeyCache: CryptoKey | null = null;
async function getVapidPrivateKey(pubB64: string, privB64: string): Promise<CryptoKey> {
  if (vapidKeyCache) return vapidKeyCache;
  const pubRaw = b64urlToBytes(pubB64);
  if (pubRaw.length !== 65 || pubRaw[0] !== 4) throw new Error('Invalid VAPID_PUBLIC_KEY');
  const x = b64url(pubRaw.subarray(1, 33));
  const y = b64url(pubRaw.subarray(33, 65));
  const d = b64url(b64urlToBytes(privB64));
  vapidKeyCache = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x, y, d, ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  return vapidKeyCache;
}

async function vapidAuth(endpoint: string, pubB64: string, privB64: string, subject: string): Promise<string> {
  const aud = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud, exp, sub: subject })}`;
  const key = await getVapidPrivateKey(pubB64, privB64);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned)));
  return `vapid t=${unsigned}.${b64url(sig)}, k=${pubB64}`;
}

async function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', salt, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, ikm));
}

async function hkdfExpand(prk: Uint8Array, info: Uint8Array, len: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', prk, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const out = new Uint8Array(await crypto.subtle.sign('HMAC', key, concat(info, new Uint8Array([1]))));
  return out.subarray(0, len);
}

async function encryptWebPush(p256dhB64: string, authB64: string, payloadObj: Record<string, string>): Promise<Uint8Array> {
  const uaPublic = b64urlToBytes(p256dhB64);
  const authSecret = b64urlToBytes(authB64);
  const asKeys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asKeys.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asKeys.privateKey, 256));

  const te = new TextEncoder();
  const prkKey = await hkdfExtract(authSecret, ecdhSecret);
  const keyInfo = concat(te.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdfExpand(prkKey, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hkdfExtract(salt, ikm);
  const cek = await hkdfExpand(prk, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExpand(prk, te.encode('Content-Encoding: nonce\0'), 12);

  const plaintext = concat(te.encode(JSON.stringify(payloadObj)), new Uint8Array([2])); // delimiter 0x02 (last record)
  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, plaintext));

  // RFC 8188 header: salt(16) || rs(4, big-endian 4096) || idlen(1, 65) || keyid(65)
  const rs = new Uint8Array([0, 0, 16, 0]);
  const header = concat(salt, rs, new Uint8Array([asPublic.length]), asPublic);
  return concat(header, ciphertext);
}

async function sendWebPush(
  sub: { endpoint: string; p256dh: string; auth: string },
  data: Record<string, string>,
  vapidPub: string,
  vapidPriv: string,
  subject: string,
): Promise<'ok' | 'gone' | 'fail'> {
  try {
    const authHeader = await vapidAuth(sub.endpoint, vapidPub, vapidPriv, subject);
    const body = await encryptWebPush(sub.p256dh, sub.auth, data);
    const ttl = data.kind === 'call' ? '45' : '3600';
    const r = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        TTL: ttl,
        Urgency: 'high',
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
      },
      body,
    });
    if (r.status >= 200 && r.status < 300) return 'ok';
    if (r.status === 404 || r.status === 410) return 'gone';
    return 'fail';
  } catch {
    return 'fail';
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let b: any;
  try { b = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  const clean = (s: unknown, n: number) => String(s ?? '').slice(0, n);

  if (b.op === 'vapid') {
    const publicKey = (Deno.env.get('VAPID_PUBLIC_KEY') || '').trim();
    return json({ ok: true, publicKey });
  }

  if (b.op === 'register') {
    const userId = clean(b.userId, 64), token = clean(b.token, 4096), ts = Number(b.ts);
    if (!/^usr_[A-Za-z0-9]{8,32}$/.test(userId) || token.length < 20 || !b.pub?.x || !b.pub?.y) return json({ error: 'bad request' }, 400);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60_000) return json({ error: 'stale' }, 400);
    if (!(await verify(b.pub, `reg|${userId}|${token}|${ts}`, clean(b.sig, 200)))) return json({ error: 'bad signature' }, 403);
    if (!(await checkUserKeyOwner(userId, b.pub))) return json({ error: 'user id belongs to another key' }, 403);
    await db.from('push_tokens').delete().eq('token', token).neq('user_id', userId);   // a token belongs to one account
    const { error } = await db.from('push_tokens').upsert({ user_id: userId, token, pub: { x: b.pub.x, y: b.pub.y }, updated_at: new Date().toISOString() });
    return error ? json({ error: 'db' }, 500) : json({ ok: true });
  }

  if (b.op === 'web_register') {
    const userId = clean(b.userId, 64), endpoint = clean(b.endpoint, 2048), p256dh = clean(b.p256dh, 256), auth = clean(b.auth, 128), ts = Number(b.ts);
    if (!/^usr_[A-Za-z0-9]{8,32}$/.test(userId) || !/^https:\/\//.test(endpoint) || p256dh.length < 20 || auth.length < 10 || !b.pub?.x || !b.pub?.y) return json({ error: 'bad request' }, 400);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60_000) return json({ error: 'stale' }, 400);
    if (!(await verify(b.pub, `webreg|${userId}|${endpoint}|${ts}`, clean(b.sig, 200)))) return json({ error: 'bad signature' }, 403);
    if (!(await checkUserKeyOwner(userId, b.pub))) return json({ error: 'user id belongs to another key' }, 403);
    const { error } = await db.from('web_push_subs').upsert({
      endpoint,
      user_id: userId,
      p256dh,
      auth,
      pub: { x: b.pub.x, y: b.pub.y },
      updated_at: new Date().toISOString(),
    });
    return error ? json({ error: 'db' }, 500) : json({ ok: true });
  }

  if (b.op === 'web_unregister') {
    const userId = clean(b.userId, 64), endpoint = clean(b.endpoint, 2048), ts = Number(b.ts);
    if (!/^usr_[A-Za-z0-9]{8,32}$/.test(userId) || !/^https:\/\//.test(endpoint) || !b.pub?.x || !b.pub?.y) return json({ error: 'bad request' }, 400);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60_000) return json({ error: 'stale' }, 400);
    const { data: row } = await db.from('web_push_subs').select('pub').eq('endpoint', endpoint).eq('user_id', userId).maybeSingle();
    if (!row) return json({ ok: true });
    if (!sameKey(row.pub, b.pub) || !(await verify(b.pub, `webunreg|${userId}|${endpoint}|${ts}`, clean(b.sig, 200)))) return json({ error: 'bad signature' }, 403);
    const { error } = await db.from('web_push_subs').delete().eq('endpoint', endpoint).eq('user_id', userId);
    return error ? json({ error: 'db' }, 500) : json({ ok: true });
  }

  if (b.op === 'unregister') {
    // "Delete account": forget both FCM token and Web Push subscriptions. Signed with the same identity key.
    const userId = clean(b.userId, 64), ts = Number(b.ts);
    if (!/^usr_[A-Za-z0-9]{8,32}$/.test(userId) || !b.pub?.x || !b.pub?.y) return json({ error: 'bad request' }, 400);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60_000) return json({ error: 'stale' }, 400);
    if (!(await checkUserKeyOwner(userId, b.pub)) || !(await verify(b.pub, `unreg|${userId}|${ts}`, clean(b.sig, 200)))) return json({ error: 'bad signature' }, 403);
    const r1 = await db.from('push_tokens').delete().eq('user_id', userId);
    const r2 = await db.from('web_push_subs').delete().eq('user_id', userId);
    return (r1.error || r2.error) ? json({ error: 'db' }, 500) : json({ ok: true });
  }

  if (b.op === 'send') {
    const kind = b.kind === 'call' ? 'call' : b.kind === 'sync' ? 'sync' : 'message';
    const to = (Array.isArray(b.to) ? b.to : []).map((x: unknown) => clean(x, 64)).filter((x: string) => /^usr_/.test(x)).slice(0, MAX_TARGETS);
    if (!to.length) return json({ ok: true, sent: 0 });
    const data: Record<string, string> = { kind, room: clean(b.room, 64) };
    if (kind === 'call' && b.mode === 'video') data.mode = 'video';

    let sent = 0;

    // 1. Android FCM wake-ups (supports message, call, and silent sync)
    let sa: any = null;
    try { sa = JSON.parse(Deno.env.get('FCM_SERVICE_ACCOUNT') || ''); } catch { sa = null; }
    if (sa) {
      const { data: rows } = await db.from('push_tokens').select('user_id, token, last_push_at').in('user_id', to);
      for (const row of rows || []) {
        const last = row.last_push_at ? Date.parse(row.last_push_at) : 0;
        if (kind === 'message' && Date.now() - last < MIN_GAP_MS) continue;
        const res = await sendFcm(sa, row.token, data).catch(() => 'fail' as const);
        if (res === 'gone') await db.from('push_tokens').delete().eq('user_id', row.user_id);
        else if (res === 'ok') { sent++; if (kind !== 'sync') await db.from('push_tokens').update({ last_push_at: new Date().toISOString() }).eq('user_id', row.user_id); }
      }
    }

    // 2. Web Push (VAPID) for browser/PWA/iOS (skip silent 'sync' because browsers require userVisibleOnly)
    const vapidPub = (Deno.env.get('VAPID_PUBLIC_KEY') || '').trim();
    const vapidPriv = (Deno.env.get('VAPID_PRIVATE_KEY') || '').trim();
    const vapidSub = (Deno.env.get('VAPID_SUBJECT') || 'https://github.com/Abid109/Suto').trim();
    if (kind !== 'sync' && vapidPub && vapidPriv) {
      const { data: subs } = await db.from('web_push_subs').select('endpoint, user_id, p256dh, auth, last_push_at').in('user_id', to);
      for (const sub of subs || []) {
        const last = sub.last_push_at ? Date.parse(sub.last_push_at) : 0;
        if (kind === 'message' && Date.now() - last < MIN_GAP_MS) continue;
        const res = await sendWebPush(sub, data, vapidPub, vapidPriv, vapidSub).catch(() => 'fail' as const);
        if (res === 'gone') await db.from('web_push_subs').delete().eq('endpoint', sub.endpoint);
        else if (res === 'ok') { sent++; await db.from('web_push_subs').update({ last_push_at: new Date().toISOString() }).eq('endpoint', sub.endpoint); }
      }
    }

    return json({ ok: true, sent });
  }
  return json({ error: 'unknown op' }, 400);
});
