import { beforeEach, describe, expect, it, vi } from 'vitest';
import { madisonAccount } from '@madison/core/madison/config';
import { accountClock } from '@madison/core/madison/schedule';
import { ZernioApiError } from '@madison/core/zernio-api/client';
import type { SourceContext } from '../types';
import { fetchSources } from '../index';
import { fetchMetaCampaigns } from './fetch-meta-campaigns';
import { fetchMetaChangeEvents } from './fetch-meta-change-events';
import { fetchMetaCampaignEconomics } from './fetch-meta-daily';
import { CALL_SPACING_MS, MAX_CALLS } from './insights';
import { ACTIVITY, INSIGHTS_DAILY, LIVE_AD_SETS, LIVE_CAMPAIGNS } from './fixtures';

const META = madisonAccount('act_1234567890');
const NOW = new Date('2026-10-30T11:27:00Z');
const get = vi.fn();
/** Parses what the mock answers the way the real client does. */
const client: SourceContext['client'] = { get: async (path, params, schema) => schema.parse(await get(path, params, schema)) };
const context = (overrides: Partial<SourceContext> = {}): SourceContext => ({
  kind: 'hourly',
  client,
  config: META,
  now: NOW,
  clock: accountClock({ now: NOW, timeZone: META.timeZone }),
  logger: { info: vi.fn(), warn: vi.fn() },
  sleep: async () => {},
  changeEventCursor: null,
  readOwnRuleIds: async () => ({}),
  unfollowedRuleIds: new Set(),
  ...overrides,
});
const PROSPECTING = '100000000000001000';

beforeEach(() => {
  vi.resetAllMocks();
});

describe('Meta campaigns', () => {
  it('reads the live campaigns as snapshots: configured status in Google words, effective status, daily budget in micros', async () => {
    get.mockResolvedValueOnce(LIVE_CAMPAIGNS);
    const { campaigns, timeZone } = await fetchMetaCampaigns.fetch(context(), {});
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(
      '/api/v1/ads/accounts/live',
      { accountId: '65f000000000000000000a02', adAccountId: 'act_1234567890', level: 'campaign' },
      expect.anything(),
    );
    expect(timeZone).toBeNull();
    expect(campaigns).toHaveLength(6);
    expect(campaigns[0]).toEqual({
      id: PROSPECTING,
      name: 'Prospecting A',
      status: 'ENABLED',
      servingStatus: null,
      primaryStatus: 'ACTIVE',
      primaryStatusReasons: [],
      budgetMicros: 100_000_000,
      budgetId: null,
      biddingStrategyType: 'LOWEST_COST_WITHOUT_CAP',
      channelType: null,
    });
    expect(campaigns[1]).toMatchObject({ status: 'PAUSED', primaryStatus: 'PAUSED', budgetMicros: 120_000_000 });
  });

  it('sums the active ad sets of a campaign that keeps its budget on them', async () => {
    const abo = { ...LIVE_CAMPAIGNS, campaigns: [{ ...LIVE_CAMPAIGNS.campaigns[0], dailyBudget: null, budget: null }] };
    const adSets = {
      ...LIVE_AD_SETS,
      adSets: [
        { ...LIVE_AD_SETS.adSets[0], dailyBudget: 40 },
        { ...LIVE_AD_SETS.adSets[0], platformAdSetId: 'second', dailyBudget: 35 },
        { ...LIVE_AD_SETS.adSets[0], platformAdSetId: 'paused', configuredStatus: 'PAUSED', dailyBudget: 500 },
      ],
    };
    get.mockResolvedValueOnce(abo).mockResolvedValueOnce(adSets);
    const { campaigns } = await fetchMetaCampaigns.fetch(context(), {});
    expect(get).toHaveBeenLastCalledWith('/api/v1/ads/accounts/live', expect.objectContaining({ level: 'adSet' }), expect.anything());
    expect(campaigns[0].budgetMicros).toBe(75_000_000);
  });
});

describe('Meta daily insights', () => {
  it('counts signups once across Meta duplicate keys as the conversions of each campaign-day', async () => {
    get.mockResolvedValueOnce(INSIGHTS_DAILY);
    const signups = { ...META, leadActions: [['complete_registration']] };
    const economics = await fetchMetaCampaignEconomics.fetch(context({ kind: 'daily', config: signups }), {});
    expect(get.mock.calls[0][1]).toMatchObject({
      fromDate: '2026-08-28',
      toDate: '2026-10-29',
      timeIncrement: '1',
      fields: 'campaign_id,campaign_name,spend,impressions,clicks,actions',
    });
    expect(economics.daily[0]).toEqual({
      campaignId: PROSPECTING,
      campaignName: 'Prospecting A',
      date: '2026-10-25',
      spend: 100.25,
      impressions: expect.any(Number),
      clicks: expect.any(Number),
      conversions: 11,
    });
    expect(economics.daily.map((day) => day.conversions)).toEqual([11, 12, 13, 14, 15]);
  });

  it("counts Meta's standard leads for an account whose settings name no lead actions", async () => {
    get.mockResolvedValueOnce(INSIGHTS_DAILY);
    const { leadActions: _, ...standard } = META;
    const economics = await fetchMetaCampaignEconomics.fetch(context({ kind: 'daily', config: standard }), {});
    expect(economics.daily.map((day) => day.conversions)).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('Meta daily insights of a large ad account', () => {
  const REFUSED = new ZernioApiError(
    'GET /api/v1/ads/insights: 422 Meta refused this insights query as too much data. Narrow the date range, level, breakdowns or limit, or run it as an async report',
    'http',
    { status: 422, code: 'query_too_large' },
  );
  /** The other real answer: no code that says it. */
  const NOT_COMPLETED = new ZernioApiError(
    'GET /api/v1/ads/insights: 503 Meta could not complete this insights query. Narrow the date range, level, breakdowns or limit, or run it as an async report',
    'http',
    { status: 503, code: 'platform_error' },
  );
  const FIRST = '2026-08-28';
  const LAST = '2026-10-29';
  const CAMPAIGNS = ['1', '2', '3'];
  const daysOf = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  const isoDay = (from: string, index: number) => new Date(Date.parse(from) + index * 86_400_000).toISOString().slice(0, 10);
  type Query = { fromDate: string; toDate: string; after?: string };
  /** Every campaign on every day, with other numbers each: a row that is lost, doubled or summed shows. */
  const rowsOf = (from: string, to: string) =>
    Array.from({ length: daysOf(from, to) }, (_, index) => isoDay(from, index)).flatMap((date) =>
      CAMPAIGNS.map((id) => ({
        campaign_id: id,
        campaign_name: `Campaign ${id}`,
        spend: `${(Date.parse(date) / 86_400_000) % 97}.${id}5`,
        impressions: `${1000 + Number(id)}`,
        clicks: `${10 + Number(id)}`,
        actions: [{ action_type: 'lead', value: id }],
        date_start: date,
        date_stop: date,
      })),
    );
  const PAGE = 20;
  /** Meta, which answers a query of `most` days or fewer, in pages. */
  const answers =
    (most: number, refusal: (query: Query) => Error = () => REFUSED) =>
    async (_path: string, query: Query) => {
      if (daysOf(query.fromDate, query.toDate) > most) throw refusal(query);
      const all = rowsOf(query.fromDate, query.toDate);
      const start = Number(query.after ?? 0);
      return { data: all.slice(start, start + PAGE), paging: { after: start + PAGE < all.length ? String(start + PAGE) : null } };
    };
  const asked = () => get.mock.calls.map(([, { fromDate, toDate }]) => daysOf(fromDate, toDate));
  const read = (overrides: Partial<SourceContext> = {}) => fetchMetaCampaignEconomics.fetch(context({ kind: 'daily', ...overrides }), {});
  /** One answer with all days. */
  const answersAll = () => {
    get.mockReset().mockImplementation(answers(63));
    return read();
  };
  const inOrder = <T extends { campaignId: string; date: string }>(rows: T[]) =>
    [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.campaignId.localeCompare(b.campaignId));

  it.each([
    ['refuses it as too much data', () => REFUSED],
    ['could not complete it', () => NOT_COMPLETED],
    ['answers now the one, now the other', ({ fromDate }: Query) => (fromDate === FIRST ? REFUSED : NOT_COMPLETED)],
  ])('has the same rows as one big answer when Meta %s', async (_, refusal) => {
    get.mockImplementation(answers(63));
    const whole = await read();
    expect(whole).not.toHaveProperty('partDays');
    expect(whole.daily).toHaveLength(63 * CAMPAIGNS.length);
    get.mockClear().mockImplementation(answers(9, refusal));
    const joined = await read();
    expect(inOrder(joined.daily)).toEqual(inOrder(whole.daily));
    expect(joined).not.toHaveProperty('missing');
    expect(joined.partDays).toBe(8);
    expect([...new Set(asked())]).toEqual([63, 32, 16, 8, 7]);
  });

  it('starts with two times the size that worked at the last check, which costs a large ad account one refused query', async () => {
    get.mockImplementation(answers(9));
    expect(await read({ readPartDays: async () => 8 })).toMatchObject({ partDays: 8 });
    expect(asked().slice(0, 3)).toEqual([16, 8, 8]);
  });

  it('is back at one query within a week after a morning on which Meta was down for a moment', async () => {
    const down = 6;
    get.mockImplementation(async (path: string, query: Query) => {
      if (get.mock.calls.length <= down) throw NOT_COMPLETED;
      return answers(63)(path, query);
    });
    let { partDays } = await read();
    expect(partDays).toBe(1);
    const first: number[] = [];
    for (let day = 2; partDays; day++) {
      expect(day).toBeLessThanOrEqual(7);
      get.mockReset().mockImplementation(answers(63));
      const last = partDays;
      ({ partDays } = await read({ readPartDays: async () => last }));
      first.push(asked()[0]!);
    }
    expect(first).toEqual([2, 4, 8, 16, 32, 63]);
  });

  it('has the days in the order of one answer, so the newest name of a campaign counts', async () => {
    get.mockImplementation(answers(9));
    const dates = (await read()).daily.map(({ date }) => date);
    expect(dates).toEqual([...dates].sort());
  });

  it('leaves the space between two calls that the limit of the login needs', async () => {
    get.mockImplementation(answers(9));
    const sleep = vi.fn(async (_ms: number) => {});
    await read({ sleep });
    expect(sleep).toHaveBeenCalledTimes(get.mock.calls.length - 1);
    for (const [ms] of sleep.mock.calls) expect(ms).toBeGreaterThan(CALL_SPACING_MS - 1000);
    // Three checks at a time, or two next to the 13 of a Google check: never more than 30 in a minute.
    const inOneMinute = Math.ceil(60_000 / CALL_SPACING_MS);
    expect(Math.max(3 * inOneMinute, 2 * inOneMinute + 13)).toBeLessThanOrEqual(30);
  });

  it('names the oldest days when one check has no more calls, and keeps the ones that it read', async () => {
    // Two pages for each day.
    get.mockImplementation(async (_path: string, query: Query) => {
      if (query.fromDate !== query.toDate) throw REFUSED;
      return {
        data: rowsOf(query.fromDate, query.toDate).slice(...(query.after ? [2] : [0, 2])),
        paging: { after: query.after ? null : 'more' },
      };
    });
    const { daily, missing, partDays } = await read();
    expect(get).toHaveBeenCalledTimes(MAX_CALLS);
    expect(missing).toEqual({ from: FIRST, to: '2026-09-22' });
    expect(partDays).toBe(1);
    // No day by halves: a day of which only one page was read is missing.
    expect(inOrder(daily).map(({ date, campaignId }) => `${date} ${campaignId}`)).toEqual(
      rowsOf('2026-09-23', LAST).map(({ date_start, campaign_id }) => `${date_start} ${campaign_id}`),
    );
  });

  it('names the days from the first one that is too much by itself', async () => {
    get.mockImplementation(async (path: string, query: Query) => {
      if (query.fromDate <= '2026-10-01' && query.toDate >= '2026-10-01') throw REFUSED;
      return answers(63)(path, query);
    });
    expect((await read()).missing).toEqual({ from: FIRST, to: '2026-10-01' });
  });

  it('fails when the week of the report is not whole: Meta gives no single day', async () => {
    get.mockRejectedValue(NOT_COMPLETED);
    await expect(read()).rejects.toBe(NOT_COMPLETED);
    expect(asked()).toEqual([63, 32, 16, 8, 4, 2, 1]);
  });

  it('reads a range with too many pages in smaller ones, and does not leave rows out', async () => {
    get.mockImplementation(async (path: string, query: Query) => {
      if (daysOf(query.fromDate, query.toDate) > 32) return { data: [], paging: { after: 'more' } };
      return answers(63)(path, query);
    });
    const { daily, missing } = await read();
    expect(missing).toBeUndefined();
    expect(daily).toHaveLength(63 * CAMPAIGNS.length);
  });

  it('asks nothing more after its time, and does not wait for a call that is still open', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const answer = answers(8);
      get.mockImplementation(async (path: string, query: Query) => {
        if (query.toDate < '2026-10-22') return new Promise(() => {});
        return answer(path, query);
      });
      const done = read({ slowReadsEnd: new Date(NOW.getTime() + 60_000) });
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await done).missing).toEqual({ from: FIRST, to: '2026-10-21' });
      const own = read();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect((await own).missing).toEqual({ from: FIRST, to: '2026-10-21' });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['502', new ZernioApiError('GET /api/v1/ads/insights: 502 error code: 502', 'http', { status: 502 })],
    ['504', new ZernioApiError('GET /api/v1/ads/insights: 504 FUNCTION_INVOCATION_TIMEOUT', 'http', { status: 504 })],
    ['cut connection', new ZernioApiError('GET /api/v1/ads/insights: fetch failed', 'network')],
  ])('asks for fewer days after a %s only when the query ran for a long time', async (_, error) => {
    vi.useFakeTimers({ now: NOW });
    try {
      const small = answers(9);
      const slowIn = (ms: number) => async (path: string, query: Query) => {
        if (daysOf(query.fromDate, query.toDate) <= 9) return small(path, query);
        await new Promise((resolve) => setTimeout(resolve, ms));
        throw error;
      };
      get.mockImplementation(slowIn(30_000));
      const done = read();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      const { daily, missing, partDays } = await done;
      expect(inOrder(daily)).toEqual(inOrder((await answersAll()).daily));
      expect(missing).toBeUndefined();
      expect(partDays).toBe(8);

      get.mockReset().mockImplementation(slowIn(2_000));
      const quick = expect(read()).rejects.toBe(error);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await quick;
      expect(asked()).toEqual([63]);

      // No day works: the check fails with that error, so it is tried once more on its day.
      get.mockReset().mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30_000));
        throw error;
      });
      const never = expect(read()).rejects.toBe(error);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await never;
      expect(asked()).toEqual([63, 32, 16, 8, 4, 2, 1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks no smaller query after another error', async () => {
    const other = [
      new ZernioApiError('GET /api/v1/ads/insights: 503 busy', 'http', { status: 503, code: 'temporarily_unavailable' }),
      new ZernioApiError('GET /api/v1/ads/insights: 400 bad field', 'http', { status: 400 }),
      new ZernioApiError('GET /api/v1/ads/insights: no answer', 'timeout'),
      new ZernioApiError('GET /api/v1/ads/insights: 502 error code: 502', 'http', { status: 502 }),
    ];
    for (const error of other) {
      get.mockReset().mockRejectedValue(error);
      await expect(read()).rejects.toBe(error);
      expect(get).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps what it read when another error ends the smaller queries, but not after a rate limit', async () => {
    const ends = (error: Error) => async (path: string, query: Query) => {
      if (query.toDate < '2026-10-10') throw error;
      return answers(16)(path, query);
    };
    get.mockImplementation(ends(new ZernioApiError('GET /api/v1/ads/insights: 500 broken', 'http', { status: 500 })));
    expect((await read()).missing).toEqual({ from: FIRST, to: expect.any(String) });
    const limited = new ZernioApiError('GET /api/v1/ads/insights: rate limited', 'rate-limited', { status: 429 });
    get.mockImplementation(ends(limited));
    await expect(read()).rejects.toBe(limited);
  });

  it('sends the query that Meta refuses only once in a check, not for a second source', async () => {
    get.mockImplementation(async (path: string) => {
      if (path === '/api/v1/ads/insights') throw new ZernioApiError('GET /api/v1/ads/insights: 500 broken', 'http', { status: 500 });
      return { rules: [], alerts: [], nextCursor: null };
    });
    const results = await fetchSources(context({ kind: 'daily' }));
    expect(get.mock.calls.filter(([path]) => path === '/api/v1/ads/insights')).toHaveLength(1);
    expect(results['campaign-economics']?.status).toBe('failed');
    expect(results).not.toHaveProperty('campaign-inventory');
  });
});

describe('Meta change events', () => {
  const adSets = {
    ...LIVE_AD_SETS,
    adSets: [
      { ...LIVE_AD_SETS.adSets[0], platformAdSetId: '100000000000014000', platformCampaignId: '100000000000011000' },
      { ...LIVE_AD_SETS.adSets[0], platformAdSetId: '100000000000013001', platformCampaignId: '100000000000011000' },
    ],
  };

  it('reads the activity newer than the cursor in account time, Meta-made changes under the Meta actor, billing left out', async () => {
    get.mockResolvedValueOnce(ACTIVITY).mockResolvedValueOnce(adSets);
    const events = await fetchMetaChangeEvents.fetch(context({ changeEventCursor: '2026-10-01 00:00:00' }), {});
    expect(get.mock.calls[0][1]).toMatchObject({ adAccountId: 'act_1234567890', since: '2026-10-02', until: '2026-10-31' });
    expect(events.some((event) => event.change.operation === 'UPDATE' && event.change.resourceType === 'ACCOUNT')).toBe(false);
    const [campaignStatus, adStatus, adSetStatus] = events;
    expect(campaignStatus).toMatchObject({
      eventTime: '2026-10-20 06:00:15',
      at: new Date('2026-10-20T10:00:15Z'),
      actor: 'Ana Example',
      campaignId: '100000000000011000',
      adGroupId: null,
      changedFields: ['run_status'],
      severity: 'info',
      change: {
        operation: 'UPDATE',
        resourceType: 'CAMPAIGN',
        resourceName: 'CAMPAIGN_GROUP/100000000000011000',
        client: 'Social Media Connector',
        old: { status: 'Inactive' },
        new: { status: 'Permanently Removed' },
      },
    });
    expect(adStatus).toMatchObject({ campaignId: '100000000000011000', adGroupId: '100000000000013001', change: { resourceType: 'AD' } });
    expect(adSetStatus).toMatchObject({
      campaignId: '100000000000011000',
      adGroupId: '100000000000014000',
      change: { resourceType: 'AD_SET' },
    });
    expect(events.find((event) => event.change.operation === 'CREATE' && event.actor === 'Meta')).toMatchObject({
      change: { resourceType: 'AUDIENCE' },
    });
    expect(events.find((event) => event.changedFields.includes('bid_type'))?.severity).toBe('warn');
    expect(events.find((event) => event.changedFields.includes('optimization_goal'))?.severity).toBe('warn');
  });

  it('asks the ads sync first and reads the live ad sets only for what it does not know', async () => {
    get.mockResolvedValueOnce(ACTIVITY);
    const findMetaObjects = vi.fn(async ({ adSetIds }: { adSetIds: string[] }) => ({
      adSetOfAd: new Map(),
      campaignOfAdSet: new Map(adSetIds.map((id) => [id, 'c1'])),
      adSetNames: new Map(),
      campaignNames: new Map([['c1', 'Removed campaign']]),
    }));
    const events = await fetchMetaChangeEvents.fetch(context({ changeEventCursor: '2026-10-01 00:00:00', findMetaObjects }), {});
    expect(get).toHaveBeenCalledTimes(1);
    expect(events.find((event) => event.change.resourceType === 'AD_SET')).toMatchObject({
      campaignId: 'c1',
      change: { activity: { campaignName: 'Removed campaign' } },
    });
  });

  it('asks the ads sync nothing when no change names an ad or an ad set', async () => {
    get.mockResolvedValueOnce({ ...ACTIVITY, data: ACTIVITY.data.filter((row) => row.object_type === 'CAMPAIGN_GROUP') });
    const findMetaObjects = vi.fn();
    const events = await fetchMetaChangeEvents.fetch(context({ changeEventCursor: '2026-10-01 00:00:00', findMetaObjects }), {});
    expect(events.length).toBeGreaterThan(0);
    expect(findMetaObjects).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('fails when the ads sync cannot be read, and reads no live ad sets in its place', async () => {
    get.mockResolvedValueOnce(ACTIVITY);
    const findMetaObjects = vi.fn(async () => {
      throw new Error('GET /api/v1/ads: 502');
    });
    await expect(fetchMetaChangeEvents.fetch(context({ changeEventCursor: '2026-10-01 00:00:00', findMetaObjects }), {})).rejects.toThrow(
      'GET /api/v1/ads: 502',
    );
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('reads nothing on the first sweep and needs no ad sets when no change names one', async () => {
    get.mockResolvedValueOnce(ACTIVITY);
    expect(await fetchMetaChangeEvents.fetch(context(), {})).toEqual([]);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe('fetchSources for Meta', () => {
  it("runs Meta's sources, not Google's, and its weekly sweep reads nothing", async () => {
    get.mockResolvedValue({ campaigns: [], data: [], paging: { after: null } });
    const results = await fetchSources(context());
    expect(Object.keys(results)).toEqual(['campaigns', 'change-events', 'status-events', 'rule-checks', 'user-rules']);
    expect(get.mock.calls.every(([path]) => !String(path).includes('gaql'))).toBe(true);
    expect(await fetchSources(context({ kind: 'weekly' }))).toEqual({});
  });
});
