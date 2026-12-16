/**
 * For test T3 only. When CRASH_POINT names this place, the process kills itself here, like a power cut:
 * no cleanup, no ROLLBACK, no chance to finish. Without CRASH_POINT this does nothing.
 */
export function crashPoint(name: string): void {
  if (process.env.CRASH_POINT !== name) return;
  require('node:fs').writeSync(1, `CRASH at ${name}\n`);
  process.kill(process.pid, 'SIGKILL');
}
