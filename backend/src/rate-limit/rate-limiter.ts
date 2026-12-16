import { randomUUID } from 'node:crypto';
import type Redis from 'ioredis';
import { RULES } from '../config';

/**
 * Sliding window log. Redis keeps one entry per accepted request of the last minute, with its time.
 * The script runs as one step inside Redis, so two APIs can never both take the last place.
 * It uses the clock of Redis, so the clocks of the API servers do not matter.
 *
 * Returns 0 when the request is accepted, otherwise the milliseconds until a place is free.
 */
const TAKE = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local max, window = tonumber(ARGV[1]), tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
if redis.call('ZSCORE', KEYS[1], ARGV[3]) then return 0 end
if redis.call('ZCARD', KEYS[1]) >= max then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return math.max(1, oldest[2] + window - now)
end
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return 0
`;

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export class RateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly limit = RULES.rateLimit,
  ) {}

  /**
   * @param requestName The same name inside one window counts once. An idempotency key is used as the name,
   * so a client that sends the same request twice does not pay twice.
   */
  async take(userId: string, requestName: string = randomUUID()): Promise<RateLimitResult> {
    const waitMs = (await this.redis.eval(
      TAKE, 1, `rate:hold:${userId}`, this.limit.maxRequests, this.limit.windowSeconds * 1000, requestName,
    )) as number;
    return waitMs === 0 ? { allowed: true } : { allowed: false, retryAfterSeconds: Math.ceil(waitMs / 1000) };
  }
}
