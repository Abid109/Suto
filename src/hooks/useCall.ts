import { useCallback, useEffect, useRef, useState } from 'react';
import { chat } from '../lib/chatStore';
import { config } from '../lib/config';
import { decryptJson, encryptJson } from '../lib/crypto';
import { supabase } from '../lib/supabase';

export type CallState = 'calling' | 'ringing' | 'connecting' | 'connected';
export type CallDirection = 'incoming' | 'outgoing';

export interface CallView {
  callId: string;
  conversationId: string;
  peerName: string;
  type: 'voice' | 'video';
  direction: CallDirection;
  state: CallState;
  muted: boolean;
  videoMuted: boolean;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  startedAt: number | null;
}

interface SignalRow { id: string; conversation_id: string; from_user: string; to_user: string; kind: 'offer' | 'answer' | 'ice' | 'hangup' | 'reject'; ciphertext: string; iv: string }
interface SignalBody { callId: string; sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit; callType?: 'voice' | 'video'; reason?: string }

const RING_TIMEOUT_MS = 45_000;

function iceServers(): RTCIceServer[] {
  const list: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  if (config.turnUrl) {
    list.push({ urls: config.turnUrl.split(',').map((s) => s.trim()).filter(Boolean), username: config.turnUsername, credential: config.turnCredential });
  }
  return list;
}

/**
 * 1:1 audio/video calls. Media is peer-to-peer (DTLS-SRTP). The offer/answer/ICE messages are
 * relayed through the `call_signals` table, encrypted and authenticated with the conversation
 * key, so Supabase cannot read them or swap the DTLS fingerprints to eavesdrop.
 */
export function useCall(userId: string | null) {
  const [view, setView] = useState<CallView | null>(null);

  const pc = useRef<RTCPeerConnection | null>(null);
  const local = useRef<MediaStream | null>(null);
  const remote = useRef<MediaStream | null>(null);
  const meta = useRef<{ callId: string; conversationId: string; peerId: string; peerName: string; type: 'voice' | 'video'; direction: CallDirection } | null>(null);
  const pendingOffer = useRef<RTCSessionDescriptionInit | null>(null);
  const pendingIce = useRef<RTCIceCandidateInit[]>([]);
  const remoteSet = useRef(false);
  const ringTimer = useRef<number | null>(null);
  const startedAt = useRef<number | null>(null);
  const state = useRef<CallState>('calling');
  const facing = useRef<'user' | 'environment'>('user');

  const publish = useCallback(() => {
    const m = meta.current;
    if (!m) { setView(null); return; }
    setView({
      ...m,
      state: state.current,
      muted: local.current?.getAudioTracks().some((t) => !t.enabled) ?? false,
      videoMuted: local.current ? local.current.getVideoTracks().every((t) => !t.enabled) : true,
      localStream: local.current,
      remoteStream: remote.current,
      startedAt: startedAt.current,
    });
  }, []);

  const cleanup = useCallback(() => {
    if (ringTimer.current) window.clearTimeout(ringTimer.current);
    ringTimer.current = null;
    local.current?.getTracks().forEach((t) => t.stop());
    pc.current?.close();
    pc.current = null; local.current = null; remote.current = null;
    pendingOffer.current = null; pendingIce.current = []; remoteSet.current = false;
    startedAt.current = null; meta.current = null;
    setView(null);
  }, []);

  const sendSignal = useCallback(async (kind: SignalRow['kind'], body: SignalBody, conversationId: string, toUser: string) => {
    if (!userId) return;
    const key = await chat.cryptoKeyFor(conversationId);
    const blob = await encryptJson(key, body, `call:${conversationId}:${userId}:${kind}`);
    const { error } = await supabase.from('call_signals').insert({ conversation_id: conversationId, from_user: userId, to_user: toUser, kind, ...blob });
    if (error) console.warn('signal failed', error.message);
  }, [userId]);

  const endCall = useCallback((notify: boolean, kind: 'hangup' | 'reject' = 'hangup') => {
    const m = meta.current;
    if (m && notify) void sendSignal(kind, { callId: m.callId }, m.conversationId, m.peerId);
    cleanup();
  }, [cleanup, sendSignal]);

  const buildPeer = useCallback((stream: MediaStream) => {
    const m = meta.current!;
    const conn = new RTCPeerConnection({ iceServers: iceServers() });
    pc.current = conn;
    remote.current = new MediaStream();
    stream.getTracks().forEach((t) => conn.addTrack(t, stream));
    conn.ontrack = (e) => { e.streams[0]?.getTracks().forEach((t) => remote.current?.addTrack(t)); publish(); };
    conn.onicecandidate = (e) => { if (e.candidate) void sendSignal('ice', { callId: m.callId, candidate: e.candidate.toJSON() }, m.conversationId, m.peerId); };
    conn.onconnectionstatechange = () => {
      if (conn.connectionState === 'connected') {
        state.current = 'connected'; startedAt.current ??= Date.now(); publish();
        if (ringTimer.current) { window.clearTimeout(ringTimer.current); ringTimer.current = null; }
      } else if (conn.connectionState === 'failed' || conn.connectionState === 'closed') {
        endCall(true);
      }
    };
    return conn;
  }, [publish, sendSignal, endCall]);

  const getMedia = (type: 'voice' | 'video') =>
    navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: type === 'video' ? { facingMode: facing.current, width: { ideal: 1280 }, height: { ideal: 720 } } : false,
    });

  const flushIce = async () => {
    const conn = pc.current;
    if (!conn || !remoteSet.current) return;
    for (const c of pendingIce.current.splice(0)) await conn.addIceCandidate(c).catch(() => undefined);
  };

  const startCall = useCallback(async (conversationId: string, type: 'voice' | 'video') => {
    if (meta.current) return;
    const conv = chat.conversation(conversationId);
    if (!conv) throw new Error('Conversation not found');
    if (!conv.peer.publicKey) throw new Error(`@${conv.peer.username} has not set up encryption yet`);
    const callId = crypto.randomUUID();
    meta.current = { callId, conversationId, peerId: conv.peer.id, peerName: conv.peer.username, type, direction: 'outgoing' };
    state.current = 'calling';
    publish();
    try {
      local.current = await getMedia(type);
      const conn = buildPeer(local.current);
      const offer = await conn.createOffer();
      await conn.setLocalDescription(offer);
      await sendSignal('offer', { callId, sdp: { type: offer.type, sdp: offer.sdp }, callType: type }, conversationId, conv.peer.id);
      publish();
      ringTimer.current = window.setTimeout(() => endCall(true), RING_TIMEOUT_MS);
    } catch (e) {
      cleanup();
      const err = e as Error;
      throw new Error(err.name === 'NotAllowedError' ? 'Microphone/camera permission denied' : err.message || 'Could not start the call');
    }
  }, [buildPeer, cleanup, endCall, publish, sendSignal]);

  const answer = useCallback(async () => {
    const m = meta.current;
    const offer = pendingOffer.current;
    if (!m || !offer) return;
    state.current = 'connecting'; publish();
    try {
      local.current = await getMedia(m.type);
      const conn = buildPeer(local.current);
      await conn.setRemoteDescription(offer);
      remoteSet.current = true;
      await flushIce();
      const ans = await conn.createAnswer();
      await conn.setLocalDescription(ans);
      await sendSignal('answer', { callId: m.callId, sdp: { type: ans.type, sdp: ans.sdp } }, m.conversationId, m.peerId);
      publish();
    } catch (e) {
      console.warn('answer failed', e);
      endCall(true, 'reject');
    }
  }, [buildPeer, endCall, publish, sendSignal]);

  const hangup = useCallback(() => {
    const m = meta.current;
    const ringingIn = m?.direction === 'incoming' && state.current === 'ringing';
    endCall(true, ringingIn ? 'reject' : 'hangup');
  }, [endCall]);

  // ── incoming signals ───────────────────────────────────────────────────────
  useEffect(() => {
    if (!userId) return;
    const handle = async (row: SignalRow) => {
      void supabase.from('call_signals').delete().eq('id', row.id); // tidy up as we consume
      let body: SignalBody;
      try {
        const key = await chat.cryptoKeyFor(row.conversation_id);
        body = await decryptJson<SignalBody>(key, { ciphertext: row.ciphertext, iv: row.iv }, `call:${row.conversation_id}:${row.from_user}:${row.kind}`);
      } catch { return; } // forged, tampered or from an unknown key: ignore

      const m = meta.current;
      if (row.kind === 'offer') {
        const conv = chat.conversation(row.conversation_id);
        if (!conv || !body.sdp) return;
        if (m) { void sendSignal('reject', { callId: body.callId, reason: 'busy' }, row.conversation_id, row.from_user); return; }
        meta.current = { callId: body.callId, conversationId: row.conversation_id, peerId: row.from_user, peerName: conv.peer.username, type: body.callType ?? 'voice', direction: 'incoming' };
        pendingOffer.current = body.sdp;
        state.current = 'ringing';
        publish();
        ringTimer.current = window.setTimeout(() => endCall(false), RING_TIMEOUT_MS);
        return;
      }
      if (!m || m.callId !== body.callId) return;

      if (row.kind === 'answer' && body.sdp && pc.current && !remoteSet.current) {
        state.current = 'connecting'; publish();
        await pc.current.setRemoteDescription(body.sdp);
        remoteSet.current = true;
        await flushIce();
      } else if (row.kind === 'ice' && body.candidate) {
        pendingIce.current.push(body.candidate);
        await flushIce();
      } else if (row.kind === 'hangup' || row.kind === 'reject') {
        endCall(false);
      }
    };

    const channel = supabase.channel('calls-' + userId)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'call_signals', filter: `to_user=eq.${userId}` }, (p) => { void handle(p.new as SignalRow); })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [userId, publish, endCall, sendSignal]);

  useEffect(() => () => { if (meta.current) cleanup(); }, [cleanup]);

  // ── in-call controls ───────────────────────────────────────────────────────
  const toggleMute = useCallback(() => {
    local.current?.getAudioTracks().forEach((t) => { t.enabled = !t.enabled; });
    publish();
  }, [publish]);

  const toggleVideo = useCallback(() => {
    local.current?.getVideoTracks().forEach((t) => { t.enabled = !t.enabled; });
    publish();
  }, [publish]);

  const flipCamera = useCallback(async () => {
    if (meta.current?.type !== 'video' || !local.current || !pc.current) return;
    facing.current = facing.current === 'user' ? 'environment' : 'user';
    const next = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing.current }, width: { ideal: 1280 }, height: { ideal: 720 } } });
    const track = next.getVideoTracks()[0];
    const sender = pc.current.getSenders().find((s) => s.track?.kind === 'video');
    await sender?.replaceTrack(track);
    local.current.getVideoTracks().forEach((t) => { t.stop(); local.current!.removeTrack(t); });
    local.current.addTrack(track);
    publish();
  }, [publish]);

  return { call: view, startCall, answer, hangup, toggleMute, toggleVideo, flipCamera };
}
