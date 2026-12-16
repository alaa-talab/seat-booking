import { Pool } from 'pg';
import { env } from '../config';
import { createEvent } from './event-factory';

async function main() {
  const pool = new Pool({ connectionString: env.databaseUrl() });
  await createEvent(pool, {
    id: 'summer-concert',
    name: 'Summer Concert',
    localStart: '2027-06-20 20:00',
    timezone: 'Asia/Amman',
  });
  const { rows } = await pool.query(
    `SELECT e.starts_at, count(*)::int AS seats
     FROM events e JOIN seats s ON s.event_id = e.id WHERE e.id = 'summer-concert' GROUP BY e.id`,
  );
  console.log(`Seed ready: summer-concert, ${rows[0].seats} seats, starts ${rows[0].starts_at.toISOString()}`);
  await pool.end();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
