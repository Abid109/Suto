import { useCallback, useEffect, useRef, useState } from 'react';
import * as sdk from 'matrix-js-sdk';
import type { MatrixCall } from 'matrix-js-sdk/lib/webrtc/call';
import { CallErrorCode, CallEvent, CallState, CallType } from 'matrix-js-sdk/lib/webrtc/call';
import { CallEventHandlerEvent } from 'matrix-js-sdk/lib/webrtc/callEventHandler';
import { getClient } from '../lib/matrixClient';

export type CallDirection = 'incoming' | 'outgoing';

export interface CallView {
  call: MatrixCall;
  roomId: string;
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

/**
 * 1:1 WebRTC calls over Matrix signalling (m.call.invite / candidates / answer / hangup).
 * The hook owns a single active call. To scale to group calls, swap `call` for a
 * MatrixRTCSession (LiveKit via lk-jwt-service) behind this same CallView shape.
 */
export function useMatrixCall(ready: boolean) {
  const [view, setView] = useState<CallView | null>(null);
  const active = useRef<MatrixCall | null>(null);
  const facing = useRef<'user' | 'environment'>('user');
  const startedAt = useRef<number | null>(null);

  const snapshot = useCallback((call: MatrixCall, direction: CallDirection): CallView => {
    const c = getClient();
    const member = call.getOpponentMember();
    const room = c?.getRoom(call.roomId);
    return {
      call,
      roomId: call.roomId,
      peerName: member?.name || room?.name || 'Unknown',
      type: call.type === CallType.Video ? 'video' : 'voice',
      direction,
      state: call.state,
      muted: call.isMicrophoneMuted(),
      videoMuted: call.isLocalVideoMuted(),
      localStream: call.localUsermediaStream ?? null,
      remoteStream: call.remoteUsermediaStream ?? null,
      startedAt: startedAt.current,
    };
  }, []);

  const attach = useCallback((call: MatrixCall, direction: CallDirection) => {
    active.current = call;
    startedAt.current = null;
    const refresh = () => {
      if (call.state === CallState.Connected && !startedAt.current) startedAt.current = Date.now();
      setView(snapshot(call, direction));
    };
    call.on(CallEvent.State, refresh);
    call.on(CallEvent.FeedsChanged, refresh);
    call.on(CallEvent.Hangup, () => { active.current = null; startedAt.current = null; setView(null); });
    call.on(CallEvent.Error, (e) => console.warn('call error', e));
    refresh();
  }, [snapshot]);

  // Incoming calls
  useEffect(() => {
    const c = getClient();
    if (!ready || !c) return;
    const onIncoming = (call: MatrixCall) => {
      if (active.current) { call.reject(); return; } // already busy
      attach(call, 'incoming');
    };
    c.on(CallEventHandlerEvent.Incoming, onIncoming);
    return () => { c.off(CallEventHandlerEvent.Incoming, onIncoming); };
  }, [ready, attach]);

  const startCall = useCallback(async (roomId: string, type: 'voice' | 'video') => {
    const c = getClient();
    if (!c || active.current) return;
    if (!c.supportsVoip()) throw new Error('Calling is not supported on this device');
    const call = sdk.createNewMatrixCall(c, roomId);
    if (!call) throw new Error('Could not start the call');
    attach(call, 'outgoing');
    if (type === 'video') await call.placeVideoCall(); else await call.placeVoiceCall();
  }, [attach]);

  const answer = useCallback(async () => {
    const call = active.current;
    if (!call) return;
    await call.answer(true, call.type === CallType.Video);
  }, []);

  const hangup = useCallback(() => {
    const call = active.current;
    if (!call) return;
    if (call.state === CallState.Ringing) call.reject(); else call.hangup(CallErrorCode.UserHangup, false);
    active.current = null;
    startedAt.current = null;
    setView(null);
  }, []);

  const toggleMute = useCallback(async () => {
    const call = active.current;
    if (!call) return;
    await call.setMicrophoneMuted(!call.isMicrophoneMuted());
    setView(snapshot(call, view?.direction ?? 'outgoing'));
  }, [snapshot, view?.direction]);

  const toggleVideo = useCallback(async () => {
    const call = active.current;
    if (!call) return;
    await call.setLocalVideoMuted(!call.isLocalVideoMuted());
    setView(snapshot(call, view?.direction ?? 'outgoing'));
  }, [snapshot, view?.direction]);

  const flipCamera = useCallback(async () => {
    const call = active.current;
    if (!call || call.type !== CallType.Video) return;
    facing.current = facing.current === 'user' ? 'environment' : 'user';
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: { facingMode: { ideal: facing.current }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    await call.updateLocalUsermediaStream(stream);
    setView(snapshot(call, view?.direction ?? 'outgoing'));
  }, [snapshot, view?.direction]);

  return { call: view, startCall, answer, hangup, toggleMute, toggleVideo, flipCamera };
}
