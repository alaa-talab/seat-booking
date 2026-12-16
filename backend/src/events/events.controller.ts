import { Controller, Get, Param } from '@nestjs/common';
import { Database } from '../db/database';
import { errors } from '../http/errors';
import { UserId } from '../http/request-headers';

@Controller('events/:eventId')
export class EventsController {
  constructor(private readonly db: Database) {}

  @Get()
  async event(@UserId() _userId: string, @Param('eventId') eventId: string) {
    const { rows } = await this.db.query(
      `SELECT id, name, starts_at AS "startsAt", timezone,
              ARRAY(SELECT DISTINCT section FROM seats WHERE event_id = e.id ORDER BY section) AS sections
       FROM events e WHERE id = $1`,
      [eventId],
    );
    if (!rows[0]) throw errors.eventNotFound();
    return rows[0];
  }

  @Get('seats')
  async seats(@UserId() userId: string, @Param('eventId') eventId: string) {
    // "mine" is only for a hold. A booked seat is "booked" for everybody, also for its owner.
    const { rows } = await this.db.query(
      `SELECT s.seat_id AS "seatId", s.section, s."row", s.number,
              CASE WHEN h.id IS NULL THEN 'free'
                   WHEN h.status = 'confirmed' THEN 'booked'
                   WHEN h.status = 'active' AND h.user_id = $2 AND h.expires_at > now() THEN 'mine'
                   ELSE 'held' END AS status
       FROM seats s
       LEFT JOIN hold_seats hs ON hs.event_id = s.event_id AND hs.seat_id = s.seat_id AND hs.state <> 'released'
       LEFT JOIN holds h ON h.id = hs.hold_id
       WHERE s.event_id = $1
       ORDER BY s.section, s."row", s.number`,
      [eventId, userId],
    );
    if (rows.length === 0) throw errors.eventNotFound();
    return rows;
  }
}
