const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080';

export interface EventInfo {
  id: string;
  name: string;
  startsAt: string;
  timezone: string;
  sections: string[];
}
export interface Seat {
  seatId: string;
  section: string;
  row: number;
  number: number;
  status: 'free' | 'held' | 'booked' | 'mine';
}
export interface Me {
  activeHold: { holdId: string; seatIds: string[]; expiresAt: string; fromWaitlist: boolean } | null;
  bookings: { bookingId: string; seatIds: string[] }[];
  waitlist: { entryId: string; section: string; count: number; status: string; position: number | null }[];
  serverTime: string;
}

/** Every error the API can send, plus NETWORK for "no answer at all". */
export type ErrorCode =
  | 'INVALID_REQUEST'
  | 'EVENT_NOT_FOUND'
  | 'SEAT_UNAVAILABLE'
  | 'ACTIVE_HOLD_EXISTS'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'RATE_LIMITED'
  | 'HOLD_NOT_FOUND'
  | 'HOLD_EXPIRED'
  | 'HOLD_NOT_ACTIVE'
  | 'ALREADY_ON_WAITLIST'
  | 'WAITLIST_ENTRY_NOT_FOUND'
  | 'WAITLIST_ENTRY_NOT_WAITING'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR'
  | 'NETWORK';

export class ApiFailure extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly unavailable: string[] = [],
    readonly retryAfterSeconds = 0,
  ) {
    super(code);
  }
}

async function send<T>(user: string, method: string, path: string, body?: unknown, key?: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(API_URL + path, {
      method,
      headers: {
        // A header cannot carry Arabic letters. The API decodes this again.
        'X-User-Id': encodeURIComponent(user),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(key && { 'Idempotency-Key': key }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ApiFailure('NETWORK');
  }
  if (response.status === 204) return undefined as T;
  const json = await response.json().catch(() => null);
  if (response.ok) return json as T;
  throw new ApiFailure(
    json?.error?.code ?? 'INTERNAL_ERROR',
    json?.error?.unavailable,
    Number(response.headers.get('Retry-After') ?? 0),
  );
}

// crypto.randomUUID exists only on https and localhost.
const newKey = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * If the answer got lost, we do not know whether the hold or booking was made.
 * Sending the same key again is safe: the API repeats its first answer.
 */
async function sendOnce<T>(user: string, path: string, body?: unknown): Promise<T> {
  const key = newKey();
  try {
    return await send<T>(user, 'POST', path, body, key);
  } catch (error) {
    if (!(error instanceof ApiFailure) || error.code !== 'NETWORK') throw error;
    return send<T>(user, 'POST', path, body, key);
  }
}

const id = encodeURIComponent;
export const api = {
  event: (user: string, eventId: string) => send<EventInfo>(user, 'GET', `/events/${id(eventId)}`),
  seats: (user: string, eventId: string) => send<Seat[]>(user, 'GET', `/events/${id(eventId)}/seats`),
  me: (user: string, eventId: string) => send<Me>(user, 'GET', `/me?eventId=${id(eventId)}`),
  hold: (user: string, eventId: string, seatIds: string[]) => sendOnce(user, `/events/${id(eventId)}/holds`, { seatIds }),
  confirm: (user: string, holdId: string) => sendOnce(user, `/holds/${holdId}/confirm`),
  cancel: (user: string, holdId: string) => send(user, 'DELETE', `/holds/${holdId}`),
  joinWaitlist: (user: string, eventId: string, section: string, count: number) =>
    send(user, 'POST', `/events/${id(eventId)}/waitlist`, { section, count }),
  leaveWaitlist: (user: string, entryId: string) => send(user, 'DELETE', `/waitlist/${entryId}`),
};
