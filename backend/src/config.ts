/** Business rules in one place. Change a number here and every part of the system follows. */
export const RULES = {
  /** R4 */
  holdMinutes: 10,
  maxSeatsPerHold: 6,
  maxWaitlistSeats: 6,
  /** R8 */
  rateLimit: { maxRequests: 10, windowSeconds: 60 },
  /** R9 */
  idempotencyKeyHours: 24,
};

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

/** Where things are. Read lazily so that tests can set their own values. */
export const env = {
  databaseUrl: () => required('DATABASE_URL'),
  redisUrl: () => required('REDIS_URL'),
  port: () => Number(process.env.PORT ?? 3001),
  instance: () => process.env.INSTANCE ?? 'local',
  poolSize: () => Number(process.env.DB_POOL_SIZE ?? 20),
  workerPollMs: () => Number(process.env.WORKER_POLL_MS ?? 200),
};
