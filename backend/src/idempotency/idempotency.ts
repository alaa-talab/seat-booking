import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { RULES } from '../config';
import { Database, type Tx } from '../db/database';
import { ApiError, errors } from '../http/errors';

/** A finished answer. The body is already text, so a replay sends exactly the same bytes. */
export interface Answer {
  status: number;
  body: string;
}

export interface RequestIdentity {
  userId: string;
  key: string | undefined;
  /** Same method + path + body = same hash. */
  hash: string;
}

export const answer = (status: number, body: unknown): Answer => ({ status, body: JSON.stringify(body) });

/** JSON with sorted object keys, so {"a":1,"b":2} and {"b":2,"a":1} are the same request. */
const canonical = (value: unknown) =>
  JSON.stringify(value ?? {}, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );

export const identify = (userId: string, key: string | undefined, path: string, body: unknown): RequestIdentity => ({
  userId,
  key,
  hash: createHash('sha256').update(`POST ${path}\n${canonical(body)}`).digest('hex'),
});

@Injectable()
export class Idempotency {
  constructor(private readonly db: Database) {}

  /** The stored answer, if this request was already finished. Used before the rate limit. */
  async findAnswer({ userId, key, hash }: RequestIdentity): Promise<Answer | null> {
    if (!key) return null;
    const { rows } = await this.db.query(
      `SELECT request_hash, response_status, response_body FROM idempotency_keys
       WHERE user_id = $1 AND key = $2 AND created_at > clock_timestamp() - $3 * interval '1 hour'`,
      [userId, key, RULES.idempotencyKeyHours],
    );
    return rows[0] ? this.replay(rows[0], hash) : null;
  }

  /**
   * Runs `work` in a transaction and remembers its answer in the same transaction.
   * So there is never a hold without its stored answer, and never a stored answer without its hold.
   */
  async run({ userId, key, hash }: RequestIdentity, work: (tx: Tx) => Promise<Answer>): Promise<Answer> {
    if (!key) return this.db.transaction(work);

    return this.db.transaction(async (tx) => {
      // If an identical request is running right now, this INSERT waits until that one has finished.
      // Afterwards it finds the key taken (replay), or free again because the other one failed (do the work).
      const claimed = await tx.query(
        `INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, key) DO UPDATE
           SET request_hash = excluded.request_hash, created_at = excluded.created_at,
               response_status = NULL, response_body = NULL
           WHERE idempotency_keys.created_at <= clock_timestamp() - $4 * interval '1 hour'
         RETURNING key`,
        [userId, key, hash, RULES.idempotencyKeyHours],
      );
      if (claimed.rowCount === 0) {
        const { rows } = await tx.query(
          `SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
          [userId, key],
        );
        return this.replay(rows[0], hash);
      }

      const result = await this.runWork(tx, work);
      await tx.query(
        `UPDATE idempotency_keys SET response_status = $3, response_body = $4 WHERE user_id = $1 AND key = $2`,
        [userId, key, result.status, result.body],
      );
      return result;
    });
  }

  /** A refusal such as 409 undoes the work, but its answer must still be saved. The savepoint allows both. */
  private async runWork(tx: Tx, work: (tx: Tx) => Promise<Answer>): Promise<Answer> {
    await tx.query('SAVEPOINT work');
    try {
      return await work(tx);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status >= 500) throw error;
      await tx.query('ROLLBACK TO SAVEPOINT work');
      return answer(error.status, error.body);
    }
  }

  private replay(
    stored: { request_hash: string; response_status: number; response_body: string },
    hash: string,
  ): Answer {
    if (stored.request_hash !== hash) throw errors.idempotencyKeyReused();
    return { status: stored.response_status, body: stored.response_body };
  }
}
