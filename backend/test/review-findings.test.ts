import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { Pool } from 'pg';
import { Database } from '../src/db/database';
import { lockSections } from '../src/db/section-lock';
import { Releases } from '../src/releases/releases';
import { Offers } from '../src/waitlist/offers';
import { API_URL, DATABASE_URL, TestEvent, call, newUser, sleep, until } from './helpers';

/** Problems that a second review found after T1 to T5 already passed. Each test failed before its fix. */

const pool = new Pool({ connectionString: DATABASE_URL });
afterAll(() => pool.end());

describe('waitlist races around holds that are past their time but not processed yet', () => {
  test('a new hold of the same user never releases the old seats without the lock of their section', async () => {
    const event = await TestEvent.create(pool, { sections: ['A', 'B'], rows: 1 });
    const [user, waiting] = [newUser(), newUser()];
    const old = (await event.hold(user, ['B-1-1', 'B-1-2'])).body;
    await event.join(waiting, 'B', 2);

    const releasePass = await pool.connect(); // plays a worker that is busy with section B
    await releasePass.query('BEGIN');
    await lockSections(releasePass, 'exclusive', event.id, ['B']);
    await event.expireIn(old.holdId, 0);
    const request = event.hold(user, ['A-1-1']);
    await sleep(500);
    const { rows } = await pool.query('SELECT DISTINCT state FROM hold_seats WHERE hold_id = $1', [old.holdId]);
    await releasePass.query('COMMIT');
    releasePass.release();

    expect(rows).toEqual([{ state: 'taken' }]); // nothing moved behind the worker's back
    expect((await request).status).toBe(201);
    await until('the waiting user has the offer', async () => (await event.me(waiting)).activeHold !== null);
    expect(await event.violations()).toEqual([]);
    await event.remove();
  });

  test('a waiting user is not passed over because of an own hold that is already past its time', async () => {
    // A separate database, so that the workers in compose do not expire the hold first.
    const url = DATABASE_URL.replace(/\/[^/]*$/, '/seats_review_test');
    await pool.query('DROP DATABASE IF EXISTS seats_review_test WITH (FORCE)');
    await pool.query('CREATE DATABASE seats_review_test');
    execSync('npm run migrate', { cwd: join(__dirname, '..'), env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
    const own = new Pool({ connectionString: url });
    const db = new Database(url, 2);
    const event = await TestEvent.create(own, { sections: ['A', 'B'], rows: 1, seatsPerRow: 1 });
    const overdue = async (user: string, seat: string): Promise<string> => {
      const { rows } = await own.query(
        `WITH h AS (INSERT INTO holds (event_id, user_id, created_at, expires_at)
                    VALUES ($1, $2, now() - interval '11 minutes', now() - interval '1 minute') RETURNING id)
         INSERT INTO hold_seats (hold_id, event_id, seat_id) SELECT id, $1, $3 FROM h RETURNING hold_id`,
        [event.id, user, seat]);
      return rows[0].hold_id;
    };
    for (const user of ['first', 'second']) {
      await own.query(`INSERT INTO waitlist_entries (event_id, section, user_id, count) VALUES ($1, 'B', $2, 1)`, [event.id, user]);
    }
    await overdue('first', 'A-1-1'); // past its time, not processed
    const releases = new Releases(db);
    await releases.expire(await overdue('somebody', 'B-1-1'));

    await new Offers(db, releases).serveSection(event.id, 'B');

    const { rows } = await own.query('SELECT user_id FROM holds WHERE waitlist_entry_id IS NOT NULL');
    expect(rows).toEqual([{ user_id: 'first' }]);
    expect(await event.violations()).toEqual([]);
    await db.close();
    await own.end();
  });
});

test('a connection that is lost in the middle of a transaction fails that request, not the process', async () => {
  const db = new Database(DATABASE_URL, 1);
  const crashes: unknown[] = [];
  const lost = db.transaction(async (tx) => {
    tx.listenerCount('error') === 0 && crashes.push('nobody listens for a lost connection: Node.js would exit');
    if (crashes.length) return;
    const { rows } = await tx.query('SELECT pg_backend_pid() AS pid');
    await pool.query('SELECT pg_terminate_backend($1)', [rows[0].pid]);
    await sleep(200);
    await tx.query('SELECT 1');
  });
  await lost.catch(() => undefined);
  expect(crashes).toEqual([]);
  await expect(lost).rejects.toThrow();
  expect((await db.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]); // a new connection works
  await db.close();
});

describe('strange input is the fault of the client, never a 500', () => {
  test('a NUL character', async () => {
    const event = await TestEvent.create(pool, { sections: ['A'], rows: 1 });
    const answers = [
      await event.hold(newUser(), ['A\u0000']),
      await event.join(newUser(), 'A\u0000', 1),
      await call(newUser(), 'GET', '/me?eventId=%00'),
      await call(newUser(), 'GET', '/events/%00'),
    ];
    expect(answers.map((a) => [a.status, a.body.error.code])).toEqual(Array(4).fill([400, 'INVALID_REQUEST']));
    await event.remove();
  });

  test('a very large body', async () => {
    const response = await fetch(`${API_URL}/events/x/holds`, {
      method: 'POST',
      headers: { 'X-User-Id': newUser(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ seatIds: ['x'.repeat(200_000)] }),
    });
    expect([response.status, ((await response.json()) as any).error.code]).toEqual([413, 'INVALID_REQUEST']);
  });
});
