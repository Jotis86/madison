import { economicsWindow, shiftDate } from '@madison/core/madison/schedule';
import type { CampaignDayEconomics, CampaignEconomics } from '@madison/core/madison/types';
import { economicsRange } from '../fetch-campaign-inventory';
import type { Source, SourceContext } from '../types';
import { fetchInsights, leadsOf } from './insights';

/**
 * How many days the first query asks for: two times as many as Meta answered in one query at the last check. A large ad account pays one
 * refused query for it. Zernio says the same words when Meta is down for a moment, and then the ad account is back at one query within days.
 */
async function startDaysOf(context: SourceContext): Promise<number | undefined> {
  const last = await context.readPartDays?.();
  return last ? last * 2 : undefined;
}

/**
 * Meta's daily rows per campaign over the same window as Google's: spend, clicks and the account's conversions (`leadsOf`). The week that the
 * scorecards and the report count must be whole. Older days that Meta did not send are named (`missing`).
 */
export const fetchMetaCampaignEconomics: Source<'campaign-economics'> = {
  key: 'campaign-economics',
  async fetch(context): Promise<CampaignEconomics> {
    const { config, clock } = context;
    const { scoredDate } = economicsWindow({ today: clock.date, lagDays: config.conversionLagDays, weeks: config.baselineWeeks });
    const { rows, missing, partDays } = await fetchInsights({
      context,
      fields: ['spend', 'impressions', 'clicks', 'actions'],
      ...economicsRange(context),
      neededFrom: shiftDate(scoredDate, -6),
      startDays: await startDaysOf(context),
    });
    const daily = rows.map((row): CampaignDayEconomics => ({
      campaignId: row.campaign_id,
      campaignName: row.campaign_name ?? null,
      date: row.date_start,
      spend: row.spend,
      impressions: row.impressions,
      clicks: row.clicks,
      conversions: leadsOf(row, config),
    }));
    return { daily, leftOut: 0, ...(missing && { missing }), ...(partDays && { partDays }) };
  },
};
