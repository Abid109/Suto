import type { RealtimeChannel } from '@supabase/supabase-js';
import {
  decryptFile, decryptJson, deriveConversationKey, encryptFile, encryptJson, fingerprint, isValidPublicKey,
  type FileKey, type Identity,
} from './crypto';
import { getProfilesByIds, supabase, type Profile } from './supabase';

export interface VoiceMeta extends FileKey { path: string; mime: string; durationMs: number; waveform: number[] }
export interface ChatMessage {
  id: string;
  conversationId: string;
  senderId: string;
  createdAt: number;
  readAt: number | null;
  kind: 'text' | 'voice' | 'undecryptable';
  text?: string;
  voice?: VoiceMeta;
  status?: 'sending' | 'failed';
}
export interface Peer { id: string; username: string; publicKey: JsonWebKey | null }
export interface Conversation { id: string; peer: Peer; createdAt: number }
export interface VoiceInput { blob: Blob; mimeType: string; durationMs: number; waveform: number[] }

export interface ChatSnapshot {
  ready: boolean;
  conversations: Conversation[];
  messages: Record<string, ChatMessage[]>;
  typing: Record<string, boolean>;
}

interface MessageRow { id: string; conversation_id: string; sender_id: string; ciphertext: string; iv: string; created_at: string; read_at: string | null }
interface ConversationRow { id: string; user_a: string; user_b: string; created_at: string }
type Payload = { t: 'text'; text: string } | { t: 'voice'; voice: VoiceMeta };

const HISTORY = 100;
const aadFor = (conversationId: string, senderId: string) => `${conversationId}:${senderId}`;

/**
 * Holds every conversation and message in memory, decrypted on this device only.
 * Realtime subscriptions keep it live; UI reads it through useSyncExternalStore.
 */
class ChatStore {
  private snap: ChatSnapshot = { ready: false, conversations: [], messages: {}, typing: {} };
  private listeners = new Set<() => void>();
  private me: Profile | null = null;
  private identity: Identity | null = null;
  private keys = new Map<string, CryptoKey>();
  private dbChannel: RealtimeChannel | null = null;
  private typingChannels = new Map<string, RealtimeChannel>();
  private typingTimers = new Map<string, number>();
  private lastTypingSent = 0;
  private subscribedOnce = false;

  subscribe = (cb: () => void) => { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; };
  getSnapshot = () => this.snap;
  private set(patch: Partial<ChatSnapshot>) { this.snap = { ...this.snap, ...patch }; this.listeners.forEach((l) => l()); }

  get userId() { return this.me?.id ?? ''; }

  // ── lifecycle ──────────────────────────────────────────────────────────────
  async start(me: Profile, identity: Identity) {
    await this.stop();
    this.me = me;
    this.identity = identity;
    await this.loadConversations();
    await this.loadRecent();
    this.set({ ready: true });

    this.subscribedOnce = false;
    this.dbChannel = supabase.channel('sotto-db-' + me.id)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (p) => { void this.ingest(p.new as MessageRow); })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, (p) => this.applyUpdate(p.new as MessageRow))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'conversations' }, () => { void this.loadConversations(); })
      .subscribe((status) => {
        if (status !== 'SUBSCRIBED') return;
        // After a reconnect, catch up on anything missed while offline.
        if (this.subscribedOnce) void this.loadRecent();
        this.subscribedOnce = true;
      });
  }

  async stop() {
    if (this.dbChannel) await supabase.removeChannel(this.dbChannel);
    for (const ch of this.typingChannels.values()) await supabase.removeChannel(ch);
    this.dbChannel = null;
    this.typingChannels.clear();
    this.typingTimers.forEach((t) => window.clearTimeout(t));
    this.typingTimers.clear();
    this.keys.clear();
    this.me = null;
    this.identity = null;
    this.snap = { ready: false, conversations: [], messages: {}, typing: {} };
    this.listeners.forEach((l) => l());
  }

  // ── conversations ──────────────────────────────────────────────────────────
  async loadConversations() {
    if (!this.me) return;
    const { data, error } = await supabase.from('conversations').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    const rows = (data ?? []) as ConversationRow[];
    const peerIds = rows.map((r) => (r.user_a === this.me!.id ? r.user_b : r.user_a));
    const profiles = new Map((await getProfilesByIds(peerIds)).map((p) => [p.id, p]));
    const conversations: Conversation[] = rows.map((r) => {
      const peerId = r.user_a === this.me!.id ? r.user_b : r.user_a;
      const p = profiles.get(peerId);
      return {
        id: r.id,
        createdAt: Date.parse(r.created_at),
        peer: { id: peerId, username: p?.username ?? 'unknown', publicKey: isValidPublicKey(p?.public_key) ? p!.public_key : null },
      };
    });
    this.set({ conversations });
    conversations.forEach((c) => this.watchTyping(c.id));
  }

  /** Open (or create) the 1:1 conversation with an accepted friend. */
  async openConversation(peerId: string): Promise<string> {
    const me = this.me!;
    const existing = this.snap.conversations.find((c) => c.peer.id === peerId);
    if (existing) return existing.id;
    const [a, b] = me.id < peerId ? [me.id, peerId] : [peerId, me.id];
    const { error } = await supabase.from('conversations').insert({ user_a: a, user_b: b });
    if (error && error.code !== '23505') throw error; // 23505 = already exists
    await this.loadConversations();
    const created = this.snap.conversations.find((c) => c.peer.id === peerId);
    if (!created) throw new Error('Could not open the conversation');
    return created.id;
  }

  /** Re-read the peer's public key (it changes if they reset their keys). */
  async refreshPeer(conversationId: string): Promise<Peer | null> {
    const conv = this.snap.conversations.find((c) => c.id === conversationId);
    if (!conv) return null;
    const [p] = await getProfilesByIds([conv.peer.id]);
    if (!p) return conv.peer;
    const peer: Peer = { id: p.id, username: p.username, publicKey: isValidPublicKey(p.public_key) ? p.public_key : null };
    if (peer.publicKey?.x !== conv.peer.publicKey?.x || peer.publicKey?.y !== conv.peer.publicKey?.y) {
      for (const k of [...this.keys.keys()]) if (k.startsWith(conversationId + ':')) this.keys.delete(k);
    }
    this.set({ conversations: this.snap.conversations.map((c) => (c.id === conversationId ? { ...c, peer } : c)) });
    return peer;
  }

  // ── keys ───────────────────────────────────────────────────────────────────
  private async keyFor(conv: Conversation): Promise<CryptoKey> {
    if (!conv.peer.publicKey || !this.identity) throw new Error(`@${conv.peer.username} has not set up encryption yet`);
    const cacheKey = `${conv.id}:${await fingerprint(conv.peer.publicKey)}`;
    let key = this.keys.get(cacheKey);
    if (!key) {
      key = await deriveConversationKey(this.identity.privateKey, this.identity.publicKey, conv.peer.publicKey);
      this.keys.set(cacheKey, key);
    }
    return key;
  }

  // ── receiving ──────────────────────────────────────────────────────────────
  private async loadRecent() {
    const { data, error } = await supabase.from('messages').select('*').order('created_at', { ascending: false }).limit(300);
    if (error) throw error;
    for (const row of ((data ?? []) as MessageRow[]).reverse()) await this.ingest(row);
  }

  async loadHistory(conversationId: string) {
    const { data, error } = await supabase.from('messages').select('*').eq('conversation_id', conversationId)
      .order('created_at', { ascending: false }).limit(HISTORY);
    if (error) throw error;
    for (const row of ((data ?? []) as MessageRow[]).reverse()) await this.ingest(row);
  }

  private async ingest(row: MessageRow) {
    let conv = this.snap.conversations.find((c) => c.id === row.conversation_id);
    if (!conv) {
      await this.loadConversations();
      conv = this.snap.conversations.find((c) => c.id === row.conversation_id);
      if (!conv) return;
    }
    const base: ChatMessage = {
      id: row.id, conversationId: row.conversation_id, senderId: row.sender_id,
      createdAt: Date.parse(row.created_at), readAt: row.read_at ? Date.parse(row.read_at) : null, kind: 'undecryptable',
    };
    try {
      const key = await this.keyFor(conv);
      const p = await decryptJson<Payload>(key, { ciphertext: row.ciphertext, iv: row.iv }, aadFor(row.conversation_id, row.sender_id));
      if (p.t === 'text') { base.kind = 'text'; base.text = String(p.text); }
      else if (p.t === 'voice') { base.kind = 'voice'; base.voice = p.voice; }
    } catch { /* stays 'undecryptable' */ }
    this.upsert(base);
  }

  private applyUpdate(row: MessageRow) {
    const list = this.snap.messages[row.conversation_id];
    const cur = list?.find((m) => m.id === row.id);
    if (cur) this.upsert({ ...cur, readAt: row.read_at ? Date.parse(row.read_at) : null });
  }

  private upsert(msg: ChatMessage) {
    const list = [...(this.snap.messages[msg.conversationId] ?? [])];
    const i = list.findIndex((m) => m.id === msg.id);
    if (i >= 0) list[i] = msg; else list.push(msg);
    list.sort((a, b) => a.createdAt - b.createdAt);
    this.set({ messages: { ...this.snap.messages, [msg.conversationId]: list } });
  }

  // ── sending ────────────────────────────────────────────────────────────────
  private async send(conversationId: string, payload: Payload, optimistic: Omit<ChatMessage, 'id' | 'conversationId' | 'senderId' | 'createdAt' | 'readAt'>) {
    const me = this.me!;
    const conv = this.snap.conversations.find((c) => c.id === conversationId);
    if (!conv) throw new Error('Conversation not found');
    const key = await this.keyFor(conv);
    const id = crypto.randomUUID();
    const base: ChatMessage = { ...optimistic, id, conversationId, senderId: me.id, createdAt: Date.now(), readAt: null, status: 'sending' };
    this.upsert(base);
    try {
      const blob = await encryptJson(key, payload, aadFor(conversationId, me.id));
      const { error } = await supabase.from('messages').insert({ id, conversation_id: conversationId, sender_id: me.id, ...blob });
      if (error) throw error;
      this.upsert({ ...base, status: undefined });
    } catch (e) {
      this.upsert({ ...base, status: 'failed' });
      throw e;
    }
  }

  sendText(conversationId: string, text: string) {
    return this.send(conversationId, { t: 'text', text }, { kind: 'text', text });
  }

  async sendVoice(conversationId: string, v: VoiceInput) {
    const { data, fileKey } = await encryptFile(await v.blob.arrayBuffer(), conversationId);
    const path = `${conversationId}/${crypto.randomUUID()}`;
    const { error } = await supabase.storage.from('voice').upload(path, new Blob([data], { type: 'application/octet-stream' }), { contentType: 'application/octet-stream' });
    if (error) throw error;
    const voice: VoiceMeta = { ...fileKey, path, mime: v.mimeType, durationMs: v.durationMs, waveform: v.waveform };
    return this.send(conversationId, { t: 'voice', voice }, { kind: 'voice', voice });
  }

  /** Download and decrypt a voice note on this device. */
  async loadVoice(msg: ChatMessage): Promise<Blob> {
    if (!msg.voice) throw new Error('Not a voice message');
    const { data, error } = await supabase.storage.from('voice').download(msg.voice.path);
    if (error || !data) throw error ?? new Error('Download failed');
    const plain = await decryptFile(await data.arrayBuffer(), msg.voice, msg.conversationId);
    return new Blob([plain], { type: msg.voice.mime });
  }

  // ── read receipts & typing ─────────────────────────────────────────────────
  async markRead(conversationId: string) {
    const me = this.me;
    if (!me) return;
    const unread = (this.snap.messages[conversationId] ?? []).filter((m) => m.senderId !== me.id && !m.readAt);
    if (!unread.length) return;
    const now = Date.now();
    unread.forEach((m) => this.upsert({ ...m, readAt: now }));
    await supabase.from('messages').update({ read_at: new Date(now).toISOString() }).in('id', unread.map((m) => m.id));
  }

  unreadCount(conversationId: string) {
    return (this.snap.messages[conversationId] ?? []).filter((m) => m.senderId !== this.userId && !m.readAt).length;
  }

  private watchTyping(conversationId: string) {
    if (this.typingChannels.has(conversationId)) return;
    const ch = supabase.channel('typing-' + conversationId, { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        if (payload?.u === this.me?.id) return;
        this.set({ typing: { ...this.snap.typing, [conversationId]: true } });
        window.clearTimeout(this.typingTimers.get(conversationId));
        this.typingTimers.set(conversationId, window.setTimeout(() => this.set({ typing: { ...this.snap.typing, [conversationId]: false } }), 4000));
      })
      .subscribe();
    this.typingChannels.set(conversationId, ch);
  }

  sendTyping(conversationId: string) {
    const now = Date.now();
    if (now - this.lastTypingSent < 2000) return;
    this.lastTypingSent = now;
    void this.typingChannels.get(conversationId)?.send({ type: 'broadcast', event: 'typing', payload: { u: this.me?.id } });
  }

  // ── used by the call hook ──────────────────────────────────────────────────
  conversation(id: string) { return this.snap.conversations.find((c) => c.id === id) ?? null; }
  async cryptoKeyFor(conversationId: string) {
    const conv = this.conversation(conversationId);
    if (!conv) throw new Error('Conversation not found');
    return this.keyFor(conv);
  }
}

export const chat = new ChatStore();
