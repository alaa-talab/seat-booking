import { Injectable, Logger } from '@nestjs/common';
import { env } from '../config';
import { Database } from '../db/database';
import { Releases } from '../releases/releases';
import { Offers } from '../waitlist/offers';

/**
 * There is no job queue. The work to do is visible in the tables:
 *   - a hold that is 'active' but past its time must expire (R4)
 *   - a seat that is 'releasing' must be offered to the waitlist or go back on sale (R7)
 * So a job cannot get lost, and "do the work" and "the work is done" are one transaction.
 * Any number of workers can run this at the same time.
 */
@Injectable()
export class Worker {
  private readonly log = new Logger('Worker');
  private stopping = false;
  private loop?: Promise<void>;

  constructor(
    private readonly db: Database,
    private readonly releases: Releases,
    private readonly offers: Offers,
  ) {}

  start() {
    this.loop = (async () => {
      while (!this.stopping) {
        let didWork = false;
        await this.attempt('round', async () => void (didWork = await this.runOnce()));
        if (!didWork) await new Promise((resolve) => setTimeout(resolve, env.workerPollMs()));
      }
    })();
  }

  /** Finishes the current round, then stops. */
  async stop() {
    this.stopping = true;
    await this.loop;
  }

  /** One round. Returns true if something was done. */
  async runOnce(): Promise<boolean> {
    let didWork = false;

    const { rows: overdue } = await this.db.query(
      `SELECT id FROM holds WHERE status = 'active' AND expires_at <= clock_timestamp()
       ORDER BY expires_at LIMIT 100`,
    );
    for (const { id } of overdue) {
      await this.attempt(`expire hold ${id}`, async () => {
        if (!(await this.releases.expire(id))) return; // another worker or a confirm was first
        didWork = true;
        this.log.log(`Hold ${id} expired`);
      });
    }

    for (const { eventId, section } of await this.offers.sectionsToServe()) {
      await this.attempt(`serve waitlist of ${eventId} ${section}`, async () => {
        if (await this.offers.serveSection(eventId, section)) didWork = true;
      });
    }
    return didWork;
  }

  /** One broken item must not stop the others. Its transaction was rolled back, so the next round tries again. */
  private async attempt(what: string, work: () => Promise<void>) {
    try {
      await work();
    } catch (error) {
      this.log.error(`Could not ${what}: ${error instanceof Error ? error.stack : error}`);
    }
  }
}
