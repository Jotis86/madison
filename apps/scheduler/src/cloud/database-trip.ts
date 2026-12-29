import type { Pool } from 'pg';
import { getDb } from '@madison/core/db/client';
import type { RunLogger } from '../run-scheduled';

/** The work that asks: the cron of the routines, the hourly cron, or one message of the ad account checks. */
export type TripRun = 'minute' | 'hour' | 'check';

/** An answer that takes longer gives no line, and the work goes on without it. */
const LIMIT_MS = 1_000;

/**
 * Logs how long one empty question to the database takes, in the database scope of a run. Call it one time, after the run had its first
 * answer: it asks on the connection that the run has open and idle, so the time has no opening of a connection in it, and none is opened for
 * it. Hyperdrive's cache is off (scripts/cloud/hyperdrive.mjs), so the question goes to the database. The clock of a Worker moves only with
 * input and output, in whole ms: it tells a near database from a far one, and not one ms from two. It never throws, and a failure gives no line.
 */
export async function logDatabaseTrip(run: TripRun, logger: Pick<RunLogger, 'info'>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const pool = (getDb() as unknown as { $client: Pool }).$client;
    if (!(pool.idleCount > 0)) return;
    const asked = Date.now();
    const answer = await Promise.race([
      // An error that comes after the limit is caught by the race too.
      pool.query('select 1'),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), LIMIT_MS);
      }),
    ]);
    if (answer) logger.info('Trip to the database', { run, ms: Date.now() - asked });
  } catch {
    // The work of the run goes on, and there is no line.
  } finally {
    clearTimeout(timer);
  }
}
