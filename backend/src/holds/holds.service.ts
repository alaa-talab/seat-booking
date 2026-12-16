import { Injectable } from '@nestjs/common';
import { RULES } from '../config';
import { Database, type Tx } from '../db/database';
import { lockSections } from '../db/section-lock';
import { errors } from '../http/errors';
import { Releases } from '../releases/releases';
import { bySeat } from './seat-order';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class HoldsService {
  constructor(
    private readonly db: Database,
    private readonly releases: Releases,
  ) {}

  /** R1, R2, R3, R4. The caller owns the transaction; any error thrown here undoes all of it. */
  async create(tx: Tx, userId: string, eventId: string, body: unknown) {
    const seatIds = this.checkSeatIds((body as { seatIds?: unknown } | null)?.seatIds);

    // Sections come from the database, so an unknown seat is found here.
    const { rows: seats } = await tx.query(
      `SELECT e.id, s.seat_id, s.section FROM events e
       LEFT JOIN seats s ON s.event_id = e.id AND s.seat_id = ANY ($2)
       WHERE e.id = $1`,
      [eventId, seatIds],
    );
    if (seats.length === 0) throw errors.eventNotFound();
    const known = new Set(seats.map((s) => s.seat_id));
    const unknown = seatIds.filter((id) => !known.has(id));
    if (unknown.length > 0) throw errors.invalidRequest(`Unknown seats: ${unknown.join(', ')}`);

    await lockSections(tx, 'shared', eventId, seats.map((s) => s.section));

    // The user's previous hold may be past its time while no worker has processed it yet.
    await this.releases.expireOwnOverdueHold(tx, eventId, userId);

    // statement_timestamp() is one value for the whole statement, so the life is exactly 10 minutes.
    const { rows: holds } = await tx.query(
      `INSERT INTO holds (event_id, user_id, created_at, expires_at)
       VALUES ($1, $2, statement_timestamp(), statement_timestamp() + $3 * interval '1 minute')
       ON CONFLICT (event_id, user_id) WHERE status = 'active' DO NOTHING
       RETURNING id, expires_at`,
      [eventId, userId, RULES.holdMinutes],
    );
    const hold = holds[0];
    if (!hold) throw errors.activeHoldExists();

    // The unique index decides. If another transaction is taking one of these seats right now, this
    // waits for its result. Seats that are already owned are skipped, and so missing from the result.
    const { rows: taken } = await tx.query(
      `INSERT INTO hold_seats (hold_id, event_id, seat_id)
       SELECT $1, $2, seat_id FROM unnest($3::text[]) AS seat_id ORDER BY seat_id
       ON CONFLICT (event_id, seat_id) WHERE state <> 'released' DO NOTHING
       RETURNING seat_id`,
      [hold.id, eventId, seatIds],
    );
    const got = new Set(taken.map((t) => t.seat_id));
    const unavailable = seatIds.filter((id) => !got.has(id));
    if (unavailable.length > 0) throw errors.seatUnavailable(unavailable);

    return { holdId: hold.id, seatIds, status: 'active', expiresAt: hold.expires_at };
  }

  /** R5. See also Releases.endHold, which has the opposite condition. */
  async confirm(tx: Tx, userId: string, holdId: string) {
    const hold = await this.findOwnHold(tx, userId, holdId, 'FOR UPDATE');

    // The lock is ours now. Only here is the time checked, with the time of this moment:
    // now() would be the start of the transaction, which can be before a long wait for the lock.
    const confirmed = await tx.query(
      `UPDATE holds SET status = 'confirmed'
       WHERE id = $1 AND status = 'active' AND expires_at > clock_timestamp()`,
      [holdId],
    );
    if (confirmed.rowCount === 0) {
      // 'active' but not confirmed means: past its time, and no worker has processed it yet.
      if (hold.status === 'active' || hold.status === 'expired') throw errors.holdExpired();
      throw errors.holdNotActive(hold.status);
    }

    const { rows } = await tx.query('INSERT INTO bookings (hold_id) VALUES ($1) RETURNING id', [holdId]);
    return { bookingId: rows[0].id, seatIds: hold.seatIds };
  }

  /** R6 */
  async cancel(userId: string, holdId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.findOwnHold(tx, userId, holdId);
      const cancelled = await this.releases.endHold(tx, holdId, 'cancelled');
      if (!cancelled) {
        const { status } = await this.findOwnHold(tx, userId, holdId);
        throw errors.holdNotActive(status === 'active' ? 'expired' : status);
      }
    });
  }

  private async findOwnHold(tx: Tx, userId: string, holdId: string, lock: 'FOR UPDATE' | '' = '') {
    if (!UUID.test(holdId)) throw errors.holdNotFound();
    const { rows } = await tx.query(`SELECT status FROM holds WHERE id = $1 AND user_id = $2 ${lock}`, [holdId, userId]);
    if (!rows[0]) throw errors.holdNotFound();
    const { rows: seats } = await tx.query('SELECT seat_id FROM hold_seats WHERE hold_id = $1', [holdId]);
    return { status: rows[0].status as string, seatIds: seats.map((s) => s.seat_id as string).sort(bySeat) };
  }

  private checkSeatIds(value: unknown): string[] {
    const max = RULES.maxSeatsPerHold;
    if (!Array.isArray(value) || !value.every((id) => typeof id === 'string')) {
      throw errors.invalidRequest('seatIds must be a list of seat ids');
    }
    if (value.length < 1 || value.length > max) throw errors.invalidRequest(`Choose 1 to ${max} seats`);
    if (new Set(value).size !== value.length) throw errors.invalidRequest('seatIds has the same seat twice');
    return [...value].sort(bySeat);
  }
}
