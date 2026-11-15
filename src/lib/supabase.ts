import { createClient } from '@supabase/supabase-js';
import { config } from './config';

export interface Profile {
  id: string;
  username: string;
  matrix_user_id: string | null;
  avatar_url: string | null;
  created_at: string;
}

export interface Friendship {
  id: string;
  requester: string;
  addressee: string;
  status: 'pending' | 'accepted' | 'blocked';
}

// Placeholder values keep createClient from throwing when the build has no secrets;
// the UI shows a configuration screen in that case.
export const supabase = createClient(
  config.supabaseUrl || 'https://placeholder.supabase.co',
  config.supabaseAnonKey || 'placeholder',
  { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } },
);

export const normalizeUsername = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24);

export async function searchProfiles(query: string, myId: string): Promise<Profile[]> {
  const q = normalizeUsername(query);
  if (q.length < 2) return [];
  const { data, error } = await supabase
    .from('profiles').select('*').ilike('username', `${q}%`).neq('id', myId).limit(20);
  if (error) throw error;
  return (data ?? []) as Profile[];
}

export async function getFriendships(myId: string): Promise<Friendship[]> {
  const { data, error } = await supabase
    .from('friendships').select('*').or(`requester.eq.${myId},addressee.eq.${myId}`);
  if (error) throw error;
  return (data ?? []) as Friendship[];
}

export async function getProfilesByIds(ids: string[]): Promise<Profile[]> {
  if (!ids.length) return [];
  const { data, error } = await supabase.from('profiles').select('*').in('id', ids);
  if (error) throw error;
  return (data ?? []) as Profile[];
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

export async function ensureProfile(userId: string, username: string): Promise<Profile> {
  const { data: existing } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
  if (existing) return existing as Profile;
  const { data, error } = await supabase
    .from('profiles').insert({ id: userId, username: normalizeUsername(username) }).select().single();
  if (error) throw error;
  return data as Profile;
}

export interface MatrixCredentials { matrix_user_id: string; localpart: string; password: string }

export async function provisionMatrixUser(): Promise<void> {
  const { error } = await supabase.functions.invoke('provision-matrix-user', { body: { action: 'provision' } });
  if (error) throw error;
}

export async function fetchMatrixCredentials(): Promise<MatrixCredentials> {
  const { data, error } = await supabase.functions.invoke('provision-matrix-user', { body: { action: 'credentials' } });
  if (error) throw error;
  return data as MatrixCredentials;
}
