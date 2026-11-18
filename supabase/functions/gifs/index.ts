// Sotto GIF search relay (Supabase Edge Function): lets everyone search GIFs without their own API key.
// Deploy:  supabase functions deploy gifs --no-verify-jwt
// Secret:  supabase secrets set GIPHY_API_KEY=<your free key from developers.giphy.com>
// The phones call GET <function url>?q=cats (omit q for trending). Nothing about the user is sent or stored;
// the key stays on the server. Chosen GIFs are downloaded by the sender and shared as encrypted attachments.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, authorization, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};
const json = (o: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, 'content-type': 'application/json', ...extra } });

// light protection against abuse: 40 searches per minute per address (per running instance)
const hits = new Map<string, { n: number; t: number }>();
function limited(ip: string): boolean {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.t > 60_000) { hits.set(ip, { n: 1, t: now }); if (hits.size > 5000) hits.clear(); return false; }
  return ++h.n > 40;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'GET') return json({ error: 'GET only' }, 405);
  const key = Deno.env.get('GIPHY_API_KEY');
  if (!key) return json({ error: 'server not configured' }, 500);
  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  if (limited(ip)) return json({ error: 'slow down' }, 429);

  const url = new URL(req.url);
  const q = (url.searchParams.get('q') || '').trim().slice(0, 80);
  const limit = Math.min(30, Math.max(1, Number(url.searchParams.get('limit')) || 24));
  const kind = url.searchParams.get('type') === 'stickers' ? 'stickers' : 'gifs';   // transparent GIPHY stickers or normal GIFs
  const api = q
    ? `https://api.giphy.com/v1/${kind}/search?q=${encodeURIComponent(q)}&`
    : `https://api.giphy.com/v1/${kind}/trending?`;
  try {
    const r = await fetch(`${api}api_key=${encodeURIComponent(key)}&limit=${limit}&rating=pg-13`);
    if (!r.ok) return json({ error: 'upstream ' + r.status }, 502);
    const j = await r.json();
    const data = (j.data || []).map((d: any) => ({
      title: String(d.title || (kind === 'stickers' ? 'Sticker' : 'GIF')).slice(0, 80),
      small: d.images?.fixed_width_small?.url || d.images?.fixed_width?.url || '',
      full: d.images?.fixed_width?.url || d.images?.original?.url || '',
    })).filter((d: any) => d.small && d.full);
    return json({ type: kind, data }, 200, { 'cache-control': 'public, max-age=300' });
  } catch {
    return json({ error: 'upstream unreachable' }, 502);
  }
});
