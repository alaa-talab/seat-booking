import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { createEvent } from '../src/db/event-factory';

export const API_URL = process.env.API_URL ?? 'http://localhost:8080';
export const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://seats:seats@localhost:5442/seats';
export const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6389';

export interface ApiResponse {
  status: number;
  text: string;
  body: any;
  /** Which API instance answered. */
  instance: string | null;
  retryAfter: string | null;
}

/** One real HTTP request through nginx. */
export async function call(
  user: string,
  method: string,
  path: string,
  body?: unknown,
  idempotencyKey?: string,
): Promise<ApiResponse> {
  const response = await fetch(API_URL + path, {
    method,
    headers: {
      'X-User-Id': user,
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    text,
    body: text ? JSON.parse(text) : null,
    instance: response.headers.get('x-instance'),
    retryAfter: response.headers.get('retry-after'),
  };
}

/** A user name nobody used before, so rate limits and idempotency keys never mix between tests. */
export const newUser = (name = 'user') => `${name}-${randomUUID().slice(0, 12)}`;

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(what: string, check: () => Promise<boolean>, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting until ${what}`);
    await sleep(25);
  }
}

/** A separate event for each test, so tests never touch the Summer Concert. */
export class TestEvent {
  readonly id = `test-${randomUUID()}`;
  constructor(readonly pool: Pool) {}

  static async create(pool: Pool, shape: { sections?: string[]; rows?: number; seatsPerRow?: number } = {}) {
    const event = new TestEvent(pool);
    await createEvent(pool, {
      id: event.id,
      name: 'Test event',
      localStart: '2027-06-20 20:00',
      timezone: 'Asia/Amman',
      ...shape,
    });
    return event;
  }

  remove = () => this.pool.query('DELETE FROM events WHERE id = $1', [this.id]);

  hold = (user: string, seatIds: unknown, key?: string) =>
    call(user, 'POST', `/events/${this.id}/holds`, { seatIds }, key);

  join = (user: string, section: string, count: number) =>
    call(user, 'POST', `/events/${this.id}/waitlist`, { section, count });

  me = async (user: string) => (await call(user, 'GET', `/me?eventId=${this.id}`)).body;

  async seatStatus(user: string, seatId: string): Promise<string> {
    const { body } = await call(user, 'GET', `/events/${this.id}/seats`);
    return body.find((seat: any) => seat.seatId === seatId).status;
  }

  /** Moves the expiry of a hold to `ms` from now, by the database clock. */
  expireIn = (holdId: string, ms: number) =>
    this.pool.query(
      `UPDATE holds SET expires_at = clock_timestamp() + $2 * interval '1 ms',
                        created_at = clock_timestamp() + $2 * interval '1 ms' - interval '10 minutes'
       WHERE id = $1`,
      [holdId, ms],
    );

  /**
   * Every broken rule that can be seen in the tables. Must always be an empty list.
   * Written without using the unique indexes, so it would also notice if an index were missing.
   */
  async violations(): Promise<string[]> {
    const { rows } = await this.pool.query(
      `SELECT 'R1 seat has two live owners: ' || seat_id AS problem
         FROM hold_seats WHERE event_id = $1 AND state <> 'released' GROUP BY seat_id HAVING count(*) > 1
       UNION ALL
       SELECT 'R1 seat is in two bookings: ' || hs.seat_id
         FROM bookings b JOIN hold_seats hs USING (hold_id)
         WHERE hs.event_id = $1 GROUP BY hs.seat_id HAVING count(*) > 1
       UNION ALL
       SELECT 'R2 user has two active holds: ' || user_id
         FROM holds WHERE event_id = $1 AND status = 'active' GROUP BY user_id HAVING count(*) > 1
       UNION ALL
       SELECT 'R5 live hold lost a seat: ' || h.id
         FROM holds h JOIN hold_seats hs ON hs.hold_id = h.id
         WHERE h.event_id = $1 AND h.status IN ('active', 'confirmed') AND hs.state <> 'taken'
       UNION ALL
       SELECT 'R5 ended hold still owns a seat: ' || h.id
         FROM holds h JOIN hold_seats hs ON hs.hold_id = h.id
         WHERE h.event_id = $1 AND h.status IN ('expired', 'cancelled') AND hs.state = 'taken'
       UNION ALL
       SELECT 'R5 booking and status disagree: ' || h.id
         FROM holds h LEFT JOIN bookings b ON b.hold_id = h.id
         WHERE h.event_id = $1 AND (h.status = 'confirmed') <> (b.id IS NOT NULL)
       UNION ALL
       SELECT 'R7 entry status and offer disagree: ' || w.id
         FROM waitlist_entries w LEFT JOIN holds h ON h.waitlist_entry_id = w.id
         WHERE w.event_id = $1 GROUP BY w.id, w.status
         HAVING count(h.id) <> CASE WHEN w.status = 'offered' THEN 1 ELSE 0 END`,
      [this.id],
    );
    return rows.map((row) => row.problem);
  }
}

export const countBy = <T>(items: T[], key: (item: T) => string | number) =>
  items.reduce<Record<string, number>>((counts, item) => {
    counts[key(item)] = (counts[key(item)] ?? 0) + 1;
    return counts;
  }, {});
