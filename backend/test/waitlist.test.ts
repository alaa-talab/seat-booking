import { Pool } from 'pg';
import { pickSeats } from '../src/waitlist/pick-seats';
import { DATABASE_URL, TestEvent, call, newUser, sleep, until } from './helpers';

const pool = new Pool({ connectionString: DATABASE_URL });
const events: TestEvent[] = [];
const newEvent = async (shape: Parameters<typeof TestEvent.create>[1]) => {
  const event = await TestEvent.create(pool, shape);
  events.push(event);
  return event;
};
afterAll(async () => {
  const violations = (await Promise.all(events.map((e) => e.violations()))).flat();
  await Promise.all(events.map((e) => e.remove()));
  await pool.end();
  expect(violations).toEqual([]);
});

const codeOf = (answer: { status: number; body: any }) => [answer.status, answer.body?.error?.code];
const cancel = (user: string, holdId: string) => call(user, 'DELETE', `/holds/${holdId}`);
const offerOf = async (event: TestEvent, user: string) => {
  await until(`${user} has an offer`, async () => (await event.me(user)).activeHold !== null);
  return (await event.me(user)).activeHold;
};
const noSeatIsReleasing = (event: TestEvent) =>
  until('no seat is being released', async () => {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM hold_seats WHERE event_id = $1 AND state = 'releasing'`, [event.id]);
    return rowCount === 0;
  });

describe('pickSeats: next to each other when possible', () => {
  const seats = (text: string) =>
    text.split(' ').map((s) => ({ seatId: `B-${s}`, row: Number(s.split('-')[0]), number: Number(s.split('-')[1]) }));
  test.each([
    ['one seat: the first', '1-4 2-1', 1, ['B-1-4']],
    ['skips a gap', '1-1 1-3 1-4', 2, ['B-1-3', 'B-1-4']],
    ['skips a row that has no neighbours', '1-1 1-3 2-5 2-6', 2, ['B-2-5', 'B-2-6']],
    ['the end of a row is not next to the start of the next row', '1-10 2-11 3-1 3-2', 2, ['B-3-1', 'B-3-2']],
    ['no neighbours at all: any free seats', '1-1 2-3 3-5', 2, ['B-1-1', 'B-2-3']],
    ['not enough seats', '1-1', 2, null],
  ])('%s', (_name, free, count, expected) => {
    expect(pickSeats(seats(free), count)).toEqual(expected);
  });
});

describe('joining and leaving', () => {
  test('positions follow the order of joining, and close up when somebody leaves', async () => {
    const event = await newEvent({ sections: ['A', 'B'], rows: 1 });
    const [first, second] = [newUser(), newUser()];
    const entry = (await event.join(first, 'B', 2)).body;
    expect(entry).toEqual({ entryId: expect.any(String), section: 'B', count: 2, status: 'waiting', position: 1 });
    expect((await event.join(second, 'B', 1)).body.position).toBe(2);
    expect((await event.join(second, 'A', 1)).body.position).toBe(1); // each section has its own queue

    expect(codeOf(await event.join(first, 'B', 3))).toEqual([409, 'ALREADY_ON_WAITLIST']);
    expect(codeOf(await call(second, 'DELETE', `/waitlist/${entry.entryId}`))).toEqual([404, 'WAITLIST_ENTRY_NOT_FOUND']);
    expect((await call(first, 'DELETE', `/waitlist/${entry.entryId}`)).status).toBe(204);
    expect((await call(first, 'DELETE', `/waitlist/${entry.entryId}`)).status).toBe(204); // twice is fine

    expect((await event.me(second)).waitlist.map((w: any) => [w.section, w.position])).toEqual([['B', 1], ['A', 1]]);
    expect((await event.join(first, 'B', 2)).body.position).toBe(2); // back at the end
  });

  test('30 people join at the same moment: positions 1 to 30, each once', async () => {
    const event = await newEvent({ sections: ['A'], rows: 1 });
    const answers = await Promise.all(Array.from({ length: 30 }, () => event.join(newUser(), 'A', 1)));
    expect(answers.map((a) => a.body.position).sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  test.each([
    ['unknown section', { section: 'Z', count: 1 }],
    ['no section', { count: 1 }],
    ['zero', { section: 'A', count: 0 }],
    ['seven', { section: 'A', count: 7 }],
    ['not a whole number', { section: 'A', count: 1.5 }],
    ['text', { section: 'A', count: '2' }],
  ])('400 INVALID_REQUEST: %s', async (_name, body) => {
    const event = await newEvent({ sections: ['A'], rows: 1 });
    expect(codeOf(await call(newUser(), 'POST', `/events/${event.id}/waitlist`, body))).toEqual([400, 'INVALID_REQUEST']);
  });
});

describe('offers (R7)', () => {
  test('the first entry that fits gets the seats; the others keep waiting', async () => {
    const event = await newEvent({ sections: ['A'], rows: 1, seatsPerRow: 4 });
    const [x, y, wants3, wants2, wants1] = ['x', 'y', 'wants3', 'wants2', 'wants1'].map(newUser) as [string, string, string, string, string];
    const holdX = (await event.hold(x, ['A-1-1', 'A-1-2'])).body;
    const holdY = (await event.hold(y, ['A-1-3', 'A-1-4'])).body;
    await event.join(wants3, 'A', 3);
    await event.join(wants2, 'A', 2);
    await event.join(wants1, 'A', 1);

    await cancel(x, holdX.holdId); // 2 free: too few for wants3, right for wants2
    const offer = await offerOf(event, wants2);
    expect(offer).toMatchObject({ seatIds: ['A-1-1', 'A-1-2'], fromWaitlist: true });
    const { rows } = await pool.query('SELECT (expires_at - created_at)::text AS life FROM holds WHERE id = $1', [offer.holdId]);
    expect(rows[0].life).toBe('00:10:00');
    expect((await event.me(wants2)).waitlist).toMatchObject([{ status: 'offered', position: null }]);
    expect((await event.me(wants3)).waitlist).toMatchObject([{ status: 'waiting', position: 1 }]);
    expect((await event.me(wants1)).waitlist).toMatchObject([{ status: 'waiting', position: 2 }]);

    await cancel(y, holdY.holdId); // 2 free: one for wants1, the other goes back on sale
    expect((await offerOf(event, wants1)).seatIds).toEqual(['A-1-3']);
    await noSeatIsReleasing(event);
    expect(await event.seatStatus(x, 'A-1-4')).toBe('free');
    expect((await event.me(wants3)).activeHold).toBeNull();

    // An offer is a normal hold.
    expect((await call(wants2, 'POST', `/holds/${offer.holdId}/confirm`)).status).toBe(200);
  });

  test('an offer that expires goes to the next person', async () => {
    const event = await newEvent({ sections: ['A'], rows: 1, seatsPerRow: 2 });
    const [owner, first, second] = [newUser(), newUser(), newUser()];
    const hold = (await event.hold(owner, ['A-1-1', 'A-1-2'])).body;
    await event.join(first, 'A', 2);
    await event.join(second, 'A', 2);
    await event.expireIn(hold.holdId, 0);
    const offer = await offerOf(event, first);
    await event.expireIn(offer.holdId, 0);
    expect((await offerOf(event, second)).seatIds).toEqual(['A-1-1', 'A-1-2']);
    expect((await event.me(first)).activeHold).toBeNull(); // one offer per entry, not a second one
  });

  test('a hold over two sections serves both waitlists', async () => {
    const event = await newEvent({ sections: ['A', 'B'], rows: 1, seatsPerRow: 1 });
    const [owner, a, b] = [newUser(), newUser(), newUser()];
    const hold = (await event.hold(owner, ['A-1-1', 'B-1-1'])).body;
    await event.join(a, 'A', 1);
    await event.join(b, 'B', 1);
    await cancel(owner, hold.holdId);
    expect((await offerOf(event, a)).seatIds).toEqual(['A-1-1']);
    expect((await offerOf(event, b)).seatIds).toEqual(['B-1-1']);
  });

  test('a waiting user with an active hold is passed over and keeps the place', async () => {
    const event = await newEvent({ sections: ['A', 'B'], rows: 1, seatsPerRow: 1 });
    const [owner, busy, next] = [newUser(), newUser(), newUser()];
    const hold = (await event.hold(owner, ['A-1-1'])).body;
    await event.hold(busy, ['B-1-1']);
    await event.join(busy, 'A', 1);
    await event.join(next, 'A', 1);
    await cancel(owner, hold.holdId);
    await offerOf(event, next);
    expect((await event.me(busy)).waitlist).toMatchObject([{ status: 'waiting', position: 1 }]);
  });

  test('nobody can take a released seat before the waitlist got it', async () => {
    const event = await newEvent({ sections: ['A'], rows: 1, seatsPerRow: 1 });
    for (let round = 0; round < 10; round++) {
      const [owner, waiting] = [newUser(), newUser()];
      const hold = (await event.hold(owner, ['A-1-1'])).body;
      await event.join(waiting, 'A', 1);
      let trying = true;
      const snipers = Array.from({ length: 10 }, async () => {
        while (trying) expect((await event.hold(newUser('sniper'), ['A-1-1'])).status).toBe(409);
      });
      await cancel(owner, hold.holdId);
      const offer = await offerOf(event, waiting);
      trying = false;
      await Promise.all(snipers);
      await cancel(waiting, offer.holdId);
    }
  });

  test('joining while the last seats are being released never loses the seats or the person', async () => {
    const event = await newEvent({ sections: ['A'], rows: 1, seatsPerRow: 1 });
    for (let round = 0; round < 20; round++) {
      const [owner, joiner] = [newUser(), newUser()];
      const hold = (await event.hold(owner, ['A-1-1'])).body;
      const [, joined] = await Promise.all([cancel(owner, hold.holdId), event.join(joiner, 'A', 1)]);
      await noSeatIsReleasing(event);
      const me = await event.me(joiner);
      if (me.activeHold) {
        await cancel(joiner, me.activeHold.holdId); // joined first: got the offer
      } else {
        expect(await event.seatStatus(joiner, 'A-1-1')).toBe('free'); // released first: on sale, visible to all
        await call(joiner, 'DELETE', `/waitlist/${joined.body.entryId}`);
      }
    }
    await sleep(0);
  });
});
