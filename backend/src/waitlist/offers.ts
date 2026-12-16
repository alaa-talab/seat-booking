import { Injectable } from '@nestjs/common';
import { RULES } from '../config';
import { Database } from '../db/database';
import { lockSections } from '../db/section-lock';
import { crashPoint } from '../worker/crash-point';
import { type FreeSeat, pickSeats } from './pick-seats';

export type OfferStep =
  | { result: 'offered'; userId: string; seatIds: string[] } // call again: there may be seats left
  | { result: 'user-busy' } // the user made a hold at this very moment: call again
  | { result: 'back-on-sale' } // nobody fits
  | { result: 'nothing-to-do' }; // another worker was faster

/** R7: gives released seats to the waitlist. */
@Injectable()
export class Offers {
  constructor(private readonly db: Database) {}

  /** Sections that have released seats which the waitlist has not seen yet. */
  async sectionsToServe(): Promise<{ eventId: string; section: string }[]> {
    const { rows } = await this.db.query(
      `SELECT DISTINCT s.event_id AS "eventId", s.section
       FROM hold_seats hs JOIN seats s USING (event_id, seat_id) WHERE hs.state = 'releasing'`,
    );
    return rows;
  }

  /**
   * Makes at most one offer, in one transaction. If the process dies anywhere in here, PostgreSQL
   * undoes all of it: the seats are 'releasing' again and the next worker starts from the beginning.
   */
  async serveNext(eventId: string, section: string): Promise<OfferStep> {
    const step = await this.db.transaction(async (tx): Promise<OfferStep> => {
      // From here on, nobody else can hold, release or join in this section.
      await lockSections(tx, 'exclusive', eventId, [section]);

      const { rows: releasing } = await tx.query(
        `SELECT hs.hold_id, hs.seat_id FROM hold_seats hs JOIN seats s USING (event_id, seat_id)
         WHERE hs.event_id = $1 AND s.section = $2 AND hs.state = 'releasing'`,
        [eventId, section],
      );
      if (releasing.length === 0) return { result: 'nothing-to-do' };

      const { rows: free } = await tx.query<FreeSeat>(
        `SELECT s.seat_id AS "seatId", s."row", s.number FROM seats s
         WHERE s.event_id = $1 AND s.section = $2 AND NOT EXISTS (
           SELECT 1 FROM hold_seats hs
           WHERE hs.event_id = s.event_id AND hs.seat_id = s.seat_id AND hs.state = 'taken')
         ORDER BY s."row", s.number`,
        [eventId, section],
      );

      // The first in line that fits. A user with an active hold cannot get a second one (R2).
      const { rows: entries } = await tx.query(
        `SELECT w.id, w.user_id, w.count FROM waitlist_entries w
         WHERE w.event_id = $1 AND w.section = $2 AND w.status = 'waiting' AND w.count <= $3
           AND NOT EXISTS (SELECT 1 FROM holds h
                           WHERE h.event_id = w.event_id AND h.user_id = w.user_id AND h.status = 'active')
         ORDER BY w.seq LIMIT 1`,
        [eventId, section, free.length],
      );
      const entry = entries[0];
      const seatIds = entry && pickSeats(free, entry.count);

      if (!seatIds) {
        await tx.query(
          `UPDATE hold_seats hs SET state = 'released' FROM seats s
           WHERE s.event_id = hs.event_id AND s.seat_id = hs.seat_id
             AND hs.event_id = $1 AND s.section = $2 AND hs.state = 'releasing'`,
          [eventId, section],
        );
        return { result: 'back-on-sale' };
      }

      // Take the seats away from the old hold, then give them to the new one.
      await tx.query(
        `UPDATE hold_seats SET state = 'released' WHERE event_id = $1 AND seat_id = ANY ($2) AND state = 'releasing'`,
        [eventId, seatIds],
      );
      crashPoint('offer:after-first-write');

      const { rows: holds } = await tx.query(
        `INSERT INTO holds (event_id, user_id, created_at, expires_at, waitlist_entry_id)
         VALUES ($1, $2, statement_timestamp(), statement_timestamp() + $3 * interval '1 minute', $4)
         ON CONFLICT (event_id, user_id) WHERE status = 'active' DO NOTHING RETURNING id`,
        [eventId, entry.user_id, RULES.holdMinutes, entry.id],
      );
      if (!holds[0]) throw new UserBusy();

      await tx.query(`INSERT INTO hold_seats (hold_id, event_id, seat_id) SELECT $1, $2, unnest($3::text[])`, [
        holds[0].id, eventId, seatIds,
      ]);
      await tx.query(`UPDATE waitlist_entries SET status = 'offered' WHERE id = $1`, [entry.id]);
      crashPoint('offer:before-commit');
      return { result: 'offered', userId: entry.user_id, seatIds };
    }).catch((error): OfferStep => {
      if (error instanceof UserBusy) return { result: 'user-busy' };
      throw error;
    });
    if (step.result === 'offered') crashPoint('offer:after-commit');
    return step;
  }
}

/** Thrown to undo the transaction. */
class UserBusy extends Error {}
