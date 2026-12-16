import { Module } from '@nestjs/common';
import type Redis from 'ioredis';
import { env } from './config';
import { CoreModule } from './core.module';
import { EventsController } from './events/events.controller';
import { HealthController } from './health/health.controller';
import { HoldsController } from './holds/holds.controller';
import { HoldsService } from './holds/holds.service';
import { Idempotency } from './idempotency/idempotency';
import { MeController } from './me/me.controller';
import { RateLimiter } from './rate-limit/rate-limiter';
import { REDIS, connectRedis } from './redis';
import { WaitlistController } from './waitlist/waitlist.controller';
import { WaitlistService } from './waitlist/waitlist.service';

@Module({
  imports: [CoreModule],
  controllers: [EventsController, HoldsController, WaitlistController, MeController, HealthController],
  providers: [
    { provide: REDIS, useFactory: () => connectRedis(env.redisUrl()) },
    { provide: RateLimiter, useFactory: (redis: Redis) => new RateLimiter(redis), inject: [REDIS] },
    HoldsService,
    Idempotency,
    WaitlistService,
  ],
})
export class ApiModule {}
