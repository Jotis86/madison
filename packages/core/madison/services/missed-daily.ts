import { firstDailyKey, readSweepOrders } from '../repositories/sweep-orders';
import { findDailySince } from '../repositories/sweeps.repository';
import { accountClock, accountInstant, SCHEDULE_TIME_ZONE } from '../schedule';
import { lastDailyRun } from '../setup/next-runs';
import type { MadisonDb } from '../types';
import { isDailyFarAway } from './first-daily';

/**
 * Self-hosted: whether the daily check of the ad account was planned earlier today and did not start, because Madison was stopped at that
 * time. `startedAt`: the start of the scheduler. A time after it belongs to the schedule, also when the computer slept then. Today is the day
 * in the time zone of the schedule: after midnight the next planned one brings the report. Not when a daily check started today, whatever
 * became of it, and not when the next one comes soon. An ad account with no check from before the planned time was not there yet: its first
 * daily check is the one of `takeFirstDaily`.
 */
export async function isDailyMissed(
  db: MadisonDb,
  { workspaceId, customerId, now, startedAt }: { workspaceId: string; customerId: string; now: Date; startedAt: Date },
): Promise<boolean> {
  const planned = lastDailyRun(now);
  if (!planned || planned >= startedAt || !isDailyFarAway(now)) return false;
  const { date } = accountClock({ now, timeZone: SCHEDULE_TIME_ZONE });
  const today = accountInstant({ dateTime: `${date} 00:00:00`, timeZone: SCHEDULE_TIME_ZONE });
  if (planned < today) return false;
  const { ran, ever, known } = await findDailySince(db, { workspaceId, customerId, since: today, planned });
  if (ran || !known) return false;
  const note = (await readSweepOrders(db, workspaceId))[firstDailyKey(customerId)];
  // Its first daily check comes after an hourly one, or was started a moment ago and has no row yet.
  return note !== 'waits' && (note !== 'ordered' || ever);
}
