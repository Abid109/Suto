// Sotto call relay credentials (Supabase Edge Function): gives every phone a TURN relay without typing anything.
// Deploy:  supabase functions deploy turn --no-verify-jwt
// Secrets: supabase secrets set METERED_APP=<your metered app name> METERED_API_KEY=<API key from the Metered dashboard>
//   METERED_APP is the part before ".metered.live" in your dashboard URL (for example "sotto" for sotto.metered.live).
//   Or, if your Metered credential page only gave you a username and password, set METERED_USERNAME and METERED_PASSWORD
//   instead (METERED_APP and METERED_API_KEY are then not needed).
// Phones call GET <function url> and get { iceServers: [...] }. Calls themselves stay end-to-end encrypted (WebRTC DTLS);
// the relay only forwards encrypted packets.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, authorization, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};
const json = (o: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, 'content-type': 'application/json', ...extra } });

// light protection against abuse: 20 requests per minute per address (per running instance)
const hits = new Map<string, { n: number; t: number }>();
function limited(ip: string): boolean {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.t > 60_000) { hits.set(ip, { n: 1, t: now }); if (hits.size > 5000) hits.clear(); return false; }
  return ++h.n > 20;
}

let cache: { at: number; servers: unknown[] } | null = null;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'GET') return json({ error: 'GET only' }, 405);
  const app = Deno.env.get('METERED_APP'), key = Deno.env.get('METERED_API_KEY');
  const user = Deno.env.get('METERED_USERNAME'), pass = Deno.env.get('METERED_PASSWORD');
  if (!(app && key) && !(user && pass)) return json({ error: 'server not configured' }, 500);
  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  if (limited(ip)) return json({ error: 'slow down' }, 429);
  if (user && pass && !(app && key)) {
    // static Metered credential (username + password)
    return json({
      iceServers: [
        { urls: 'stun:stun.relay.metered.ca:80' },
        { urls: 'turn:global.relay.metered.ca:80', username: user, credential: pass },
        { urls: 'turn:global.relay.metered.ca:80?transport=tcp', username: user, credential: pass },
        { urls: 'turn:global.relay.metered.ca:443', username: user, credential: pass },
        { urls: 'turns:global.relay.metered.ca:443?transport=tcp', username: user, credential: pass },
      ],
    }, 200, { 'cache-control': 'public, max-age=300' });
  }
  if (cache && Date.now() - cache.at < 10 * 60_000) return json({ iceServers: cache.servers }, 200, { 'cache-control': 'public, max-age=300' });
  try {
    const r = await fetch(`https://${encodeURIComponent(app)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(key)}`);
    if (!r.ok) return json({ error: 'upstream ' + r.status }, 502);
    const servers = await r.json();
    if (!Array.isArray(servers) || !servers.length) return json({ error: 'no servers' }, 502);
    cache = { at: Date.now(), servers };
    return json({ iceServers: servers }, 200, { 'cache-control': 'public, max-age=300' });
  } catch {
    return json({ error: 'upstream unreachable' }, 502);
  }
});
