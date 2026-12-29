import { addSweepOrder, firstDailyKey, moveSweepOrder, readSweepOrders } from '../repositories/sweep-orders';
import { findFirstSweeps } from '../repositories/sweeps.repository';
import { nextRunsNow } from '../setup/next-runs';
import { wasSetupDone } from '../setup/setup-done';
import type { MadisonDb } from '../types';

// The first daily check of a new ad account starts when its first hourly check ended well, and not up to a day later: with it comes the
// first report. One time only: `madison_state` keeps a note for each ad account. `waits`: its first good hourly check was seen, and
// something is still missing. `ordered`: the check was started, whatever became of it. `passed`: the planned one is the first, or the
// ad account is not new.

/** A daily check that is planned within this time comes soon enough: Madison starts none before it. */
const DAILY_COMES_SOON_MS = 3 * 3_600_000;
/** An ad account is new for this long after its first good hourly check: the look after that check can fail, and the next hour's sees it. */
const NEW_FOR_MS = 3 * 3_600_000;

/** Whether the next planned daily check is too far away to wait for it. Null: the daily checks are off, and Madison starts none. */
export function isDailyFarAway(now: Date): boolean | null {
  const { daily } = nextRunsNow(now);
  return daily === null ? null : Date.parse(daily) - now.getTime() > DAILY_COMES_SOON_MS;
}

/**
 * Whether the first daily check of the ad account is to start now. True for one caller only, which must start it. Asked after each hourly
 * check. An ad account with no note is new while its first good hourly check is less than three hours old and no daily check ran. An older
 * one never gets an early check, and its note ends the reads here.
 * `mayStart`: whether the check could end in a report, with a model that writes it. `hasNumbers`: whether there is something to report
 * (ad-numbers.ts). Without one of them, after an error of one, and before the end of the set-up, the next hourly check asks again.
 */
export async function takeFirstDaily(
  db: MadisonDb,
  {
    workspaceId,
    customerId,
    now,
    mayStart,
    hasNumbers,
  }: { workspaceId: string; customerId: string; now: Date; mayStart: () => Promise<boolean>; hasNumbers: () => Promise<boolean> },
): Promise<boolean> {
  const key = firstDailyKey(customerId);
  const note = (await readSweepOrders(db, workspaceId))[key];
  if (note !== undefined && note !== 'waits') return false;
  const { firstGood, endedWell, daily } = await findFirstSweeps(db, { workspaceId, customerId });
  if (note === undefined) {
    if (!firstGood) return false;
    const isNew = !daily && now.getTime() - firstGood.getTime() < NEW_FOR_MS;
    // Before the look at the set-up below: a person who ends it at this moment finds the note.
    await addSweepOrder(db, { workspaceId, key, order: isNew ? 'waits' : 'passed' });
    if (!isNew) return false;
  }
  const pass = async () => {
    await moveSweepOrder(db, { workspaceId, key, from: 'waits', to: 'passed' });
    return false;
  };
  if (daily) return pass();
  if (!endedWell || !(await wasSetupDone(db, workspaceId))) return false;
  if (!isDailyFarAway(now)) return pass();
  if (!(await mayStart()) || !(await hasNumbers())) return false;
  return moveSweepOrder(db, { workspaceId, key, from: 'waits', to: 'ordered' });
}
