import type { Pool } from 'pg';

export interface NewEvent {
  id: string;
  name: string;
  /** Wall-clock time in the event's own timezone, for example '2027-06-20 20:00'. */
  localStart: string;
  timezone: string;
  sections?: string[];
  rows?: number;
  seatsPerRow?: number;
}

/** Creates an event and its seats. Running it twice changes nothing. */
export async function createEvent(pool: Pool, event: NewEvent): Promise<void> {
  const { sections = ['A', 'B', 'C', 'D', 'E'], rows = 10, seatsPerRow = 10 } = event;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO events (id, name, starts_at, timezone)
       VALUES ($1, $2, $3::timestamp AT TIME ZONE $4, $4)
       ON CONFLICT (id) DO NOTHING`,
      [event.id, event.name, event.localStart, event.timezone],
    );
    await client.query(
      `INSERT INTO seats (event_id, seat_id, section, "row", number)
       SELECT $1, s || '-' || r || '-' || n, s, r, n
       FROM unnest($2::text[]) s, generate_series(1, $3::int) r, generate_series(1, $4::int) n
       ON CONFLICT (event_id, seat_id) DO NOTHING`,
      [event.id, sections, rows, seatsPerRow],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
