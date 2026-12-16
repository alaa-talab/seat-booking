import { Injectable } from '@nestjs/common';
import { RULES } from '../config';
import { Database } from '../db/database';
import { lockSections } from '../db/section-lock';
import { errors } from '../http/errors';
import { isUuid } from '../http/is-uuid';

@Injectable()
export class WaitlistService {
  constructor(private readonly db: Database) {}

  async join(userId: string, eventId: string, body: unknown) {
    const { section, count } = (body ?? {}) as { section?: unknown; count?: unknown };
    const max = RULES.maxWaitlistSeats;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > max) {
      throw errors.invalidRequest(`count must be a whole number from 1 to ${max}`);
    }
    if (typeof section !== 'string') throw errors.invalidRequest('section is required');

    return this.db.transaction(async (tx) => {
      const { rows: found } = await tx.query(
        `SELECT EXISTS (SELECT 1 FROM seats WHERE event_id = e.id AND section = $2) AS "hasSection"
         FROM events e WHERE e.id = $1`,
        [eventId, section],
      );
      if (!found[0]) throw errors.eventNotFound();
      if (!found[0].hasSection) throw errors.invalidRequest(`There is no section ${section}`);

      // One at a time per section: gives a true joining order, and nobody joins during a release.
      await lockSections(tx, 'exclusive', eventId, [section]);
      const { rows } = await tx.query(
        `INSERT INTO waitlist_entries (event_id, section, user_id, count) VALUES ($1, $2, $3, $4)
         ON CONFLICT (event_id, section, user_id) WHERE status = 'waiting' DO NOTHING RETURNING id`,
        [eventId, section, userId, count],
      );
      if (!rows[0]) throw errors.alreadyOnWaitlist(section);
      const { rows: queue } = await tx.query(
        `SELECT count(*)::int AS length FROM waitlist_entries
         WHERE event_id = $1 AND section = $2 AND status = 'waiting'`,
        [eventId, section],
      );
      return { entryId: rows[0].id, section, count, status: 'waiting', position: queue[0].length };
    });
  }

  async leave(userId: string, entryId: string): Promise<void> {
    if (!isUuid(entryId)) throw errors.entryNotFound();
    await this.db.transaction(async (tx) => {
      const { rows } = await tx.query(
        'SELECT event_id, section FROM waitlist_entries WHERE id = $1 AND user_id = $2', [entryId, userId]);
      if (!rows[0]) throw errors.entryNotFound();
      // With this lock, a worker cannot be making an offer for this entry at the same time.
      await lockSections(tx, 'exclusive', rows[0].event_id, [rows[0].section]);
      const { rows: updated } = await tx.query(
        `UPDATE waitlist_entries SET status = 'cancelled' WHERE id = $1 AND status <> 'offered' RETURNING id`, [entryId]);
      if (!updated[0]) throw errors.entryNotWaiting();
    });
  }
}
