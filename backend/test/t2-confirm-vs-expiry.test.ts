import { Pool } from 'pg';
import { Database } from '../src/db/database';
import { Releases } from '../src/releases/releases';
import { Offers } from '../src/waitlist/offers';
import { Worker } from '../src/worker/worker';
import { DATABASE_URL, TestEvent, call, countBy, newUser, sleep, until } from './helpers';

const pool = new Pool({ connectionString: DATABASE_URL });
const db = new Database(DATABASE_URL);
const releases = new Releases(db);
const worker = new Worker(db, releases, new Offers(db, releases));
let event: TestEvent;
beforeAll(async () => void (event = await TestEvent.create(pool)));
afterAll(async () => {
  await event.remove();
  await db.close();
  await pool.end();
});

const holdStatus = async (id: string): Promise<string> =>
  (await pool.query('SELECT status FROM holds WHERE id = $1', [id])).rows[0].status;

describe('T2 (R4, R5): a confirm and an expiry at the same moment', () => {
  test('50 races, each with exactly one consistent winner', async () => {
    const results: string[] = [];
    for (let run = 0; run < 50; run++) {
      const user = newUser();
      const seatId = `A-${(run % 10) + 1}-${Math.floor(run / 10) + 1}`;
      const hold = (await event.hold(user, [seatId])).body;

      // The hold expires in 150 ms. The confirms are sent from 150 ms before to 46 ms after that moment,
      // a little later in every run, while this worker and the two workers in compose try to expire it.
      await event.expireIn(hold.holdId, 150);
      const confirm = sleep(run * 4).then(() => call(user, 'POST', `/holds/${hold.holdId}/confirm`));
      const expire = (async () => {
        await sleep(140);
        while ((await holdStatus(hold.holdId)) === 'active') await worker.runOnce();
      })();
      const [answer] = await Promise.all([confirm, expire]);

      const { rows: bookings } = await pool.query('SELECT id FROM bookings WHERE hold_id = $1', [hold.holdId]);
      if (answer.status === 200) {
        results.push('confirm won');
        expect(await holdStatus(hold.holdId)).toBe('confirmed');
        expect(bookings).toEqual([{ id: answer.body.bookingId }]);
        expect(await event.seatStatus(user, seatId)).toBe('booked');
      } else {
        results.push('expiry won');
        expect([answer.status, answer.body.error.code]).toEqual([409, 'HOLD_EXPIRED']);
        expect(await holdStatus(hold.holdId)).toBe('expired');
        expect(bookings).toEqual([]);
        expect(await event.seatStatus(user, seatId)).toBe('free');
      }
      expect(await event.violations()).toEqual([]);
    }
    const tally = countBy(results, (r) => r);
    console.log('T2 result of 50 races:', tally);
    // If one side always won, this test would not be testing a race.
    expect(Object.keys(tally).sort()).toEqual(['confirm won', 'expiry won']);
  });

  test('a confirm that waited for a lock uses the time after the wait, not before it', async () => {
    const user = newUser();
    const hold = (await event.hold(user, ['E-1-1'])).body;
    const blocker = await pool.connect();
    try {
      await event.expireIn(hold.holdId, 700);
      await blocker.query('BEGIN');
      await blocker.query('SELECT 1 FROM holds WHERE id = $1 FOR UPDATE', [hold.holdId]);
      const confirm = call(user, 'POST', `/holds/${hold.holdId}/confirm`); // sent before the expiry
      // Make sure the lock really came before the expiry, otherwise this would test nothing.
      const { rows } = await blocker.query(
        'SELECT status, expires_at > clock_timestamp() AS "inTime" FROM holds WHERE id = $1', [hold.holdId]);
      expect(rows[0]).toEqual({ status: 'active', inTime: true });
      await sleep(1000); // the expiry passes while the confirm waits
      await blocker.query('COMMIT');
      const answer = await confirm;
      expect([answer.status, answer.body.error?.code]).toEqual([409, 'HOLD_EXPIRED']);
    } finally {
      blocker.release();
    }
    await until('the seat is free', async () => (await event.seatStatus(user, 'E-1-1')) === 'free');
    expect(await event.violations()).toEqual([]);
  });

  test('the database refuses to change a final status, even for buggy code', async () => {
    const user = newUser();
    const hold = (await event.hold(user, ['E-2-1'])).body;
    await call(user, 'POST', `/holds/${hold.holdId}/confirm`);
    await expect(
      pool.query(`UPDATE holds SET status = 'expired' WHERE id = $1`, [hold.holdId]),
    ).rejects.toThrow('already confirmed');
  });
});
