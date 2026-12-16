import { Logger } from '@nestjs/common';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { env } from '../config';

/** A connection inside an open transaction. Functions that take a `Tx` never commit by themselves. */
export type Tx = PoolClient;

const DEADLOCK = '40P01';
const MAX_ATTEMPTS = 3;

export class Database {
  private readonly log = new Logger('Database');
  private readonly pool: Pool;

  constructor(url: string, poolSize = env.poolSize()) {
    this.pool = new Pool({
      connectionString: url,
      max: poolSize,
      connectionTimeoutMillis: 15_000,
      // If a process freezes in the middle of a transaction, PostgreSQL ends the transaction
      // and frees its locks, so the other processes can go on.
      idle_in_transaction_session_timeout: 10_000,
      statement_timeout: 15_000,
      keepAlive: true,
    });
    // Without this handler, a database restart would crash the process.
    this.pool.on('error', (error) => this.log.warn(`Idle connection lost: ${error.message}`));
  }

  query<T extends QueryResultRow = any>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    return this.pool.query<T>(sql, params);
  }

  /**
   * Runs `work` in one transaction: everything is saved, or nothing.
   * A deadlock rolls everything back, so it is safe to run the work again.
   */
  async transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const tx = await this.pool.connect();
      let broken: Error | undefined;
      // The pool listens for a lost connection only while the connection is idle. Without this
      // listener, a connection lost in the middle of a transaction would end the whole process.
      const onLost = (error: Error) => {
        broken = error;
        this.log.warn(`Connection lost in a transaction: ${error.message}`);
      };
      tx.on('error', onLost);
      try {
        await tx.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        const result = await work(tx);
        await tx.query('COMMIT');
        return result;
      } catch (error) {
        await tx.query('ROLLBACK').catch((e) => (broken = e));
        if ((error as { code?: string }).code !== DEADLOCK || attempt >= MAX_ATTEMPTS) throw error;
        this.log.warn(`Deadlock, trying again (attempt ${attempt} of ${MAX_ATTEMPTS})`);
      } finally {
        tx.release(broken); // a connection that is lost or could not roll back is thrown away
        tx.off('error', onLost);
      }
    }
  }

  close = () => this.pool.end();
}
