/**
 * Load test: 1,000 people, one event, real HTTP through nginx.
 *
 *   npm run load                        1,000 users spread over 30 seconds, on a new 500-seat event
 *   npm run load -- --ramp 0            all at the same moment
 *   npm run load -- --users 2000        more users
 *   npm run load -- --event summer-concert   use the seeded event (its seats stay booked afterwards)
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { Pool } from 'pg';
import { Agent, request } from 'undici';
import { createEvent } from '../src/db/event-factory';

const { values: args } = parseArgs({
  options: {
    users: { type: 'string', default: '1000' },
    ramp: { type: 'string', default: '30' },
    event: { type: 'string' },
  },
});
const USERS = Number(args.users);
const RAMP_SECONDS = Number(args.ramp);
const API_URL = process.env.API_URL ?? 'http://localhost:8080';
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://seats:seats@localhost:5442/seats';

const http = new Agent({ connections: null, headersTimeout: 60_000, connect: { timeout: 30_000 } });
const times: Record<string, number[]> = { 'GET seats': [], 'POST hold': [], 'POST confirm': [] };
const failures: Record<string, number> = {};
const instances: Record<string, number> = {};

async function send(kind: string, user: string, method: 'GET' | 'POST', path: string, body?: unknown) {
  const start = performance.now();
  let result: { status: number; body: any };
  try {
    const response = await request(API_URL + path, {
      method,
      dispatcher: http,
      headers: {
        'x-user-id': user,
        ...(method === 'POST' && { 'idempotency-key': randomUUID(), 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    result = { status: response.statusCode, body: await response.body.json().catch(() => null) };
    const instance = String(response.headers['x-instance'] ?? 'none');
    instances[instance] = (instances[instance] ?? 0) + 1;
  } catch (error) {
    result = { status: 0, body: { error: { code: `NETWORK ${(error as { code?: string }).code ?? error}` } } };
  }
  times[kind]!.push(performance.now() - start);
  if (result.status < 200 || result.status >= 300) {
    const code = `${result.status} ${result.body?.error?.code ?? 'NO_CODE'}`;
    failures[code] = (failures[code] ?? 0) + 1;
  }
  return result;
}

type Outcome = 'booked' | 'hold refused' | 'confirm failed' | 'saw no free seat' | 'could not read the seat map';

async function simulateUser(eventId: string, n: number): Promise<{ outcome: Outcome; seats: number }> {
  await new Promise((resolve) => setTimeout(resolve, Math.random() * RAMP_SECONDS * 1000));
  const user = `load-${n}-${randomUUID().slice(0, 8)}`;

  const map = await send('GET seats', user, 'GET', `/events/${eventId}/seats`);
  if (map.status !== 200) return { outcome: 'could not read the seat map', seats: 0 };
  const free: string[] = map.body.filter((s: any) => s.status === 'free').map((s: any) => s.seatId);
  if (free.length === 0) return { outcome: 'saw no free seat', seats: 0 };

  const wanted = Math.min(1 + Math.floor(Math.random() * 4), free.length);
  const seatIds = new Set<string>();
  while (seatIds.size < wanted) seatIds.add(free[Math.floor(Math.random() * free.length)]!);

  const hold = await send('POST hold', user, 'POST', `/events/${eventId}/holds`, { seatIds: [...seatIds] });
  if (hold.status !== 201) return { outcome: 'hold refused', seats: 0 };
  const confirm = await send('POST confirm', user, 'POST', `/holds/${hold.body.holdId}/confirm`);
  return confirm.status === 200
    ? { outcome: 'booked', seats: confirm.body.seatIds.length }
    : { outcome: 'confirm failed', seats: 0 };
}

const percentile = (values: number[], p: number) =>
  [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * p) - 1)] ?? 0;

async function main() {
  const pool = new Pool({ connectionString: DATABASE_URL });
  let eventId = args.event;
  if (!eventId) {
    await pool.query(`DELETE FROM events WHERE id LIKE 'load-%'`); // from earlier runs
    eventId = `load-${Date.now()}`;
    await createEvent(pool, { id: eventId, name: 'Load test', localStart: '2027-06-20 20:00', timezone: 'Asia/Amman' });
  }
  const bookedSeats = async () =>
    (await pool.query('SELECT count(*)::int AS n FROM bookings JOIN hold_seats USING (hold_id) WHERE event_id = $1', [eventId]))
      .rows[0].n as number;
  const bookedBefore = await bookedSeats();

  console.log(`${USERS} users, starting within ${RAMP_SECONDS} s, event ${eventId}, ${API_URL}\n`);
  const start = performance.now();
  const results = await Promise.all(Array.from({ length: USERS }, (_, n) => simulateUser(eventId, n)));
  const seconds = (performance.now() - start) / 1000;

  // Everything below "database" is counted in the tables, not from the responses.
  const bookedNow = await bookedSeats();
  const { rows: doubles } = await pool.query(
    `SELECT seat_id, count(*)::int AS bookings FROM bookings JOIN hold_seats USING (hold_id)
     WHERE event_id = $1 GROUP BY seat_id HAVING count(*) > 1`, [eventId]);
  const { rows: total } = await pool.query('SELECT count(*)::int AS n FROM seats WHERE event_id = $1', [eventId]);

  const all = Object.values(times).flat();
  const outcomes: Record<string, number> = {};
  for (const { outcome } of results) outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  const confirmedSeats = results.reduce((sum, r) => sum + r.seats, 0);
  const lines = (counts: Record<string, number>) =>
    Object.entries(counts).sort(([, a], [, b]) => b - a).map(([name, n]) => `  ${name.padEnd(32)} ${n}`).join('\n') || '  none';

  console.log(`Seats booked (database):          ${bookedNow - bookedBefore} (${bookedNow} of ${total[0].n} seats are booked now)`);
  console.log(`Double bookings found (database): ${doubles.length}`);
  console.log(`\nFailed requests by error code:\n${lines(failures)}`);
  console.log(`\n95th percentile response time:    ${percentile(all, 0.95).toFixed(0)} ms (all ${all.length} requests)`);
  for (const [kind, values] of Object.entries(times)) {
    const [p50, p95, max] = [0.5, 0.95, 1].map((p) => percentile(values, p).toFixed(0));
    console.log(`  ${kind.padEnd(14)} ${String(values.length).padStart(5)} requests   p50 ${p50} ms   p95 ${p95} ms   max ${max} ms`);
  }
  console.log(`Total run time:                   ${seconds.toFixed(1)} s`);
  console.log(`\nWhat happened to the users:\n${lines(outcomes)}`);
  console.log(`\nRequests per API instance:\n${lines(instances)}`);

  const consistent = confirmedSeats === bookedNow - bookedBefore;
  if (!consistent) console.log(`\nWRONG: users were told ${confirmedSeats} seats are booked, the database says ${bookedNow - bookedBefore}`);
  if (!args.event) console.log(`\nSee the result at http://localhost:3000/?event=${eventId}`);
  await pool.end();
  await http.close();
  process.exitCode = doubles.length === 0 && consistent ? 0 : 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
