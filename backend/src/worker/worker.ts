import { Injectable, Logger } from '@nestjs/common';
import { env } from '../config';
import { Database } from '../db/database';
import { Releases } from '../releases/releases';

/**
 * There is no job queue. The work to do is visible in the tables ("active, but past its time"),
 * so a job cannot get lost, and finishing the work and finishing the job are one transaction.
 */
@Injectable()
export class Worker {
  private readonly log = new Logger('Worker');
  private stopping = false;
  private loop?: Promise<void>;

  constructor(
    private readonly db: Database,
    private readonly releases: Releases,
  ) {}

  start() {
    this.loop = (async () => {
      while (!this.stopping) {
        const didWork = await this.runOnce().catch((error) => {
          // Nothing is half done: the transaction was rolled back. The next round finds the same work.
          this.log.error(error instanceof Error ? error.stack : error);
          return false;
        });
        if (!didWork) await new Promise((resolve) => setTimeout(resolve, env.workerPollMs()));
      }
    })();
  }

  /** Finishes the current piece of work, then stops. */
  async stop() {
    this.stopping = true;
    await this.loop;
  }

  /** One round. Returns true if there was something to do. */
  async runOnce(): Promise<boolean> {
    return this.expireOverdueHolds();
  }

  /** R4 */
  private async expireOverdueHolds(): Promise<boolean> {
    const { rows } = await this.db.query(
      `SELECT id FROM holds WHERE status = 'active' AND expires_at <= clock_timestamp()
       ORDER BY expires_at LIMIT 100`,
    );
    for (const { id } of rows) {
      if (await this.releases.expire(id)) this.log.log(`Hold ${id} expired`);
    }
    return rows.length > 0;
  }
}
