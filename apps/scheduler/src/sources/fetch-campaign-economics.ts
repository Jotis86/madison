import { z } from 'zod';
import type { CampaignDayEconomics, CampaignEconomics } from '@madison/core/madison/types';
import { TOO_MANY_CAMPAIGNS } from '@madison/core/madison/stored-errors';
import { ZernioApiError } from '@madison/core/zernio-api/client';
import { economicsRange } from './fetch-campaign-inventory';
import { OutOfTimeError } from '../time-limit';
import { NoResultsError } from './passing-reason';
import type { Source, SourceContext } from './types';

const analyticsSchema = z.object({
  campaign: z.object({ id: z.coerce.string(), name: z.string().nullable().optional() }),
  backfillPending: z.boolean().optional(),
  analytics: z.object({
    daily: z.array(
      z.object({
        date: z.string(),
        spend: z.coerce.number().default(0),
        impressions: z.coerce.number().default(0),
        clicks: z.coerce.number().default(0),
        conversions: z.coerce.number().default(0),
      }),
    ),
  }),
});

/** Each analytics call spends one live Google op (the route's impression share read) out of 15 a minute shared with the account's other tools. */
export const CALL_SPACING_MS = 5_000;
export const RATE_LIMIT_RETRY_MS = 60_000;

type Analytics = z.infer<typeof analyticsSchema>;

async function readCampaign(context: SourceContext, campaignId: string): Promise<Analytics | null> {
  const { fromDate, toDate } = economicsRange(context);
  const params = { platform: 'google', fromDate, toDate };
  const path = `/api/v1/ads/campaigns/${campaignId}/analytics`;
  try {
    return await context.client.get(path, params, analyticsSchema);
  } catch (error) {
    if (!(error instanceof ZernioApiError) || error.reason !== 'rate-limited') throw error;
    context.logger.warn('Campaign analytics rate limited, retrying once', { campaignId, retryInMs: RATE_LIMIT_RETRY_MS });
    await context.sleep(RATE_LIMIT_RETRY_MS);
    if (context.stop?.aborted) throw new OutOfTimeError();
    return context.client.get(path, params, analyticsSchema);
  }
}

/** Paced per-campaign analytics: the daily series feeds the campaign scorecards. */
export const fetchCampaignEconomics: Source<'campaign-economics'> = {
  key: 'campaign-economics',
  async fetch(context, soFar): Promise<CampaignEconomics> {
    const inventory = soFar['campaign-inventory'];
    if (!inventory) throw new Error('campaign inventory unavailable');
    const daily: CampaignDayEconomics[] = [];
    const failures: unknown[] = [];
    let read = 0;
    for (const [index, campaign] of inventory.entries()) {
      if (index > 0) await context.sleep(CALL_SPACING_MS);
      // The waits that are left alone say if all campaigns fit. When they do not, the time goes to the sources after this one.
      const waitsLeft = (inventory.length - 1 - index) * CALL_SPACING_MS;
      if (context.stop?.aborted || (context.slowReadsEnd && Date.now() + waitsLeft > context.slowReadsEnd.getTime()))
        throw new OutOfTimeError(index === 0 && !context.stop?.aborted ? TOO_MANY_CAMPAIGNS : undefined);
      const campaignId = campaign.platformCampaignId;
      let result: Analytics | null;
      try {
        result = await readCampaign(context, campaignId);
      } catch (error) {
        // A part of the campaigns would look like a fall in spend: with no time left, none counts.
        if (context.stop?.aborted) throw new OutOfTimeError();
        failures.push(error);
        context.logger.warn('Campaign analytics failed, campaign left out of this sweep', {
          campaignId,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      if (!result || result.backfillPending) {
        context.logger.info('Campaign analytics backfill pending, campaign left out of this sweep', { campaignId });
        continue;
      }
      read += 1;
      const campaignName = result.campaign.name ?? campaign.name;
      for (const day of result.analytics.daily) {
        daily.push({
          campaignId,
          campaignName,
          date: day.date.slice(0, 10),
          spend: day.spend,
          impressions: day.impressions,
          clicks: day.clicks,
          conversions: day.conversions,
        });
      }
    }
    // Results that are still on their way are no failure, but they do not make up for the ones that failed.
    if (read === 0 && failures.length > 0) throw new NoResultsError(failures);
    return { daily, leftOut: inventory.length - read };
  },
};
