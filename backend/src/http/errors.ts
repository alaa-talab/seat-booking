/** An answer the client should see, in the error shape of the API. Everything else becomes a 500. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Extra fields inside `error`, for example the unavailable seats. */
    readonly details: Record<string, unknown> = {},
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }

  get body() {
    return { error: { code: this.code, message: this.message, ...this.details } };
  }
}

const list = (items: string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

export const errors = {
  invalidRequest: (message: string) => new ApiError(400, 'INVALID_REQUEST', message),
  eventNotFound: () => new ApiError(404, 'EVENT_NOT_FOUND', 'This event does not exist'),
  holdNotFound: () => new ApiError(404, 'HOLD_NOT_FOUND', 'You have no hold with this id'),
  seatUnavailable: (unavailable: string[]) =>
    new ApiError(
      409,
      'SEAT_UNAVAILABLE',
      unavailable.length === 1 ? `Seat ${unavailable[0]} is not free` : `Seats ${list(unavailable)} are not free`,
      { unavailable },
    ),
  activeHoldExists: () => new ApiError(409, 'ACTIVE_HOLD_EXISTS', 'You already have an active hold for this event'),
  holdExpired: () => new ApiError(409, 'HOLD_EXPIRED', 'This hold has expired'),
  holdNotActive: (status: string) => new ApiError(409, 'HOLD_NOT_ACTIVE', `This hold is already ${status}`),
  alreadyOnWaitlist: (section: string) =>
    new ApiError(409, 'ALREADY_ON_WAITLIST', `You are already on the waitlist of section ${section}`),
  entryNotFound: () => new ApiError(404, 'WAITLIST_ENTRY_NOT_FOUND', 'You have no waitlist entry with this id'),
  entryNotWaiting: () =>
    new ApiError(409, 'WAITLIST_ENTRY_NOT_WAITING', 'This entry already got an offer. Cancel the hold instead'),
  idempotencyKeyReused: () =>
    new ApiError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request'),
  rateLimited: (seconds: number) =>
    new ApiError(
      429,
      'RATE_LIMITED',
      `Too many hold requests. Try again in ${seconds} seconds`,
      { retryAfterSeconds: seconds },
      { 'Retry-After': String(seconds) },
    ),
  unavailable: () =>
    new ApiError(503, 'SERVICE_UNAVAILABLE', 'The service is busy. Try again in a moment', {}, { 'Retry-After': '1' }),
};
