// Sotto push relay (Supabase Edge Function). Deploy with: supabase functions deploy push --no-verify-jwt
// Secrets: FCM_SERVICE_ACCOUNT = the Firebase service-account JSON (one line).
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.
//
// It never sees a message: a push only says "kind=message|call" and the chat id.
//   register: a phone stores its FCM token under its user id, signed with its identity key (ECDSA P-256).
//   send:     a sender asks for a wake-up push for other chat members.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, authorization, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'content-type': 'application/json' } });
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sameKey = (a: any, b: any) => a?.x === b?.x && a?.y === b?.y;
const MIN_GAP_MS = 4000;      // at most one wake-up per phone every 4 s
const MAX_TARGETS = 50;

async function verify(pub: JsonWebKey, text: string, sigB64: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64(sigB64), new TextEncoder().encode(text));
  } catch { return false; }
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
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: { token, data, android: { priority: 'HIGH', ttl: data.kind === 'call' ? '45s' : '3600s' } } }),
  });
  if (r.ok) return 'ok';
  const t = await r.text();
  return /UNREGISTERED|NOT_FOUND|INVALID_ARGUMENT/.test(t) ? 'gone' : 'fail';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let b: any;
  try { b = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  const clean = (s: unknown, n: number) => String(s ?? '').slice(0, n);

  if (b.op === 'register') {
    const userId = clean(b.userId, 64), token = clean(b.token, 4096), ts = Number(b.ts);
    if (!/^usr_[A-Za-z0-9]{8,32}$/.test(userId) || token.length < 20 || !b.pub?.x || !b.pub?.y) return json({ error: 'bad request' }, 400);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60_000) return json({ error: 'stale' }, 400);
    if (!(await verify(b.pub, `reg|${userId}|${token}|${ts}`, clean(b.sig, 200)))) return json({ error: 'bad signature' }, 403);
    const { data: row } = await db.from('push_tokens').select('pub').eq('user_id', userId).maybeSingle();
    if (row && !sameKey(row.pub, b.pub)) return json({ error: 'user id belongs to another key' }, 403);
    await db.from('push_tokens').delete().eq('token', token).neq('user_id', userId);   // a token belongs to one account
    const { error } = await db.from('push_tokens').upsert({ user_id: userId, token, pub: { x: b.pub.x, y: b.pub.y }, updated_at: new Date().toISOString() });
    return error ? json({ error: 'db' }, 500) : json({ ok: true });
  }

  if (b.op === 'unregister') {
    // "Delete account": the phone asks to forget its token. Signed with the same identity key as register.
    const userId = clean(b.userId, 64), ts = Number(b.ts);
    if (!/^usr_[A-Za-z0-9]{8,32}$/.test(userId) || !b.pub?.x || !b.pub?.y) return json({ error: 'bad request' }, 400);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60_000) return json({ error: 'stale' }, 400);
    const { data: row } = await db.from('push_tokens').select('pub').eq('user_id', userId).maybeSingle();
    if (!row) return json({ ok: true });
    if (!sameKey(row.pub, b.pub) || !(await verify(b.pub, `unreg|${userId}|${ts}`, clean(b.sig, 200)))) return json({ error: 'bad signature' }, 403);
    const { error } = await db.from('push_tokens').delete().eq('user_id', userId);
    return error ? json({ error: 'db' }, 500) : json({ ok: true });
  }

  if (b.op === 'send') {
    const kind = b.kind === 'call' ? 'call' : 'message';
    const to = (Array.isArray(b.to) ? b.to : []).map((x: unknown) => clean(x, 64)).filter((x: string) => /^usr_/.test(x)).slice(0, MAX_TARGETS);
    if (!to.length) return json({ ok: true, sent: 0 });
    let sa: any;
    try { sa = JSON.parse(Deno.env.get('FCM_SERVICE_ACCOUNT') || ''); } catch { return json({ error: 'server not configured' }, 500); }
    const { data: rows } = await db.from('push_tokens').select('user_id, token, last_push_at').in('user_id', to);
    let sent = 0;
    for (const row of rows || []) {
      const last = row.last_push_at ? Date.parse(row.last_push_at) : 0;
      if (kind === 'message' && Date.now() - last < MIN_GAP_MS) continue;
      const data: Record<string, string> = { kind, room: clean(b.room, 64) };
      if (kind === 'call' && b.mode === 'video') data.mode = 'video';
      const res = await sendFcm(sa, row.token, data).catch(() => 'fail' as const);
      if (res === 'gone') await db.from('push_tokens').delete().eq('user_id', row.user_id);
      else if (res === 'ok') { sent++; await db.from('push_tokens').update({ last_push_at: new Date().toISOString() }).eq('user_id', row.user_id); }
    }
    return json({ ok: true, sent });
  }
  return json({ error: 'unknown op' }, 400);
});
