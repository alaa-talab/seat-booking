import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { DATABASE_URL, TestEvent, call, newUser } from './helpers';

const pool = new Pool({ connectionString: DATABASE_URL });
let event: TestEvent;
beforeAll(async () => void (event = await TestEvent.create(pool)));
afterAll(async () => {
  await event.remove();
  await pool.end();
});

const holdCount = async (user: string) =>
  (await pool.query('SELECT count(*)::int AS n FROM holds WHERE user_id = $1', [user])).rows[0].n;

describe('T5 (R9): idempotency keys', () => {
  test('the same request twice: one hold, identical responses', async () => {
    const [user, key] = [newUser(), randomUUID()];
    const first = await event.hold(user, ['A-1-1', 'A-1-2'], key);
    const second = await event.hold(user, ['A-1-1', 'A-1-2'], key);
    expect(first.status).toBe(201);
    expect([second.status, second.text]).toEqual([first.status, first.text]);
    expect(await holdCount(user)).toBe(1);
  });

  test('10 identical requests in flight together: one hold, identical responses', async () => {
    for (let round = 1; round <= 5; round++) {
      const [user, key] = [newUser(), randomUUID()];
      const answers = await Promise.all(Array.from({ length: 10 }, () => event.hold(user, [`B-${round}-1`], key)));
      expect(new Set(answers.map((a) => `${a.status} ${a.text}`)).size).toBe(1);
      expect(answers[0]!.status).toBe(201);
      expect(await holdCount(user)).toBe(1);
    }
  });

  test('a refused hold is replayed too, even after the seat is free again', async () => {
    const [owner, user, key] = [newUser(), newUser(), randomUUID()];
    const hold = await event.hold(owner, ['C-1-1']);
    const first = await event.hold(user, ['C-1-1'], key);
    expect(first.status).toBe(409);
    await call(owner, 'DELETE', `/holds/${hold.body.holdId}`);
    const second = await event.hold(user, ['C-1-1'], key);
    expect([second.status, second.text]).toEqual([first.status, first.text]);
  });

  test('same key, different body: 422. Same key, different user: independent', async () => {
    const [user, key] = [newUser(), randomUUID()];
    await event.hold(user, ['D-1-1'], key);
    const reused = await event.hold(user, ['D-1-2'], key);
    expect([reused.status, reused.body.error.code]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    expect((await event.hold(newUser(), ['D-1-2'], key)).status).toBe(201);
  });

  test('confirm twice with one key: one booking, identical responses', async () => {
    const [user, key] = [newUser(), randomUUID()];
    const { holdId } = (await event.hold(user, ['D-2-1'])).body;
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => call(user, 'POST', `/holds/${holdId}/confirm`, undefined, key)),
    );
    answers.push(await call(user, 'POST', `/holds/${holdId}/confirm`, undefined, key));
    expect(new Set(answers.map((a) => `${a.status} ${a.text}`)).size).toBe(1);
    expect(answers[0]!.status).toBe(200);
    const without = await call(user, 'POST', `/holds/${holdId}/confirm`);
    expect([without.status, without.body.error.code]).toEqual([409, 'HOLD_NOT_ACTIVE']);
  });

  test('a replay does not use up the rate limit', async () => {
    const [user, key] = [newUser(), randomUUID()];
    const first = await event.hold(user, ['D-3-1'], key);
    for (let i = 0; i < 14; i++) expect((await event.hold(user, ['D-3-1'], key)).text).toBe(first.text);
  });

  test('a key can be used again after 24 hours', async () => {
    const [user, key] = [newUser(), randomUUID()];
    const first = await event.hold(user, ['D-4-1'], key);
    await call(user, 'DELETE', `/holds/${first.body.holdId}`);
    await pool.query(
      `UPDATE idempotency_keys SET created_at = created_at - interval '24 hours 1 second' WHERE user_id = $1`,
      [user],
    );
    const second = await event.hold(user, ['D-4-1'], key);
    expect(second.status).toBe(201);
    expect(second.body.holdId).not.toBe(first.body.holdId);
  });
});
