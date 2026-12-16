import { Pool } from 'pg';
import { DATABASE_URL, TestEvent, countBy, newUser } from './helpers';

const pool = new Pool({ connectionString: DATABASE_URL });
let event: TestEvent;
beforeEach(async () => void (event = await TestEvent.create(pool)));
afterEach(() => event.remove());
afterAll(() => pool.end());

describe('T1 (R1, R3): many users, same seats, same moment', () => {
  test('200 users ask for one seat: exactly one gets it', async () => {
    const answers = await Promise.all(Array.from({ length: 200 }, () => event.hold(newUser(), ['B-4-7'])));

    expect(countBy(answers, (a) => a.status)).toEqual({ 201: 1, 409: 199 });
    for (const answer of answers.filter((a) => a.status === 409)) {
      expect(answer.body.error.code).toBe('SEAT_UNAVAILABLE');
      expect(answer.body.error.unavailable).toEqual(['B-4-7']);
    }
    // The requests really were spread over both API instances.
    const perInstance = countBy(answers, (a) => a.instance ?? 'none');
    expect(Object.keys(perInstance).sort()).toEqual(['api1', 'api2']);
    expect(Math.min(...Object.values(perInstance))).toBeGreaterThanOrEqual(50);

    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM hold_seats WHERE event_id = $1 AND seat_id = 'B-4-7'`,
      [event.id],
    );
    expect(rows[0].n).toBe(1);
    expect(await event.violations()).toEqual([]);
  });

  test('overlapping groups in mixed order: all or nothing, no deadlock', async () => {
    const seats = ['A-1-1', 'A-1-2', 'B-1-1', 'B-1-2', 'C-1-1', 'C-1-2'];
    const answers = await Promise.all(
      Array.from({ length: 120 }, () => {
        const shuffled = [...seats].sort(() => Math.random() - 0.5);
        return event.hold(newUser(), shuffled.slice(0, 3));
      }),
    );
    const statuses = countBy(answers, (a) => a.status);
    expect(Object.keys(statuses).sort()).toEqual(['201', '409']);

    const winners = answers.filter((a) => a.status === 201).flatMap((a) => a.body.seatIds);
    expect(new Set(winners).size).toBe(winners.length);
    // A losing request left nothing behind.
    const { rows } = await pool.query(`SELECT seat_id FROM hold_seats WHERE event_id = $1 ORDER BY 1`, [event.id]);
    expect(rows.map((r) => r.seat_id)).toEqual([...winners].sort());
    expect(await event.violations()).toEqual([]);
  });
});
