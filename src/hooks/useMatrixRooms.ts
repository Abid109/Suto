import { useEffect, useReducer } from 'react';
import * as sdk from 'matrix-js-sdk';
import type { Room } from 'matrix-js-sdk';
import { getClient } from '../lib/matrixClient';

/** Re-renders whenever rooms, timelines, receipts or typing change. */
export function useMatrixTick(ready: boolean) {
  const [tick, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const c = getClient();
    if (!ready || !c) return;
    const f = () => bump();
    const events = [
      sdk.ClientEvent.Sync, sdk.ClientEvent.Room, sdk.ClientEvent.AccountData,
      sdk.RoomEvent.Timeline, sdk.RoomEvent.Receipt, sdk.RoomEvent.MyMembership,
      sdk.RoomEvent.Name, sdk.RoomMemberEvent.Typing, sdk.MatrixEventEvent.Decrypted,
    ] as const;
    events.forEach((e) => c.on(e as never, f as never));
    return () => { events.forEach((e) => c.off(e as never, f as never)); };
  }, [ready]);
  return tick;
}

export function useRooms(ready: boolean): Room[] {
  useMatrixTick(ready);
  const c = getClient();
  if (!ready || !c) return [];
  return c.getVisibleRooms()
    .filter((r) => r.getMyMembership() === 'join')
    .sort((a, b) => (b.getLastActiveTimestamp() || 0) - (a.getLastActiveTimestamp() || 0));
}
