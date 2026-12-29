import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  findJob: vi.fn(),
  listNotes: vi.fn(),
  findLatestFeedItem: vi.fn(),
  listLiveProblems: vi.fn(),
  countFeedItemFeedback: vi.fn(),
  listScorecardsForDate: vi.fn(),
  readChanges: vi.fn(),
  readJobFindings: vi.fn(),
  findSweep: vi.fn(),
  findLastDailyReads: vi.fn(),
  hadGoodHourly: vi.fn(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => ({ fake: true }) }));
vi.mock('../repositories/agent-jobs.repository', () => ({ findJob: h.findJob }));
vi.mock('../repositories/campaign-notes.repository', () => ({ listNotes: h.listNotes }));
vi.mock('../repositories/feed-items.repository', () => ({
  findLatestFeedItem: h.findLatestFeedItem,
  countFeedItemFeedback: h.countFeedItemFeedback,
}));
vi.mock('../repositories/findings.repository', () => ({ listLiveProblems: h.listLiveProblems }));
vi.mock('../repositories/scorecards.repository', () => ({ listScorecardsForDate: h.listScorecardsForDate }));
vi.mock('../repositories/sweeps.repository', () => ({
  findSweep: h.findSweep,
  findLastDailyReads: h.findLastDailyReads,
  hadGoodHourly: h.hadGoodHourly,
}));
vi.mock('../services/read-hourly-triage-input', () => ({
  daysAgo: (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000),
  jobAccount: () => ({ customerId: '1234567890' }),
  jobNotes: (notes: unknown[]) => notes,
  readChanges: h.readChanges,
  readJobFindings: h.readJobFindings,
}));

import { madisonAccounts, RULE_CHECK_KIND } from '../config';
import { madisonRules, readsHourlyWindow } from '../rules/definitions';
import { readReportSnapshotInput } from '../services/read-report-snapshot-input';

const NOW = new Date('2026-10-14T05:30:00Z');
const JOB_ID = '65f0000000000000000000ab';
const scorecard = (campaignId: string, w0: Record<string, number>) => ({
  campaignId,
  campaignName: campaignId.toUpperCase(),
  channelType: 'SEARCH',
  date: '2026-10-12',
  impressionShare: null,
  windows: { w0: { impressions: 0, cpa: null, ctr: null, ...w0 } },
});
const change = (overrides: Record<string, unknown>) => ({
  at: '2026-10-13T09:00:00Z',
  actor: 'mia',
  client: null,
  operation: 'UPDATE',
  resourceType: 'CAMPAIGN_BUDGET',
  campaignId: 'c1',
  campaignName: 'C1',
  adGroupId: null,
  text: 'Daily budget 20 to 40',
  fields: [],
  movesSpend: false,
  ...overrides,
});

beforeEach(() => {
  vi.resetAllMocks();
  h.findJob.mockResolvedValue({ id: JOB_ID, sweepId: null });
  h.listNotes.mockResolvedValue([]);
  h.findLatestFeedItem.mockResolvedValue(null);
  h.listLiveProblems.mockResolvedValue([]);
  h.countFeedItemFeedback.mockResolvedValue({ reviews: 0 });
  h.listScorecardsForDate.mockResolvedValue([
    scorecard('c1', { spend: 600, clicks: 300, conversions: 6 }),
    scorecard('c2', { spend: 700, clicks: 100, conversions: 1 }),
  ]);
  h.findSweep.mockResolvedValue(null);
  h.findLastDailyReads.mockResolvedValue(null);
  h.hadGoodHourly.mockResolvedValue(true);
  h.readChanges.mockResolvedValue([]);
  h.readJobFindings.mockResolvedValue({ findings: [], openAlerts: [] });
});

describe('readReportSnapshotInput', () => {
  it('is null for a job the app never asked for', async () => {
    h.findJob.mockResolvedValue(null);

    expect(await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', now: NOW })).toBeNull();
  });

  it('snapshots the week ending the lag days back: the account figures and one row per campaign, the biggest spender first', async () => {
    const input = await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', now: NOW });

    expect(h.listScorecardsForDate).toHaveBeenCalledWith({ fake: true }, { customerId: '1234567890', date: '2026-10-12' });
    expect(input?.date).toBe('2026-10-12');
    expect(input?.figures).toMatchObject({ spend: 1300, conversions: 7 });
    expect(input?.campaigns.map((campaign) => [campaign.campaignId, campaign.spend])).toEqual([
      ['c2', 700],
      ['c1', 600],
    ]);
  });

  it('names the days that the ad platform did not send, from the check that asked for the report', async () => {
    const ask = () => readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', now: NOW });
    expect((await ask())?.missingDays).toBeNull();
    h.findJob.mockResolvedValue({ id: JOB_ID, workspaceId: 'w', sweepId: 's1' });
    const missing = { from: '2026-08-11', to: '2026-09-22' };
    h.findSweep.mockResolvedValue({ summary: { sources: { 'campaign-economics': { status: 'ok', rows: 1, missing } } } });
    expect((await ask())?.missingDays).toEqual(missing);
    expect(h.findSweep).toHaveBeenCalledWith({ fake: true }, { workspaceId: 'w', sweepId: 's1', customerId: '1234567890' });
  });

  it('names the alerts that a daily check did not judge yet, and none that it could not read or that nobody set up', async () => {
    const ask = (kind: 'daily' | 'weekly') => readReportSnapshotInput({ kind, jobId: JOB_ID, date: '2026-10-14', now: NOW });
    expect((await ask('daily'))?.notJudgedYet).toEqual([]);
    h.findJob.mockResolvedValue({ id: JOB_ID, workspaceId: 'w', sweepId: 's1' });
    const skipReasons = {
      'cpc-drift': 'first-run',
      'budget-limited': 'not-available',
      frequency: 'not-made',
      'conversion-health': 'read-failed',
      'status-flip': 'rule-missing',
      'spend-pace': 'run-stale',
    };
    h.findSweep.mockResolvedValue({ summary: { sources: {}, skipReasons } });
    expect((await ask('daily'))?.notJudgedYet).toEqual(['cpc-drift']);
    expect((await ask('weekly'))?.notJudgedYet).toEqual([]);
    // A check from before the reasons were kept.
    h.findSweep.mockResolvedValue({ summary: { sources: {} } });
    expect((await ask('daily'))?.notJudgedYet).toEqual([]);
  });

  it('needs no other reason for an alert that comes later: no alert of a daily check reads the hourly numbers that Zernio can start to keep', () => {
    const config = madisonAccounts();
    expect(config.map(({ platform }) => platform)).toEqual(['google', 'meta']);
    const waits = config.flatMap((account) => madisonRules(account).filter(({ body }) => readsHourlyWindow(body)));
    expect(new Set(waits.map(({ checkKey }) => RULE_CHECK_KIND[checkKey]))).toEqual(new Set(['hourly']));
  });

  it('says that the numbers can still grow in the first 12 hours of a Google ad account, in both reports', async () => {
    const ask = async (kind: 'daily' | 'weekly') =>
      (await readReportSnapshotInput({ kind, jobId: JOB_ID, date: '2026-10-14', now: NOW }))?.numbersMayGrow;
    for (const kind of ['daily', 'weekly'] as const) expect(await ask(kind)).toBe(false);
    h.hadGoodHourly.mockResolvedValue(false);
    for (const kind of ['daily', 'weekly'] as const) expect(await ask(kind)).toBe(true);
    expect(h.hadGoodHourly.mock.calls.at(-1)).toEqual([
      { fake: true },
      { workspaceId: undefined, customerId: '1234567890', before: new Date('2026-10-13T17:30:00Z') },
    ]);
  });

  describe('with no figures', () => {
    const WHOLE = { 'campaign-economics': { status: 'ok', rows: 1, leftOut: 0 }, 'impression-share-week': { status: 'ok', rows: 0 } };
    /** What the report says when the daily check of the day read these sources. */
    const say = async (kind: 'daily' | 'weekly', sources: object, date = '2026-10-12') => {
      const reads = { summary: { sources }, report: { kind: 'daily', date } };
      h.findJob.mockResolvedValue({ id: JOB_ID, workspaceId: 'w', sweepId: kind === 'daily' ? 's1' : 'weekly-1' });
      h.findSweep.mockResolvedValue(kind === 'daily' ? reads : { summary: { sources: {} }, report: { kind: 'weekly', weekEnding: date } });
      h.findLastDailyReads.mockResolvedValue(kind === 'weekly' ? reads : null);
      const input = await readReportSnapshotInput({ kind, jobId: JOB_ID, date: kind === 'daily' ? '2026-10-14' : '2026-10-12', now: NOW });
      expect(input).toMatchObject({ figures: null, campaigns: [] });
      return { nothingRan: input?.nothingRan, numbersMayGrow: input?.numbersMayGrow };
    };
    beforeEach(() => h.listScorecardsForDate.mockResolvedValue([]));

    it.each(['daily', 'weekly'] as const)('says in a %s report that nothing ran in an ad account that was read whole', async (kind) => {
      expect(await say(kind, WHOLE)).toEqual({ nothingRan: true, numbersMayGrow: false });
    });

    it.each(['daily', 'weekly'] as const)(
      'says in a %s report that there are no numbers when a part of them was not read',
      async (kind) => {
        const none = { nothingRan: false, numbersMayGrow: false };
        expect(await say(kind, { ...WHOLE, 'campaign-economics': { status: 'ok', rows: 1, leftOut: 1 } })).toEqual(none);
        // Zernio's list was empty, and Google itself names a campaign with spend.
        expect(await say(kind, { ...WHOLE, 'campaign-economics': { status: 'ok', rows: 0, leftOut: 0, unseen: 1 } })).toEqual(none);
        // A check of an older Madison did not note what it left out.
        expect(await say(kind, { ...WHOLE, 'campaign-economics': { status: 'ok', rows: 1 } })).toEqual(none);
        expect(await say(kind, { ...WHOLE, 'campaign-economics': { status: 'failed', error: 'x' } })).toEqual(none);
        expect(await say(kind, { ...WHOLE, 'impression-share-week': { status: 'failed', error: 'x' } })).toEqual(none);
        expect(await say(kind, {})).toEqual(none);
        // The last good daily check read another week.
        expect(await say(kind, WHOLE, '2026-10-11')).toEqual(none);
      },
    );

    it('says of a new Google ad account that there are no numbers, whatever the check read', async () => {
      h.hadGoodHourly.mockResolvedValue(false);
      expect(await say('daily', WHOLE)).toEqual({ nothingRan: false, numbersMayGrow: true });
      expect(await say('weekly', WHOLE)).toEqual({ nothingRan: false, numbersMayGrow: true });
    });
  });

  it('never says that nothing ran beside figures, also of a new ad account with some numbers', async () => {
    for (const isOld of [true, false]) {
      h.hadGoodHourly.mockResolvedValue(isOld);
      const input = await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', now: NOW });
      expect(input).toMatchObject({ figures: { spend: 1300 }, nothingRan: false, numbersMayGrow: !isOld });
    }
  });

  it('names them in a weekly report from the last daily check, which reads the numbers of both', async () => {
    const missing = { from: '2026-08-11', to: '2026-09-22' };
    h.findJob.mockResolvedValue({ id: JOB_ID, workspaceId: 'w', sweepId: 's1' });
    h.findLastDailyReads.mockResolvedValue({ summary: { sources: { 'campaign-economics': { status: 'ok', missing } } }, report: null });
    const input = await readReportSnapshotInput({ kind: 'weekly', jobId: JOB_ID, date: '2026-10-17', now: NOW });
    expect(input?.missingDays).toEqual(missing);
    expect(h.findLastDailyReads).toHaveBeenCalledWith({ fake: true }, { workspaceId: 'w', customerId: '1234567890' });
  });

  it('reads a weekly report on the week ending it was asked for', async () => {
    await readReportSnapshotInput({ kind: 'weekly', jobId: JOB_ID, date: '2026-10-17', now: NOW });

    expect(h.listScorecardsForDate).toHaveBeenCalledWith({ fake: true }, { customerId: '1234567890', date: '2026-10-17' });
  });

  it('carries only the changes that matter: what moves spend, budgets, conversion goals and campaigns made or removed', async () => {
    h.readChanges.mockImplementation(async (_db: unknown, { origin }: { origin: string }) =>
      origin === 'staff'
        ? [
            change({}),
            change({ resourceType: 'CAMPAIGN', operation: 'UPDATE', text: 'Renamed' }),
            change({ resourceType: 'CAMPAIGN', operation: 'CREATE', text: 'Campaign created' }),
            change({ resourceType: 'AD_GROUP_AD', text: 'Ad paused', movesSpend: true }),
            change({ resourceType: 'AD_GROUP_CRITERION', text: 'Keyword edited' }),
          ]
        : [],
    );

    const input = await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', now: NOW });

    expect(input?.changes.staff.map((entry) => entry.text)).toEqual(['Daily budget 20 to 40', 'Campaign created', 'Ad paused']);
  });

  it('keeps the last report of its kind as the headline and the watchlist, and tells the agent what it can look up', async () => {
    h.findLatestFeedItem.mockResolvedValue({
      period: '2026-10-11',
      title: 'A steady week',
      writeup: { watchlist: [{ campaignId: 'c1' }] },
    });

    const input = await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', now: NOW });

    expect(input?.previous).toEqual({ date: '2026-10-11', headline: 'A steady week', watchlist: [{ campaignId: 'c1' }] });
    expect(input?.lookups.tools).toContain('listAdAccountActivity');
  });
});

describe('readReportSnapshotInput on Meta', () => {
  const META = 'act_1234567890';
  const metaCard = (campaignId: string, w0: Record<string, number>) => ({
    ...scorecard(campaignId, w0),
    channelType: null,
    date: '2026-10-13',
  });

  it("reads the Meta job's own account: one day of lag, leads as conversions, cost per lead as CPA", async () => {
    h.findJob.mockImplementation(async (_db: unknown, { customerId }: { customerId: string }) =>
      customerId === META ? { id: JOB_ID, sweepId: null, customerId: META } : null,
    );
    h.listScorecardsForDate.mockResolvedValue([
      metaCard('m1', { spend: 600, clicks: 300, conversions: 30 }),
      metaCard('m2', { spend: 100, clicks: 50, conversions: 2 }),
    ]);
    const input = await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', customerId: META, now: NOW });

    expect(h.findJob).toHaveBeenCalledTimes(1);
    expect(h.listScorecardsForDate).toHaveBeenCalledWith({ fake: true }, { customerId: META, date: '2026-10-13' });
    expect(h.readChanges).toHaveBeenCalledWith({ fake: true }, expect.objectContaining({ customerId: META, origin: 'platform' }));
    expect(input?.figures).toEqual(expect.objectContaining({ spend: 700, conversions: 32, cpa: 21.88 }));
    expect(input?.campaigns[0]).toMatchObject({
      campaignId: 'm1',
      conversions: 30,
      cpa: 20,
      impressionShare: null,
    });
    expect(Object.keys(input?.changes ?? {})).toEqual(['staff', 'platform']);
  });

  it('says that nothing ran, also in the first hours: Meta gives its own numbers, and no impression share', async () => {
    h.findJob.mockResolvedValue({ id: JOB_ID, workspaceId: 'w', sweepId: 's1', customerId: META });
    h.hadGoodHourly.mockResolvedValue(false);
    h.listScorecardsForDate.mockResolvedValue([]);
    const sources = { 'campaign-economics': { status: 'ok', rows: 1, leftOut: 0 } };
    h.findSweep.mockResolvedValue({ summary: { sources }, report: { kind: 'daily', date: '2026-10-13' } });
    const input = await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', customerId: META, now: NOW });
    expect(input).toMatchObject({ figures: null, nothingRan: true, numbersMayGrow: false });
  });

  it('finds nothing for a job of another account than the one asked for', async () => {
    h.findJob.mockImplementation(async (_db: unknown, { customerId }: { customerId: string }) =>
      customerId === '1234567890' ? { id: JOB_ID, sweepId: null } : null,
    );
    expect(await readReportSnapshotInput({ kind: 'daily', jobId: JOB_ID, date: '2026-10-14', customerId: META, now: NOW })).toBeNull();
  });
});
