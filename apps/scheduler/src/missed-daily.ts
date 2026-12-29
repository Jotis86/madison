import { isDailyMissed } from '@madison/core/madison/services/missed-daily';
import { readModelState } from '@madison/core/madison/setup/model-state';
import type { ZernioApi } from '@madison/core/zernio-api/client';
import { agentOf, enabledAccounts, type RunLogger, type SchedulerRuntime, sweep } from './run-scheduled';

/**
 * Keeps the rounds of daily checks (of the schedule, and of a person) and the look for missed ones apart: no ad account gets a check of the
 * one and then a check of the other. Both sides read and write here with no wait in between, so neither can begin unseen.
 */
export function dailyTurns() {
  let rounds = 0;
  /** The ad accounts whose missed check runs now, or ran a moment ago in the same look. */
  const looked = new Set<string>();
  return {
    looked,
    /** Also between two ad accounts of the round. */
    roundIsOn: () => rounds > 0,
    /** Runs a round. It must leave out the ad accounts of `leaveOut`; the look starts no other one until the round has ended. */
    round: async <T>(work: (leaveOut: ReadonlySet<string>) => Promise<T>): Promise<T> => {
      rounds += 1;
      try {
        return await work(new Set(looked));
      } finally {
        rounds -= 1;
      }
    },
  };
}
export type DailyTurns = ReturnType<typeof dailyTurns>;

/**
 * After the start of a self-hosted Madison: runs the daily check of each ad account that was missed while it was stopped, one after the
 * other. False: ask again in a minute, because a round of daily checks is on, a check could not begin, or the agent service that writes the
 * reviews does not answer yet.
 */
export async function startMissedDailies({
  runtime,
  client,
  logger,
  startedAt,
  turns,
  now = () => new Date(),
}: {
  runtime: SchedulerRuntime;
  client: ZernioApi;
  logger: RunLogger;
  startedAt: Date;
  turns: DailyTurns;
  now?: () => Date;
}): Promise<boolean> {
  // Without one the check runs too, as the planned one does: it judges the alerts.
  const agent = agentOf(runtime.env, logger);
  let answers = agent === null;
  let all = true;
  try {
    for (const config of enabledAccounts()) {
      const { workspaceId, customerId } = config;
      try {
        // Asked right before each one: the one before can take minutes, and a person or an hourly check can start this one in that time.
        const at = now();
        const isMissed = () => runtime.withDb((db) => isDailyMissed(db, { workspaceId, customerId, now: at, startedAt }));
        if (!(await isMissed())) continue;
        if (!answers && agent) {
          answers = (await runtime.withDb((db) => readModelState(db, workspaceId, { agent }))) !== 'unknown';
          if (!answers) return false;
          // The agent service can take seconds to answer, and a round can begin and end in that time.
          if (!(await isMissed())) continue;
        }
        // From here to the call of `sweep` nothing waits: a round that begins later leaves this ad account out.
        if (turns.roundIsOn()) return false;
        turns.looked.add(customerId);
        logger.info('The daily check was missed while Madison was stopped: it starts now', { customerId });
        const [outcome] = await sweep({ runtime, client, kind: 'daily', trigger: 'cron', now: at, accounts: [config] });
        // It has no row, so it did not begin: the database did not answer, for example. `sweep` has logged why.
        if (outcome?.status === 'failed' && outcome.sweepId === null) {
          turns.looked.delete(customerId);
          all = false;
        }
      } catch (error) {
        all = false;
        logger.warn('Not known whether a daily check was missed', {
          customerId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return all;
  } finally {
    turns.looked.clear();
  }
}
