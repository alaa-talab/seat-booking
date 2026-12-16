import { type ChildProcess, execSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { Pool } from 'pg';
import { DATABASE_URL, TestEvent, newUser, sleep, until } from './helpers';

/**
 * This test must decide which worker does the work, so the workers from compose must not see it.
 * It uses its own database on the same PostgreSQL server, and starts real worker processes
 * (the same dist/worker.js as in compose).
 */
const BACKEND = join(__dirname, '..');
const testDatabaseUrl = DATABASE_URL.replace(/\/[^/]*$/, '/seats_crash_test');
let pool: Pool;

beforeAll(async () => {
  const admin = new Pool({ connectionString: DATABASE_URL });
  await admin.query('DROP DATABASE IF EXISTS seats_crash_test WITH (FORCE)');
  await admin.query('CREATE DATABASE seats_crash_test');
  await admin.end();
  execSync('npm run migrate', { cwd: BACKEND, env: { ...process.env, DATABASE_URL: testDatabaseUrl }, stdio: 'pipe' });
  pool = new Pool({ connectionString: testDatabaseUrl });
});

const running = new Set<ChildProcess>();
afterEach(async () => {
  await Promise.all([...running].map(kill));
});
afterAll(() => pool.end());

function startWorker(crashPoint?: string) {
  const worker = spawn(process.execPath, ['dist/worker.js'], {
    cwd: BACKEND,
    env: { ...process.env, DATABASE_URL: testDatabaseUrl, DB_POOL_SIZE: '2', CRASH_POINT: crashPoint ?? '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  running.add(worker);
  worker.once('exit', () => running.delete(worker));
  let output = '';
  worker.stdout!.on('data', (data) => (output += data));
  return { process: worker, exited: once(worker, 'close'), output: () => output };
}

/** The process dies at once, without any chance to clean up. */
async function kill(worker: ChildProcess) {
  if (worker.exitCode !== null || worker.signalCode !== null) return;
  const exit = once(worker, 'exit');
  worker.kill('SIGKILL');
  await exit;
}

/** A hold past its time, as if its 10 minutes were over. */
async function overdueHold(event: TestEvent, seatIds: string[]) {
  const { rows } = await pool.query(
    `INSERT INTO holds (event_id, user_id, created_at, expires_at)
     VALUES ($1, $2, now() - interval '11 minutes', now() - interval '1 minute') RETURNING id`,
    [event.id, newUser('owner')],
  );
  await pool.query(`INSERT INTO hold_seats (hold_id, event_id, seat_id) SELECT $1, $2, unnest($3::text[])`, [
    rows[0].id, event.id, seatIds,
  ]);
}

const joinWaitlist = (event: TestEvent, user: string, section: string, count: number) =>
  pool.query('INSERT INTO waitlist_entries (event_id, section, user_id, count) VALUES ($1, $2, $3, $4)', [
    event.id, section, user, count,
  ]);

const allWorkDone = (event: TestEvent) =>
  until('all work is done', async () => {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM hold_seats hs JOIN holds h ON h.id = hs.hold_id
       WHERE hs.event_id = $1 AND (hs.state = 'releasing' OR (h.status = 'active' AND h.expires_at <= now())) LIMIT 1`,
      [event.id],
    );
    return rowCount === 0;
  }, 20_000);

/** Who has which seats from an offer. */
const offers = async (event: TestEvent): Promise<Record<string, string[]>> => {
  const { rows } = await pool.query(
    `SELECT h.user_id, array_agg(hs.seat_id ORDER BY hs.seat_id) AS seats
     FROM holds h JOIN hold_seats hs ON hs.hold_id = h.id
     WHERE h.event_id = $1 AND h.waitlist_entry_id IS NOT NULL GROUP BY h.id`,
    [event.id],
  );
  expect(new Set(rows.map((r) => r.user_id)).size).toBe(rows.length); // nobody has two offers
  return Object.fromEntries(rows.map((r) => [r.user_id, r.seats]));
};

/** Seats that anybody could hold right now. */
const freeSeats = async (event: TestEvent): Promise<string[]> => {
  const { rows } = await pool.query(
    `SELECT seat_id FROM seats s WHERE event_id = $1 AND NOT EXISTS (
       SELECT 1 FROM hold_seats hs WHERE hs.event_id = s.event_id AND hs.seat_id = s.seat_id AND hs.state <> 'released')
     ORDER BY seat_id`,
    [event.id],
  );
  return rows.map((r) => r.seat_id);
};

describe('T3 (R7, R10): a worker dies in the middle of its work', () => {
  test.each([
    // crash point, offers that were already saved when the worker died
    ['expire:after-first-write', 0],
    ['expire:after-commit', 0],
    ['offer:after-first-write', 0],
    ['offer:before-commit', 0],
    ['offer:after-commit', 1],
  ])('killed at %s, then two workers start: every entry has at most one offer', async (crashPoint, savedOffers) => {
    for (let round = 0; round < 3; round++) {
      const event = await TestEvent.create(pool, { sections: ['B'], rows: 1, seatsPerRow: 6 });
      const [first, second, third] = [newUser('first'), newUser('second'), newUser('third')];
      await joinWaitlist(event, first, 'B', 2);
      await joinWaitlist(event, second, 'B', 3);
      await joinWaitlist(event, third, 'B', 2); // only 1 seat will be left
      await overdueHold(event, ['B-1-1', 'B-1-2', 'B-1-3', 'B-1-4', 'B-1-5', 'B-1-6']);

      const crashing = startWorker(crashPoint);
      const [code, signal] = await crashing.exited;
      expect(crashing.output()).toContain(`CRASH at ${crashPoint}`);
      expect(code !== 0 || signal !== null).toBe(true);

      // What the crash left behind is already consistent: complete offers or none, nothing half done.
      expect(await event.violations()).toEqual([]);
      expect(Object.keys(await offers(event))).toHaveLength(savedOffers);
      // And no seat slipped out to the public while people are still waiting for it.
      expect(await freeSeats(event)).toEqual([]);

      startWorker();
      startWorker();
      await allWorkDone(event);
      await sleep(500); // time for a wrong second offer to appear

      expect(await offers(event)).toEqual({
        [first]: ['B-1-1', 'B-1-2'],
        [second]: ['B-1-3', 'B-1-4', 'B-1-5'],
      });
      expect(await freeSeats(event)).toEqual(['B-1-6']);
      expect(await event.violations()).toEqual([]);

      await Promise.all([...running].map(kill));
      await event.remove();
    }
  });

  test('two workers, killed and restarted 8 times while busy, finish 200 expiries and 200 offers', async () => {
    const event = await TestEvent.create(pool); // 500 seats
    const { rows: seats } = await pool.query(
      `SELECT seat_id, section FROM seats WHERE event_id = $1 ORDER BY section, "row", number`, [event.id]);
    for (let i = 0; i < 400; i += 2) {
      await joinWaitlist(event, newUser(), seats[i].section, 2);
      await overdueHold(event, [seats[i].seat_id, seats[i + 1].seat_id]);
    }

    // 200 expiries + 200 offers = 400 pieces of work. Kill a worker each time another 40 are done,
    // so every kill hits workers that are busy, on a slow or a fast computer.
    const progress = async (): Promise<number> =>
      (await pool.query(
        `SELECT count(*) FILTER (WHERE status = 'expired') + count(waitlist_entry_id) AS done
         FROM holds WHERE event_id = $1`, [event.id])).rows[0].done * 1;
    const workers = [startWorker(), startWorker()];
    const doneAtKill: number[] = [];
    for (let kills = 0; kills < 8; kills++) {
      await until(`${kills * 40 + 20} pieces are done`, async () => (await progress()) >= kills * 40 + 20, 30_000);
      await kill(workers[kills % 2]!.process);
      doneAtKill.push(await progress());
      expect(await event.violations()).toEqual([]);
      workers[kills % 2] = startWorker();
    }
    expect(Math.max(...doneAtKill)).toBeLessThan(400);
    await allWorkDone(event);

    const given = await offers(event);
    const seatsGiven = Object.values(given).flat();
    expect(Object.keys(given)).toHaveLength(200);
    expect(new Set(seatsGiven).size).toBe(400);
    expect(await event.violations()).toEqual([]);
    console.log(`T3: killed a worker after ${doneAtKill.join(', ')} of 400 pieces of work; ` +
      `result: ${Object.keys(given).length} offers, ${new Set(seatsGiven).size} different seats`);
    await event.remove();
  });
});
