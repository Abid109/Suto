// Supabase Edge Function (Deno): provision-matrix-user
//
// POST { action: "provision" }  -> registers @username:domain on the Matrix homeserver
//                                   and writes profiles.matrix_user_id.
// POST { action: "credentials" } -> returns the caller's own Matrix login so each device
//                                   can log in with its own device_id.
//
// The Matrix password is HMAC-SHA256(MATRIX_PASSWORD_SECRET, supabase user id), so no
// password is ever stored. It is only returned to the authenticated owner over TLS.
//
// Secrets (supabase secrets set ...):
//   MATRIX_BASE_URL            e.g. https://matrix.example.com  (internal URL is fine)
//   MATRIX_SERVER_NAME         e.g. example.com  (the domain in @user:domain)
//   MATRIX_REGISTRATION_TOKEN  registration token configured on the homeserver
//   MATRIX_PASSWORD_SECRET     long random string, never rotate casually
// SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const need = (k: string) => {
  const v = Deno.env.get(k);
  if (!v) throw new Error(`Missing secret ${k}`);
  return v;
};

async function derivePassword(userId: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(need('MATRIX_PASSWORD_SECRET')),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(userId)));
  return Array.from(sig).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Two-step User-Interactive Auth registration with a registration token
// (supported by Continuwuity, Conduit and Synapse).
async function registerMatrixUser(localpart: string, password: string): Promise<'created' | 'exists'> {
  const base = need('MATRIX_BASE_URL').replace(/\/+$/, '');
  const url = `${base}/_matrix/client/v3/register`;
  const body = { username: localpart, password, inhibit_login: true, initial_device_display_name: 'provisioner' };
  const post = (payload: unknown) =>
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });

  let res = await post(body);
  let data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.session) {
    res = await post({
      ...body,
      auth: { type: 'm.login.registration_token', token: need('MATRIX_REGISTRATION_TOKEN'), session: data.session },
    });
    data = await res.json().catch(() => ({}));
  }
  if (res.ok) return 'created';
  if (data.errcode === 'M_USER_IN_USE') return 'exists';
  throw new Error(`Matrix registration failed: ${data.errcode ?? res.status} ${data.error ?? ''}`);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    const userClient = createClient(need('SUPABASE_URL'), need('SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: userErr } = await userClient.auth.getUser();
    if (userErr || !user) return json({ error: 'Unauthorized' }, 401);

    const admin = createClient(need('SUPABASE_URL'), need('SUPABASE_SERVICE_ROLE_KEY'));
    const { data: profile, error: profErr } = await admin
      .from('profiles').select('username, matrix_user_id').eq('id', user.id).single();
    if (profErr || !profile) return json({ error: 'Create your profile first' }, 400);

    const { action = 'provision' } = await req.json().catch(() => ({}));
    const serverName = need('MATRIX_SERVER_NAME');
    const localpart = profile.username;
    const matrixUserId = `@${localpart}:${serverName}`;
    const password = await derivePassword(user.id);

    if (action === 'provision') {
      const result = await registerMatrixUser(localpart, password);
      if (profile.matrix_user_id !== matrixUserId) {
        const { error } = await admin.from('profiles').update({ matrix_user_id: matrixUserId }).eq('id', user.id);
        if (error) throw error;
      }
      return json({ matrix_user_id: matrixUserId, result });
    }

    if (action === 'credentials') {
      if (!profile.matrix_user_id) return json({ error: 'Not provisioned yet' }, 409);
      return json({ matrix_user_id: matrixUserId, localpart, password });
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
