import { dropSweepOrders, earlyOrder, orderKey, takeSweepOrder } from '@madison/core/madison/repositories/sweep-orders';
import { hasAdNumbers } from '@madison/core/madison/services/ad-numbers';
import { takeFirstDaily } from '@madison/core/madison/services/first-daily';
import type { MadisonConfig } from '@madison/core/madison/config';
import { readModelState } from '@madison/core/madison/setup/model-state';
import type { ZernioApi } from '@madison/core/zernio-api/client';
import { agentOf, enabledAccounts, isShadow, type RunLogger, type SchedulerRuntime, sweep } from './run-scheduled';

/**
 * After the hourly checks of a self-hosted Madison: starts the first daily check of each new ad account, once, when it may start now. In the
 * cloud the consumer of the queue does this (cloud/consume.ts). It never fails: the next hourly check asks again.
 */
export async function startFirstDailies({
  runtime,
  client,
  logger,
  now = new Date(),
}: {
  runtime: SchedulerRuntime;
  client: ZernioApi;
  logger: RunLogger;
  now?: Date;
}): Promise<void> {
  // Without the agent service nobody writes a report: the planned check is early enough.
  const agent = isShadow(runtime.env) ? null : agentOf(runtime.env, logger);
  if (!agent) return;
  const accounts: MadisonConfig[] = [];
  const hour = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000).toISOString();
  /** The ad accounts take turns: until its own check has begun, the page says that the one of the next ad account is on its way. */
  const write = (config: MadisonConfig, order: (key: { workspaceId: string; customerId: string }) => Promise<unknown>) =>
    order(config).catch((error: unknown) =>
      logger.warn('The page does not know of the first daily check', {
        customerId: config.customerId,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  for (const config of enabledAccounts()) {
    const { workspaceId, customerId } = config;
    try {
      const starts = await runtime.withDb((db) =>
        takeFirstDaily(db, {
          workspaceId,
          customerId,
          now,
          mayStart: async () => (await readModelState(db, workspaceId, { agent })) === 'ready',
          hasNumbers: () => hasAdNumbers({ client, config, now }),
        }),
      );
      if (!starts) continue;
      accounts.push(config);
      await write(config, () =>
        runtime.withDb((db) => takeSweepOrder(db, { workspaceId, key: orderKey('daily', customerId), order: earlyOrder(hour) })),
      );
    } catch (error) {
      logger.warn('The first daily check did not start: the next hourly check asks again', {
        customerId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (accounts.length === 0) return;
  logger.info('The first daily check of the ad account starts now', { accounts: accounts.length });
  try {
    await sweep({ runtime, client, kind: 'daily', trigger: 'cron', now, accounts });
  } finally {
    // One that did not begin waits no more.
    for (const config of accounts)
      await write(config, ({ workspaceId, customerId }) =>
        runtime.withDb((db) => dropSweepOrders(db, { workspaceId, customerId, kinds: ['daily'], hour })),
      );
  }
}
