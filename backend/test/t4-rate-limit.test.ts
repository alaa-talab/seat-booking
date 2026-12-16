import Redis from 'ioredis';
import { Pool } from 'pg';
import { RateLimiter } from '../src/rate-limit/rate-limiter';
import { DATABASE_URL, REDIS_URL, TestEvent, countBy, newUser, sleep } from './helpers';

const pool = new Pool({ connectionString: DATABASE_URL });
let event: TestEvent;
beforeAll(async () => void (event = await TestEvent.create(pool)));
afterAll(async () => {
  await event.remove();
  await pool.end();
});

describe('T4 (R8): 10 hold requests per user per minute, over both APIs', () => {
  test('15 requests at the same moment: 10 accepted, 5 get 429', async () => {
    const user = newUser();
    const answers = await Promise.all(
      Array.from({ length: 15 }, (_, i) => event.hold(user, [`C-1-${(i % 10) + 1}`])),
    );

    // "Accepted" means the limiter let it through. Only one can become a hold, because of R2.
    expect(countBy(answers, (a) => (a.status === 429 ? 'limited' : 'accepted'))).toEqual({ accepted: 10, limited: 5 });
    expect(countBy(answers, (a) => a.status)).toEqual({ 201: 1, 409: 9, 429: 5 });
    expect(new Set(answers.map((a) => a.instance))).toEqual(new Set(['api1', 'api2']));

    for (const answer of answers.filter((a) => a.status === 429)) {
      expect(answer.body.error.code).toBe('RATE_LIMITED');
      expect(Number(answer.retryAfter)).toBeGreaterThanOrEqual(1);
      expect(Number(answer.retryAfter)).toBeLessThanOrEqual(60);
    }
    // Another user is not affected.
    expect((await event.hold(newUser(), ['C-2-1'])).status).toBe(201);
  });

  test('15 requests one after the other give the same result', async () => {
    const user = newUser();
    const statuses: number[] = [];
    for (let i = 0; i < 15; i++) statuses.push((await event.hold(user, ['C-3-1'])).status);
    expect(statuses.map((s) => s === 429)).toEqual([...Array(10).fill(false), ...Array(5).fill(true)]);
  });

  test('the window slides: after Retry-After seconds a request is accepted again', async () => {
    const redis = new Redis(REDIS_URL);
    const limiter = new RateLimiter(redis, { maxRequests: 2, windowSeconds: 2 });
    const user = newUser();
    try {
      expect(await limiter.take(user)).toEqual({ allowed: true });
      await sleep(1200);
      expect(await limiter.take(user)).toEqual({ allowed: true });
      // The first request leaves the window in 0.8 s, so the answer is 1 second.
      expect(await limiter.take(user)).toEqual({ allowed: false, retryAfterSeconds: 1 });
      await sleep(1000);
      expect(await limiter.take(user)).toEqual({ allowed: true });
      // A fixed window would have started again at zero here. The second request still counts.
      expect((await limiter.take(user)).allowed).toBe(false);
    } finally {
      await redis.quit();
    }
  });
});
