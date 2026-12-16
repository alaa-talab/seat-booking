import type { Tx } from './database';

/**
 * Locks sections until the transaction ends.
 *
 * - `shared`: "I am taking seats here." Many transactions can have it at the same time.
 * - `exclusive`: "I am changing who gets released seats." Waits for all others and keeps them out.
 *
 * Always sorted by name, so two transactions can never wait for each other in a circle.
 */
export async function lockSections(tx: Tx, mode: 'shared' | 'exclusive', eventId: string, sections: string[]) {
  const lock = mode === 'shared' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
  for (const section of [...new Set(sections)].sort()) {
    await tx.query(`SELECT ${lock}(hashtextextended($1, 0))`, [JSON.stringify([eventId, section])]);
  }
}
