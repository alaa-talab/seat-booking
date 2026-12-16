import { Injectable } from '@nestjs/common';
import { Database, type Tx } from '../db/database';
import { lockSections } from '../db/section-lock';
import { crashPoint } from '../worker/crash-point';

/** How a hold ends without a booking, and what happens to its seats. */
@Injectable()
export class Releases {
  constructor(private readonly db: Database) {}

  /** A worker found this hold past its time. Returns false if somebody else ended or confirmed it first. */
  async expire(holdId: string): Promise<boolean> {
    const ended = await this.db.transaction((tx) => this.endHold(tx, holdId, 'expired'));
    if (ended) crashPoint('expire:after-commit');
    return ended;
  }

  /**
   * Ends an active hold and releases its seats, in the caller's transaction.
   * 'expired' works only after the expiry time and 'cancelled' only before it,
   * so a hold past its time always ends as expired.
   */
  async endHold(tx: Tx, holdId: string, reason: 'expired' | 'cancelled'): Promise<boolean> {
    // The seats of a hold never change, so it is safe to read them before locking.
    const { rows } = await tx.query(
      `SELECT hs.event_id, s.section, array_agg(hs.seat_id) AS seat_ids
       FROM hold_seats hs JOIN seats s USING (event_id, seat_id)
       WHERE hs.hold_id = $1 GROUP BY hs.event_id, s.section`,
      [holdId],
    );
    if (rows.length === 0) return false;
    const eventId: string = rows[0].event_id;

    await lockSections(tx, 'exclusive', eventId, rows.map((r) => r.section));
    await tx.query('SELECT 1 FROM holds WHERE id = $1 FOR UPDATE', [holdId]);

    const timeCheck = reason === 'expired' ? 'expires_at <= clock_timestamp()' : 'expires_at > clock_timestamp()';
    const ended = await tx.query(
      `UPDATE holds SET status = $2 WHERE id = $1 AND status = 'active' AND ${timeCheck}`,
      [holdId, reason],
    );
    if (ended.rowCount === 0) return false;
    crashPoint('expire:after-first-write');

    for (const { section, seat_ids } of rows) {
      // With people waiting, the seats stay blocked until a worker has checked the waitlist (R7).
      // Nobody can join in between: joining needs the same section lock.
      const waiting = await tx.query(
        `SELECT 1 FROM waitlist_entries WHERE event_id = $1 AND section = $2 AND status = 'waiting' LIMIT 1`,
        [eventId, section],
      );
      await tx.query(`UPDATE hold_seats SET state = $3 WHERE hold_id = $1 AND seat_id = ANY ($2)`, [
        holdId,
        seat_ids,
        waiting.rowCount === 0 ? 'released' : 'releasing',
      ]);
    }
    return true;
  }

  /**
   * Lets a user hold again as soon as their old hold is past its time, without waiting for a worker.
   * The seats go to 'releasing': a worker releases them or offers them, like any other expiry.
   */
  async expireOwnOverdueHold(tx: Tx, eventId: string, userId: string): Promise<void> {
    await tx.query(
      `WITH overdue AS (
         UPDATE holds SET status = 'expired'
         WHERE event_id = $1 AND user_id = $2 AND status = 'active' AND expires_at <= clock_timestamp()
         RETURNING id)
       UPDATE hold_seats SET state = 'releasing' FROM overdue WHERE hold_id = overdue.id`,
      [eventId, userId],
    );
  }
}
