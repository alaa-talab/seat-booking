'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiFailure, type EventInfo, type Me, type Seat, api } from './api';

const POLL_MS = 1000; // the brief allows 2 seconds

export interface LiveState {
  event: EventInfo | null;
  seats: Seat[];
  me: Me | null;
  online: boolean;
  eventMissing: boolean;
}

/** Keeps the seat map and the user's own data fresh by asking every second. */
export function useBooking(user: string, eventId: string) {
  const [state, setState] = useState<LiveState>({ event: null, seats: [], me: null, online: true, eventMissing: false });
  /** Database time minus this computer's time, so the countdown is right even when the local clock is wrong. */
  const clockOffset = useRef(0);
  /** Goes up when the user does something. An answer asked for before that is old and must not be shown. */
  const version = useRef(0);

  const refresh = useCallback(async () => {
    const asked = version.current;
    try {
      const [seats, me] = await Promise.all([api.seats(user, eventId), api.me(user, eventId)]);
      if (asked !== version.current) return;
      clockOffset.current = Date.parse(me.serverTime) - Date.now();
      setState((old) => ({ ...old, seats, me, online: true }));
    } catch (error) {
      if (error instanceof ApiFailure && error.code === 'EVENT_NOT_FOUND') {
        setState((old) => ({ ...old, eventMissing: true }));
      } else {
        setState((old) => ({ ...old, online: false }));
      }
    }
  }, [user, eventId]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let event: EventInfo | null = null;
    const tick = async () => {
      if (!event) {
        event = await api.event(user, eventId).catch(() => null);
        if (event && !stopped) setState((old) => ({ ...old, event }));
      }
      await refresh();
      // The next request starts after the answer, so a slow server does not get a pile of requests.
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      version.current++;
      clearTimeout(timer);
    };
  }, [user, eventId, refresh]);

  /** Runs a user action, then shows its effect without waiting for the next poll. */
  const act = useCallback(
    async (action: () => Promise<unknown>) => {
      version.current++;
      try {
        await action();
      } finally {
        version.current++;
        await refresh();
      }
    },
    [refresh],
  );

  const now = useCallback(() => Date.now() + clockOffset.current, []);
  return { ...state, act, now };
}
