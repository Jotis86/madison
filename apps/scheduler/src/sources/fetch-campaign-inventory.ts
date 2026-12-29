import { z } from 'zod';
import { economicsDays } from '@madison/core/madison/schedule';
import type { CampaignInventoryRow } from '@madison/core/madison/types';
import type { Source, SourceContext } from './types';

const pageSchema = z.object({
  campaigns: z.array(
    z.object({
      platformCampaignId: z.coerce.string(),
      campaignName: z.string().nullable().optional(),
      status: z.string().default('unknown'),
      advertisingChannelType: z.string().nullable().optional(),
      metrics: z.object({ spend: z.coerce.number().default(0) }).optional(),
    }),
  ),
  pagination: z.object({ page: z.number(), pages: z.number() }),
});

const PAGE_SIZE = 100;
const MAX_PAGES = 10;

/** The days that a daily check reads (core's `economicsDays`). */
export const economicsRange = ({ clock, config }: SourceContext): { fromDate: string; toDate: string } =>
  economicsDays({ today: clock.date, lagDays: config.conversionLagDays, weeks: config.baselineWeeks });

/** Stored campaigns that delivered in the economics window (no live ops): the list the paced analytics reads walk. */
export const fetchCampaignInventory: Source<'campaign-inventory'> = {
  key: 'campaign-inventory',
  async fetch(context): Promise<CampaignInventoryRow[]> {
    const { fromDate, toDate } = economicsRange(context);
    const rows: CampaignInventoryRow[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const result = await context.client.get(
        '/api/v1/ads/campaigns',
        {
          accountId: context.config.socialAccountId,
          platform: 'google',
          hasDelivery: 'true',
          fromDate,
          toDate,
          limit: String(PAGE_SIZE),
          page: String(page),
        },
        pageSchema,
      );
      for (const campaign of result.campaigns) {
        rows.push({
          platformCampaignId: campaign.platformCampaignId,
          name: campaign.campaignName ?? null,
          status: campaign.status,
          channelType: campaign.advertisingChannelType ?? null,
          spendInWindow: campaign.metrics?.spend ?? 0,
        });
      }
      if (page >= result.pagination.pages) break;
    }
    return rows;
  },
};
