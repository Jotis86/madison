import { z } from 'zod';
import { META_LEAD_TIERS, sumLeads } from '@madison/core/ads/meta-leads';
import type { MadisonConfig } from '@madison/core/madison/config';
import { shiftDate } from '@madison/core/madison/schedule';
import { isTooMuchData } from '@madison/core/madison/stored-errors';
import type { MissingDays } from '@madison/core/madison/types';
import { ZernioApiError } from '@madison/core/zernio-api/client';
import { OutOfTimeError } from '../../time-limit';
import type { SourceContext } from '../types';

/** Meta answers every metric as a string: `"3.42"`. */
const metaNumber = z.coerce.number().catch(0).default(0);

const actionSchema = z.object({ action_type: z.string(), value: metaNumber });

const insightRowSchema = z.object({
  campaign_id: z.coerce.string(),
  campaign_name: z.string().nullable().optional(),
  spend: metaNumber,
  impressions: metaNumber,
  clicks: metaNumber,
  actions: z.array(actionSchema).nullable().optional(),
  date_start: z.string(),
  date_stop: z.string().optional(),
});
export type InsightRow = z.infer<typeof insightRowSchema>;

const pageSchema = z.object({
  data: z.array(insightRowSchema),
  paging: z.object({ after: z.string().nullable().optional() }).nullable().optional(),
});

const PAGE_SIZE = 500;
/** A range with more pages than this is too big as well: it is read in smaller ones. */
const MAX_PAGES = 20;
/** For one check, the refused ones too. Enough to read nine weeks day by day. */
export const MAX_CALLS = 80;
/**
 * Between the starts of two calls: at most 8 in a minute. The hosted queue runs three checks at a time, so three ad accounts of one workspace
 * make 24, and two next to a Google check (13) make 29: half of the 60 that Zernio gives a small workspace, which its chats use too.
 */
export const CALL_SPACING_MS = 7_500;
/** No call after this, where the check itself has no end (`slowReadsEnd`): the sources after this one still come. */
const READ_FOR_MS = 10 * 60_000;

/** Zernio ends a query after 25 to 30 seconds. An error that comes sooner has another cause. */
const LONG_CALL_MS = 20_000;

/**
 * The query ran until something between Meta and Madison ended it. Zernio's own answer for that is a 503 with its reason (`isTooMuchData`), but
 * when the servers in front of it are first, it is a 502 or a 504 without one, or the connection is cut. Fewer days can be ready in time.
 */
const isCutOff = (error: unknown, tookMs: number): boolean =>
  tookMs >= LONG_CALL_MS &&
  error instanceof ZernioApiError &&
  (error.reason === 'network' ||
    error.reason === 'timeout' ||
    (error.reason === 'http' && (error.details.status === 502 || error.details.status === 504)));

const daysIn = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;

/** No call, or no time, is left for this read. */
class NothingLeftError extends OutOfTimeError {}

/** The calls of one read: one after the other, with the space between them, and none after the last call or the last moment. */
function pacedCalls(context: SourceContext) {
  const endsAt = context.slowReadsEnd?.getTime() ?? Date.now() + READ_FOR_MS;
  let calls = 0;
  let last = 0;
  return async <T>(call: () => Promise<T>): Promise<T> => {
    if (calls > 0) await context.sleep(Math.max(0, last + CALL_SPACING_MS - Date.now()));
    const left = endsAt - Date.now();
    if (calls >= MAX_CALLS || left <= 0 || context.stop?.aborted) throw new NothingLeftError();
    calls += 1;
    last = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new NothingLeftError()), left);
    });
    return Promise.race([call(), late]).finally(() => clearTimeout(timer));
  };
}

export interface Insights {
  /** One for each campaign and day. */
  rows: InsightRow[];
  /** The oldest days, where not all could be read. */
  missing?: MissingDays;
  /** How many days one query could have, where it could not have all of them. */
  partDays?: number;
}

/**
 * The daily insights of each campaign of the Meta ad account over `fromDate`..`toDate`. When the days are too much for one query, they are
 * read in smaller ranges, from the newest day back, each half as long as the one that was refused. A row is one campaign on one day, so the
 * ranges together have the same rows as one answer. `neededFrom`: without the days from here on it throws, else it names the ones that are
 * missing. `startDays`: how many days the first query has.
 */
export async function fetchInsights({
  context,
  fields,
  fromDate,
  toDate,
  neededFrom,
  startDays,
}: {
  context: SourceContext;
  fields: string[];
  fromDate: string;
  toDate: string;
  neededFrom: string;
  startDays?: number;
}): Promise<Insights> {
  const { config } = context;
  const paced = pacedCalls(context);
  /** The last error that said that it is too much. */
  let refusal: unknown;
  /** Null: too much for one query. */
  const readRange = async (from: string, to: string): Promise<InsightRow[] | null> => {
    const found: InsightRow[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const cursor = after;
      let startedAt = Date.now();
      const result = await paced(() => {
        startedAt = Date.now();
        return context.client.get(
          '/api/v1/ads/insights',
          {
            accountId: config.socialAccountId,
            adAccountId: config.customerId,
            objectId: config.customerId,
            level: 'campaign',
            fields: ['campaign_id', 'campaign_name', ...fields].join(','),
            fromDate: from,
            toDate: to,
            timeIncrement: '1',
            limit: String(PAGE_SIZE),
            after: cursor,
          },
          pageSchema,
        );
      }).catch((error: unknown) => {
        if (!isTooMuchData(error) && !isCutOff(error, Date.now() - startedAt)) throw error;
        refusal = error;
        return null;
      });
      if (!result) return null;
      found.push(...result.data);
      after = result.paging?.after ?? undefined;
      if (!after) return found;
    }
    return null;
  };

  const allDays = daysIn(fromDate, toDate);
  let rows: InsightRow[] = [];
  let days = Math.min(startDays ?? allDays, allDays);
  /** The newest day that is not read yet. */
  let to = toDate;
  while (to >= fromDate) {
    const from = [shiftDate(to, 1 - days), fromDate].sort()[1]!;
    let found: InsightRow[] | null;
    try {
      found = await readRange(from, to);
    } catch (error) {
      // What was read stays, when the days that count are there. After a rate limit nothing more is asked of Zernio.
      if (to < neededFrom && !(error instanceof ZernioApiError && error.reason === 'rate-limited')) {
        context.logger.warn('Meta insights not read to the end: the oldest days are missing', {
          fromDate,
          toDate: to,
          error: error instanceof Error ? error.message : String(error),
        });
        break;
      } else throw error instanceof NothingLeftError && refusal ? refusal : error;
    }
    if (found) {
      // The older range goes in front: the days stay in the order of one answer.
      rows = [...found, ...rows];
      to = shiftDate(from, -1);
      continue;
    }
    const refused = daysIn(from, to);
    if (refused === 1) {
      if (to < neededFrom) break;
      throw refusal ?? new Error('one day of Meta insights has more pages than one check reads');
    }
    days = Math.ceil(refused / 2);
    context.logger.info('The Meta numbers are too much for one query: Madison asks for fewer days', { refused, days });
  }
  return {
    rows,
    ...(to >= fromDate && { missing: { from: fromDate, to } }),
    ...(days < allDays && { partDays: days }),
  };
}

/** The account's conversions in a row: its `leadActions`, else Meta's standard leads, each counted once across Meta's duplicate keys. */
export function leadsOf(row: Pick<InsightRow, 'actions'>, { leadActions }: Pick<MadisonConfig, 'leadActions'>): number {
  const actions = Object.fromEntries((row.actions ?? []).map((action) => [action.action_type, action.value]));
  return sumLeads(actions, leadActions ?? META_LEAD_TIERS);
}
