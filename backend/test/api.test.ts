import { Pool } from 'pg';
import { API_URL, DATABASE_URL, TestEvent, call, countBy, newUser } from './helpers';

const pool = new Pool({ connectionString: DATABASE_URL });
let event: TestEvent;
beforeAll(async () => void (event = await TestEvent.create(pool)));
afterAll(async () => {
  const violations = await event.violations();
  await event.remove();
  await pool.end();
  expect(violations).toEqual([]);
});

const codeOf = (answer: { status: number; body: any }) => [answer.status, answer.body?.error?.code];

describe('reading', () => {
  test('GET /events/:id for the seeded event', async () => {
    const { status, body } = await call(newUser(), 'GET', '/events/summer-concert');
    expect(status).toBe(200);
    expect(body).toEqual({
      id: 'summer-concert',
      name: 'Summer Concert',
      startsAt: '2027-06-20T17:00:00.000Z',
      timezone: 'Asia/Amman',
      sections: ['A', 'B', 'C', 'D', 'E'],
    });
    expect(codeOf(await call(newUser(), 'GET', '/events/nope'))).toEqual([404, 'EVENT_NOT_FOUND']);
  });

  test('GET seats: 500 seats in order, and the status depends on who asks', async () => {
    const [owner, other] = [newUser(), newUser()];
    const { body: seats } = await call(owner, 'GET', `/events/${event.id}/seats`);
    expect(seats).toHaveLength(500);
    expect(countBy(seats, (s: any) => s.section)).toEqual({ A: 100, B: 100, C: 100, D: 100, E: 100 });
    expect(seats[0]).toEqual({ seatId: 'A-1-1', section: 'A', row: 1, number: 1, status: 'free' });
    expect(seats[9].seatId).toBe('A-1-10');

    const hold = (await event.hold(owner, ['A-1-1'])).body;
    expect(await event.seatStatus(owner, 'A-1-1')).toBe('mine');
    expect(await event.seatStatus(other, 'A-1-1')).toBe('held');
    await call(owner, 'POST', `/holds/${hold.holdId}/confirm`);
    expect(await event.seatStatus(owner, 'A-1-1')).toBe('booked');
    expect(await event.seatStatus(other, 'A-1-1')).toBe('booked');
  });

  test('GET /health needs no user', async () => {
    const response = await fetch(`${API_URL}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok', database: 'up', redis: 'up' });
  });
});

describe('the user name', () => {
  test('is required, at most 50 characters, and may be Arabic when percent-encoded', async () => {
    const missing = await fetch(`${API_URL}/me`);
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as any).error.code).toBe('INVALID_REQUEST');
    expect((await call('x'.repeat(50), 'GET', '/me')).status).toBe(200);
    expect(codeOf(await call('x'.repeat(51), 'GET', '/me'))).toEqual([400, 'INVALID_REQUEST']);
    expect(codeOf(await call('%00', 'GET', '/me'))).toEqual([400, 'INVALID_REQUEST']);

    const arabic = encodeURIComponent(newUser('سلمى'));
    expect((await event.hold(arabic, ['A-9-9'])).status).toBe(201);
    expect((await event.me(arabic)).activeHold.seatIds).toEqual(['A-9-9']);
  });
});

describe('holds (R2, R3, R4, R6)', () => {
  test('a hold lasts exactly 10 minutes by the database clock', async () => {
    const user = newUser();
    const { status, body } = await event.hold(user, ['B-1-2', 'B-1-1']);
    expect(status).toBe(201);
    expect(body).toEqual({
      holdId: expect.any(String),
      seatIds: ['B-1-1', 'B-1-2'],
      status: 'active',
      expiresAt: expect.any(String),
    });
    const { rows } = await pool.query(
      `SELECT date_trunc('milliseconds', expires_at) AS expires_at, (expires_at - created_at)::text AS life,
              abs(extract(epoch FROM clock_timestamp() - created_at)) < 5 AS fresh
       FROM holds WHERE id = $1`,
      [body.holdId],
    );
    expect(rows[0]).toEqual({ expires_at: new Date(body.expiresAt), life: '00:10:00', fresh: true });
  });

  test.each([
    ['no body', undefined],
    ['no seats', { seatIds: [] }],
    ['not a list', { seatIds: 'A-1-1' }],
    ['not text', { seatIds: [1] }],
    ['duplicates', { seatIds: ['A-2-1', 'A-2-1'] }],
    ['unknown seat', { seatIds: ['Z-1-1'] }],
    ['seven seats', { seatIds: [1, 2, 3, 4, 5, 6, 7].map((n) => `A-2-${n}`) }],
  ])('400 INVALID_REQUEST: %s', async (_name, body) => {
    expect(codeOf(await call(newUser(), 'POST', `/events/${event.id}/holds`, body))).toEqual([400, 'INVALID_REQUEST']);
  });

  test('broken JSON and unknown paths use the same error shape', async () => {
    const broken = await fetch(`${API_URL}/events/${event.id}/holds`, {
      method: 'POST',
      headers: { 'X-User-Id': newUser(), 'Content-Type': 'application/json' },
      body: '{"seatIds":',
    });
    expect([broken.status, ((await broken.json()) as any).error.code]).toEqual([400, 'INVALID_REQUEST']);
    expect(codeOf(await call(newUser(), 'GET', '/nowhere'))).toEqual([404, 'NOT_FOUND']);
  });

  test('all or nothing: lists every unavailable seat and holds none', async () => {
    const [owner, user] = [newUser(), newUser()];
    await event.hold(owner, ['B-2-1', 'B-2-3']);
    const answer = await event.hold(user, ['B-2-3', 'B-2-2', 'B-2-1']);
    expect(codeOf(answer)).toEqual([409, 'SEAT_UNAVAILABLE']);
    expect(answer.body.error.unavailable).toEqual(['B-2-1', 'B-2-3']);
    expect(answer.body.error.message).toBe('Seats B-2-1 and B-2-3 are not free');
    expect(await event.seatStatus(user, 'B-2-2')).toBe('free');
    expect((await event.me(user)).activeHold).toBeNull();
  });

  test('one active hold per user, also when the requests arrive together', async () => {
    const user = newUser();
    const answers = await Promise.all(['B-3-1', 'B-3-2', 'B-3-3'].map((seat) => event.hold(user, [seat])));
    expect(countBy(answers, (a) => a.body.error?.code ?? 'ok')).toEqual({ ok: 1, ACTIVE_HOLD_EXISTS: 2 });
  });

  test('cancel releases the seats at once', async () => {
    const [user, next] = [newUser(), newUser()];
    for (let i = 0; i < 5; i++) {
      const { holdId } = (await event.hold(user, ['B-4-1', 'B-4-2'])).body;
      expect((await call(user, 'DELETE', `/holds/${holdId}`)).status).toBe(204);
      const taken = await event.hold(next, ['B-4-1', 'B-4-2']);
      expect(taken.status).toBe(201); // no waiting, no retry
      await call(next, 'DELETE', `/holds/${taken.body.holdId}`);
      expect(codeOf(await call(user, 'DELETE', `/holds/${holdId}`))).toEqual([409, 'HOLD_NOT_ACTIVE']);
      expect(codeOf(await call(user, 'POST', `/holds/${holdId}/confirm`))).toEqual([409, 'HOLD_NOT_ACTIVE']);
    }
  });

  test('a hold of somebody else, or no hold at all, is 404', async () => {
    const [owner, other] = [newUser(), newUser()];
    const { holdId } = (await event.hold(owner, ['B-5-1'])).body;
    for (const id of [holdId, '00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
      expect(codeOf(await call(other, 'POST', `/holds/${id}/confirm`))).toEqual([404, 'HOLD_NOT_FOUND']);
      expect(codeOf(await call(other, 'DELETE', `/holds/${id}`))).toEqual([404, 'HOLD_NOT_FOUND']);
    }
  });

  test('an expired hold cannot be confirmed or cancelled, and the user can hold again at once', async () => {
    const user = newUser();
    const { holdId } = (await event.hold(user, ['B-6-1'])).body;
    await event.expireIn(holdId, 0);
    expect((await event.me(user)).activeHold).toBeNull();
    expect(codeOf(await call(user, 'POST', `/holds/${holdId}/confirm`))).toEqual([409, 'HOLD_EXPIRED']);
    expect(codeOf(await call(user, 'DELETE', `/holds/${holdId}`))).toEqual([409, 'HOLD_NOT_ACTIVE']);
    expect((await event.hold(user, ['B-6-2'])).status).toBe(201);
  });
});

describe('GET /me', () => {
  test('shows the hold, then the booking', async () => {
    const user = newUser();
    expect(await event.me(user)).toMatchObject({ activeHold: null, bookings: [], waitlist: [] });
    const hold = (await event.hold(user, ['C-1-1', 'C-1-2'])).body;
    expect((await event.me(user)).activeHold).toEqual({
      holdId: hold.holdId,
      seatIds: ['C-1-1', 'C-1-2'],
      expiresAt: hold.expiresAt,
      fromWaitlist: false,
    });
    const booking = (await call(user, 'POST', `/holds/${hold.holdId}/confirm`)).body;
    expect(booking).toEqual({ bookingId: expect.any(String), seatIds: ['C-1-1', 'C-1-2'] });
    const me = await event.me(user);
    expect(me.activeHold).toBeNull();
    expect(me.bookings).toMatchObject([booking]);
  });
});
