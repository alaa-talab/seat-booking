import { Controller, Get, Query } from '@nestjs/common';
import { Database } from '../db/database';
import { UserId } from '../http/request-headers';

const SEATS = `ARRAY(SELECT hs.seat_id FROM hold_seats hs JOIN seats s USING (event_id, seat_id)
                     WHERE hs.hold_id = h.id ORDER BY s.section, s."row", s.number)`;

@Controller('me')
export class MeController {
  constructor(private readonly db: Database) {}

  /** `eventId` is optional. Without it, everything of this user is listed. */
  @Get()
  async me(@UserId() userId: string, @Query('eventId') eventId?: string) {
    const params = [userId, typeof eventId === 'string' ? eventId : null];
    const [hold, bookings, waitlist] = await Promise.all([
      this.db.query(
        `SELECT h.id AS "holdId", ${SEATS} AS "seatIds", h.expires_at AS "expiresAt",
                h.waitlist_entry_id IS NOT NULL AS "fromWaitlist"
         FROM holds h
         WHERE h.user_id = $1 AND h.status = 'active' AND h.expires_at > now() AND ($2::text IS NULL OR h.event_id = $2)
         ORDER BY h.created_at DESC LIMIT 1`,
        params,
      ),
      this.db.query(
        `SELECT b.id AS "bookingId", h.event_id AS "eventId", ${SEATS} AS "seatIds", b.created_at AS "confirmedAt"
         FROM bookings b JOIN holds h ON h.id = b.hold_id
         WHERE h.user_id = $1 AND ($2::text IS NULL OR h.event_id = $2)
         ORDER BY b.created_at`,
        params,
      ),
      this.db.query(
        `SELECT w.id AS "entryId", w.event_id AS "eventId", w.section, w.count, w.status,
                CASE WHEN w.status = 'waiting' THEN
                  (SELECT count(*)::int FROM waitlist_entries ahead
                   WHERE ahead.event_id = w.event_id AND ahead.section = w.section
                     AND ahead.status = 'waiting' AND ahead.seq <= w.seq) END AS position
         FROM waitlist_entries w
         WHERE w.user_id = $1 AND w.status <> 'cancelled' AND ($2::text IS NULL OR w.event_id = $2)
         ORDER BY w.seq`,
        params,
      ),
    ]);
    const { rows } = await this.db.query('SELECT clock_timestamp() AS now');
    return {
      activeHold: hold.rows[0] ?? null,
      bookings: bookings.rows,
      waitlist: waitlist.rows,
      // The page uses this for the countdown, so a wrong clock on the user's computer does not matter.
      serverTime: rows[0].now,
    };
  }
}
