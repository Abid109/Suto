import { createClient } from '@supabase/supabase-js';
import { config } from './config';
import type { KeyBackup } from './crypto';

export interface Profile {
  id: string;
  username: string;
  public_key: JsonWebKey | null;
  avatar_url: string | null;
  created_at: string;
}

export interface Friendship {
  id: string;
  requester: string;
  addressee: string;
  status: 'pending' | 'accepted' | 'blocked';
}

// Placeholder values keep createClient from throwing when a build has no secrets;
// the UI shows a configuration screen in that case.
export const supabase = createClient(
  config.supabaseUrl || 'https://placeholder.supabase.co',
  config.supabaseAnonKey || 'placeholder',
  { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } },
);

export const normalizeUsername = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24);

const PROFILE_COLS = 'id, username, public_key, avatar_url, created_at';

export async function getProfile(id: string): Promise<Profile | null> {
  const { data, error } = await supabase.from('profiles').select(PROFILE_COLS).eq('id', id).maybeSingle();
  if (error) throw error;
  return data as Profile | null;
}

export async function ensureProfile(userId: string, username: string): Promise<Profile> {
  const existing = await getProfile(userId);
  if (existing) return existing;
  const { data, error } = await supabase
    .from('profiles').insert({ id: userId, username: normalizeUsername(username) }).select(PROFILE_COLS).single();
  if (error) throw error;
  return data as Profile;
}

export async function publishPublicKey(userId: string, publicKey: JsonWebKey): Promise<void> {
  const { error } = await supabase.from('profiles').update({ public_key: publicKey }).eq('id', userId);
  if (error) throw error;
}

export async function searchProfiles(query: string, myId: string): Promise<Profile[]> {
  const q = normalizeUsername(query);
  if (q.length < 2) return [];
  const { data, error } = await supabase
    .from('profiles').select(PROFILE_COLS).ilike('username', `${q}%`).neq('id', myId).limit(20);
  if (error) throw error;
  return (data ?? []) as Profile[];
}

export async function getProfilesByIds(ids: string[]): Promise<Profile[]> {
  if (!ids.length) return [];
  const { data, error } = await supabase.from('profiles').select(PROFILE_COLS).in('id', ids);
  if (error) throw error;
  return (data ?? []) as Profile[];
}

export async function getFriendships(myId: string): Promise<Friendship[]> {
  const { data, error } = await supabase
    .from('friendships').select('*').or(`requester.eq.${myId},addressee.eq.${myId}`);
  if (error) throw error;
  return (data ?? []) as Friendship[];
}

export async function sendFriendRequest(myId: string, otherId: string) {
  const { error } = await supabase.from('friendships').insert({ requester: myId, addressee: otherId });
  if (error) throw error;
}

export async function respondToRequest(id: string, status: 'accepted' | 'blocked') {
  const { error } = await supabase.from('friendships').update({ status }).eq('id', id);
  if (error) throw error;
}

export async function removeFriendship(id: string) {
  const { error } = await supabase.from('friendships').delete().eq('id', id);
  if (error) throw error;
}

// ── encrypted key backup ──
export async function getKeyBackup(userId: string): Promise<KeyBackup | null> {
  const { data, error } = await supabase.from('key_backups').select('blob').eq('user_id', userId).maybeSingle();
  if (error) throw error;
  return (data?.blob as KeyBackup | undefined) ?? null;
}

export async function saveKeyBackup(userId: string, blob: KeyBackup): Promise<void> {
  const { error } = await supabase.from('key_backups').upsert({ user_id: userId, blob, updated_at: new Date().toISOString() });
  if (error) throw error;
}
