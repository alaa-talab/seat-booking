import { Controller, Get, Inject } from '@nestjs/common';
import type Redis from 'ioredis';
import { Database } from '../db/database';
import { REDIS } from '../redis';

/** No X-User-Id here: health checks of Docker and nginx cannot send one. */
@Controller('health')
export class HealthController {
  constructor(
    private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get()
  async health() {
    const state = (check: Promise<unknown>) => check.then(() => 'up', () => 'down');
    const [database, redis] = await Promise.all([state(this.db.query('SELECT 1')), state(this.redis.ping())]);
    return { status: database === 'up' && redis === 'up' ? 'ok' : 'degraded', database, redis };
  }
}
