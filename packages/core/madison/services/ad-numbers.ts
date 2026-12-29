import { z } from 'zod';
import type { ZernioApi } from '../../zernio-api/client';
import type { MadisonConfig, MadisonPlatform } from '../config';
import { hadGoodHourly } from '../repositories/sweeps.repository';
import { accountClock, economicsDays } from '../schedule';
import type { MadisonDb } from '../types';

const listSchema = z.object({ campaigns: z.array(z.unknown()) });

/**
 * Whether a daily check of the ad account can have numbers now. Google's come from Zernio's own copy: after a new connection its list is
 * empty until Zernio has read the ad account, with no word about it. Meta's come from Meta itself. The same list as the daily check reads
 * (apps/scheduler/src/sources/fetch-campaign-inventory.ts), one campaign of it.
 */
export async function hasAdNumbers({
  client,
  config,
  now,
  stop,
}: {
  client: ZernioApi;
  config: MadisonConfig;
  now: Date;
  /** For a person who waits: ends the look before the time limit of the client. */
  stop?: AbortSignal;
}): Promise<boolean> {
  if (config.platform !== 'google') return true;
  const { fromDate, toDate } = economicsDays({
    today: accountClock({ now, timeZone: config.timeZone }).date,
    lagDays: config.conversionLagDays,
    weeks: config.baselineWeeks,
  });
  const { campaigns } = await client.request({
    method: 'GET',
    path: '/api/v1/ads/campaigns',
    query: { accountId: config.socialAccountId, platform: 'google', hasDelivery: 'true', fromDate, toDate, limit: '1', page: '1' },
    schema: listSchema,
    ...(stop && { stop }),
  });
  return campaigns.length > 0;
}

/** Long enough for the early daily check, and over before the planned one of the next morning in most cases. */
const CAN_GROW_FOR_MS = 12 * 3_600_000;

/**
 * Whether campaigns and days of the ad account can still be missing: a Google one in its first hours in Madison. Zernio does not say when it has
 * read all of a new ad account, and its list of campaigns can be a part of it.
 */
export const canNumbersGrow = async (
  db: MadisonDb,
  { workspaceId, customerId, platform, now }: { workspaceId: string; customerId: string; platform: MadisonPlatform; now: Date },
): Promise<boolean> =>
  platform === 'google' && !(await hadGoodHourly(db, { workspaceId, customerId, before: new Date(now.getTime() - CAN_GROW_FOR_MS) }));
