import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { desc } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ db: null as unknown, accounts: [] as object[] }));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('@madison/core/madison/company-config', async (original) => ({
  ...(await original<typeof import('@madison/core/madison/company-config')>()),
  companyConfig: () => ({ workspace: { id: 'zernio' }, schedules: {}, accounts: h.accounts }),
}));
vi.mock('@madison/core/madison/services/agent-client', async (original) => ({
  ...(await original<object>()),
  readAgentState: async () => ({ login: { state: 'ok', setup: 'computer', kind: 'login', setting: null }, zernioKey: true }),
}));

import { madisonOwnRules } from '@madison/core/db/schema/madison-own-rules';
import { madisonSweeps } from '@madison/core/db/schema/madison-sweeps';
import { madisonAccounts } from '@madison/core/madison/config';
import { findLoginEnded } from '@madison/core/madison/repositories/sweeps.repository';
import { readSetup } from '@madison/core/madison/setup/read-setup';
import type { MadisonDb } from '@madison/core/madison/types';
import { ZernioApiError } from '@madison/core/zernio-api/client';
import { endedLoginOf, loginRunOf } from './ended-login';
import { runSweep } from './run-sweep';
import { fetchSources, type SourceResults } from './sources';

// From the refusal of the ad platform to the state that every page reads, with the real sources, statements and migrations.

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const PROFILE = 'p'.repeat(24);
const GOOGLE = { platform: 'google', customerId: '1234567890', socialAccountId: 'a'.repeat(24), profileId: PROFILE };
const META = { platform: 'meta', customerId: '9876543210', socialAccountId: 'b'.repeat(24), profileId: PROFILE };
const refusal = (status?: number, code?: string, reason: 'http' | 'rate-limited' | 'timeout' = 'http') =>
  new ZernioApiError('the words of the refusal', reason, { status, code });
const metaError = (numbers: string, words = 'secret words of Meta') => `Meta Ads API error (${numbers}): ${words}`;

const DAY = '2026-11-12T';
const at = (time: string) => new Date(`${DAY}${time}:00Z`);
interface Run {
  ranAt: string;
  outcome: string;
  objectsEvaluated?: number;
  error?: string | null;
}
const failedRun = (error: string, time = '10:00'): Run => ({ ranAt: at(time).toISOString(), outcome: 'failed', error });

/** One hourly check at this time. Every read of the ad platform and of the changes gives `error`; the alert has these runs. */
async function check(
  time: string,
  {
    platform = 'meta',
    error,
    runs = [],
    filters = [{ field: 'days_since_change', change: 'goal', op: '>=', value: 3 }],
    ...more
  }: {
    platform?: 'google' | 'meta';
    error?: Error;
    runs?: Run[];
    filters?: object[];
    fetchSources?: () => Promise<SourceResults>;
  } = {},
) {
  const config = madisonAccounts().find((one) => one.platform === platform)!;
  const get = async (path: string, _params: unknown, schema: { parse: (value: unknown) => unknown }) => {
    if (path === '/api/v1/ads/rules/alerts') return schema.parse({ alerts: [], nextCursor: null });
    if (path === '/api/v1/ads/rules/r-pace/runs') return schema.parse({ runs: runs.map((run) => ({ evaluation: null, ...run })) });
    if (path === '/api/v1/ads/rules')
      return schema.parse({ rules: [{ id: 'r-pace', name: 'x', enabled: true, createdAt: `${DAY}00:00:00.000Z`, filters }] });
    throw error ?? new Error(`no fake for ${path}`);
  };
  return runSweep({
    kind: 'hourly',
    trigger: 'cron',
    now: at(time),
    config,
    db,
    client: { get } as never,
    logger,
    sleep: async () => {},
    isListed: async () => true,
    fetchSources,
    ...more,
  });
}
const reads = async (): Promise<SourceResults> => ({
  campaigns: { status: 'ok', data: { campaigns: [{ id: 'c1', name: 'Bags', status: 'ENABLED' }], timeZone: 'UTC' } as never, rows: 1 },
  'change-events': { status: 'ok', data: [], rows: 0 },
  'status-events': { status: 'ok', data: [], rows: 0 },
  'rule-checks': { status: 'ok', data: [], rows: 0 },
  'user-rules': { status: 'ok', data: [], rows: 0 },
});
const lastSummary = async () =>
  (await db.select({ summary: madisonSweeps.summary }).from(madisonSweeps).orderBy(desc(madisonSweeps.startedAt)).limit(1))[0]!.summary;

let account: { status?: number; body: object };
let isDead: boolean;
const asked: string[] = [];
const fakeZernio = async (input: unknown) => {
  const { pathname, search } = new URL(String(input));
  asked.push(`${pathname}${search}`);
  const [, id, health] = /^\/v2\/accounts\/([^/]+)(\/health)?$/.exec(pathname) ?? [];
  if (health)
    return Response.json({
      id,
      platform: id === GOOGLE.socialAccountId ? 'googleads' : 'metaads',
      username: 'acme',
      displayName: 'Acme',
      needsReconnect: isDead,
      issues: [],
    });
  if (id) return Response.json(account.body, { status: account.status ?? 200 });
  return Response.json({ data: [], pagination: { nextCursor: null, hasMore: false } });
};
const setup = async () => (await readSetup({ ZERNIO_API_KEY: 'sk_fake_key' })).ads.filter(({ customerId }) => customerId !== null);
const states = async () => (await setup()).map(({ platform, state, facebookCheck }) => [platform, state, facebookCheck ?? false]);
const loginAt = (time: string) => ({
  body: { metadata: { connectedAt: at(time).toISOString(), googleAdsConnectedAt: at(time).toISOString() } },
});

beforeAll(async () => {
  h.db = db;
  vi.stubGlobal('fetch', fakeZernio);
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
afterAll(() => vi.unstubAllGlobals());
beforeEach(async () => {
  vi.clearAllMocks();
  h.accounts = [GOOGLE, META];
  account = loginAt('01:00');
  isDead = false;
  asked.length = 0;
  await db.delete(madisonSweeps);
  await db.delete(madisonOwnRules);
  await db
    .insert(madisonOwnRules)
    .values([GOOGLE, META].map(({ customerId }) => ({ workspaceId: 'zernio', customerId, ruleChecks: { 'r-pace': 'spend-pace' } })));
});

describe('what the hourly check stores of a login', () => {
  it.each([
    ['meta', 401],
    ['google', 403],
  ] as const)('is the end of it on %s, for the one code of a login', async (platform, status) => {
    expect((await check('10:07', { platform, error: refusal(status, 'reconnect_required') })).status).toBe('parked');
    const { socialAccountId } = platform === 'meta' ? META : GOOGLE;
    // Nothing says why Meta refused it.
    expect((await lastSummary())?.loginEnded).toEqual({
      connection: socialAccountId,
      ...(platform === 'meta' && { facebookCheck: 'maybe' }),
    });
  });

  it.each([
    ['too many calls', refusal(429, 'rate_limited', 'rate-limited')],
    ['a busy ad platform', refusal(503, 'platform_unavailable')],
    ['too much data', refusal(422, 'query_too_large')],
    ['a missing right', refusal(403, 'permission_denied')],
    ['a wrong Zernio key', refusal(401, 'invalid_api_key')],
    ['an ad account that is not active', refusal(403, 'ad_account_disabled')],
    ['a refusal with no code', refusal(401)],
    ['no answer', refusal(undefined, undefined, 'timeout')],
  ])('is nothing for %s', async (_, error) => {
    await check('10:07', { error, runs: [failedRun(metaError('400; code 190, subcode 464'))] });
    expect(await lastSummary()).not.toHaveProperty('loginEnded');
  });

  it.each([
    ['code 190, subcode 459', 'needed'],
    ['code 190, subcode 464', 'needed'],
    ['code 190, subcode 458', undefined],
    ['code 190, subcode 460', undefined],
    ['code 190, subcode 463', undefined],
    ['code 190, subcode 467', undefined],
    // No number that says why: it can be the check at Facebook.
    ['code 190', 'maybe'],
    ['code 17, subcode 460', 'maybe'],
  ])('says of the check at Facebook what the numbers of Meta say: %s', async (numbers, facebookCheck) => {
    const error = refusal(401, 'reconnect_required');
    await check('10:07', { error, runs: [failedRun(metaError(`400; ${numbers}`))] });
    const summary = await lastSummary();
    expect(summary?.loginEnded).toEqual({ connection: META.socialAccountId, ...(facebookCheck && { facebookCheck }) });
    // The words of Meta are nowhere: not in the row, not in the log.
    expect(JSON.stringify([summary, logger.info.mock.calls, logger.warn.mock.calls])).not.toContain('secret words');
  });

  it.each(['408; code 190', '429; code 190, subcode 460', '500; code 190', '503; code 190, subcode 459'])(
    'is nothing when the newest run of an alert had a fault that passes: %s',
    async (numbers) => {
      await check('10:07', { error: refusal(401, 'reconnect_required'), runs: [failedRun(metaError(numbers))] });
      expect(await lastSummary()).not.toHaveProperty('loginEnded');
    },
  );

  it('never has the check at Facebook for Google, and knows no reason from an alert that asks Meta nothing', async () => {
    const error = refusal(403, 'reconnect_required');
    const runs = [failedRun(metaError('400; code 190, subcode 464'))];
    await check('10:07', { platform: 'google', error, runs });
    expect((await lastSummary())?.loginEnded).toEqual({ connection: GOOGLE.socialAccountId });
    await check('10:08', { error, runs, filters: [] });
    expect((await lastSummary())?.loginEnded).toEqual({ connection: META.socialAccountId, facebookCheck: 'maybe' });
  });
});

describe('what a run of an alert says of the login', () => {
  const ranAt = at('10:00').toISOString();
  it.each([
    ['a subcode', '400; code 190, subcode 464', { ranAt, answer: { subcode: 464 } }],
    ['no subcode', '401; code 190', { ranAt, answer: { subcode: null } }],
    ['another code', '400; code 17, subcode 464', null],
  ])('reads the numbers at the start of the error: %s', (_, numbers, says) => {
    expect(loginRunOf(failedRun(metaError(numbers)))).toEqual(says);
  });
  it.each([
    ['numbers in the words of Meta', metaError('400; code 100', 'Meta Ads API error (400; code 190, subcode 464): x')],
    ['another text before them', `x ${metaError('400; code 190, subcode 464')}`],
    ['no text', ''],
  ])('says nothing for %s', (_, error) => {
    expect(loginRunOf(failedRun(error))).toBeNull();
  });
  it('says that the login works only after it read something', () => {
    expect(loginRunOf({ ranAt, outcome: 'no_match', objectsEvaluated: 2 })).toEqual({ ranAt, answer: 'read' });
    expect(loginRunOf({ ranAt, outcome: 'no_match', objectsEvaluated: 0 })).toBeNull();
    expect(loginRunOf({ ranAt, outcome: 'no_match' })).toBeNull();
    expect(loginRunOf({ ranAt, outcome: 'paused', objectsEvaluated: 2, error: metaError('400; code 190') })).toBeNull();
  });
});

describe('a login that works after all', () => {
  const failed = { status: 'failed', error: 'x', rateLimited: false } as const;
  const results: SourceResults = { campaigns: { ...failed, loginEndedAt: at('10:07') }, 'change-events': failed };
  const read = (time: string) => ({ ranAt: at(time).toISOString(), answer: 'read' as const });
  const refused = (time: string, subcode: number | null) => ({ ranAt: at(time).toISOString(), answer: { subcode } });
  const of = (runs: Parameters<typeof endedLoginOf>[0]['runs'], more: object = {}) =>
    endedLoginOf({ config: { platform: 'meta', socialAccountId: 'c' }, results, runs, now: at('10:10'), ...more });

  it('stores nothing when the history of the changes was read, or an alert read Meta after the refusal', () => {
    expect(of([], { results: { ...results, 'change-events': { status: 'ok', data: [], rows: 0 } } })).toBeUndefined();
    expect(of([read('10:08')])).toBeUndefined();
  });
  it('takes no run of an alert for Google', () => {
    const config = { platform: 'google', socialAccountId: 'c' } as const;
    expect(of([refused('10:08', 464)], { config })).toEqual({ connection: 'c' });
    expect(of([read('10:08')], { config })).toEqual({ connection: 'c' });
  });
  it('stores the end when the alert read Meta before the refusal, or at that moment', () => {
    expect(of([read('10:00')])).toEqual({ connection: 'c', facebookCheck: 'maybe' });
    expect(of([read('10:07')])).toEqual({ connection: 'c', facebookCheck: 'maybe' });
  });
  it('counts only the newest run, and none that is older than its hour', () => {
    expect(of([refused('10:00', 464), read('09:30')])).toEqual({ connection: 'c', facebookCheck: 'needed' });
    expect(of([refused('09:30', 464), refused('10:00', 460)])).toEqual({ connection: 'c' });
    expect(of([refused('08:30', 460)])).toEqual({ connection: 'c', facebookCheck: 'maybe' });
    const passing = (time: string) => ({ ranAt: at(time).toISOString(), answer: 'passing' as const });
    expect(of([passing('09:30'), refused('10:00', 460)])).toEqual({ connection: 'c' });
    expect(of([passing('10:00'), refused('10:00', 460)])).toEqual({ connection: 'c' });
    expect(of([read('10:00'), passing('10:00')])).toBeUndefined();
    expect(of([passing('08:30')])).toEqual({ connection: 'c', facebookCheck: 'maybe' });
    // Of two at the same time, the refusal: the other one can have read what Zernio kept.
    expect(of([read('10:08'), refused('10:08', 464)])).toEqual({ connection: 'c', facebookCheck: 'needed' });
  });
});

describe('the state that the pages read', () => {
  const ended = refusal(401, 'reconnect_required');

  it('is an ended login on the one ad account of two, while Zernio still calls the connection good', async () => {
    await check('10:07', { error: ended });
    await check('10:08', { platform: 'google', fetchSources: reads });
    expect(await states()).toEqual([
      ['google', 'connected', false],
      ['meta', 'reconnect', 'maybe'],
    ]);
  });

  it('has the check at Facebook, and asks Zernio for the login only of the connection that was refused', async () => {
    await check('10:07', { error: ended, runs: [failedRun(metaError('400; code 190, subcode 459'))] });
    expect(await states()).toEqual([
      ['google', 'connected', false],
      ['meta', 'reconnect', 'needed'],
    ]);
    expect(asked.filter((path) => path.includes('include=metadata'))).toEqual([`/v2/accounts/${META.socialAccountId}?include=metadata`]);
  });

  it('is good again after a check that read the campaigns, and an older refusal never comes back', async () => {
    await check('10:07', { error: ended });
    await check('11:07', { fetchSources: reads });
    expect(await states()).toContainEqual(['meta', 'connected', false]);
    // The next one fails for another reason: it says nothing of the login.
    await check('12:07', { error: refusal(503, 'platform_unavailable') });
    expect(await states()).toContainEqual(['meta', 'connected', false]);
    expect(asked.filter((path) => path.includes('include=metadata'))).toEqual([]);
  });

  it('is good again after a check that read the campaigns and not the changes', async () => {
    await check('10:07', { error: ended });
    const changes = { status: 'failed', error: 'x', rateLimited: false } as const;
    await check('11:07', { fetchSources: async () => ({ ...(await reads()), 'change-events': changes }) });
    expect(await states()).toContainEqual(['meta', 'connected', false]);
  });

  it('is good again after a check that read the changes and not the campaigns', async () => {
    await check('10:07', { error: ended });
    const { campaigns: _, ...rest } = await reads();
    const busy = { status: 'failed', error: 'x', rateLimited: false } as const;
    const { status } = await check('11:07', { fetchSources: async () => ({ campaigns: busy, ...rest }) });
    expect(status).toBe('parked');
    expect(await states()).toContainEqual(['meta', 'connected', false]);
  });

  it('stays through a check that failed for another reason', async () => {
    await check('10:07', { error: ended });
    await check('11:07', { error: refusal(503, 'platform_unavailable') });
    expect(await states()).toContainEqual(['meta', 'reconnect', 'maybe']);
  });

  it.each([
    ['meta', 401],
    ['google', 403],
  ] as const)(
    'is good at once after a new login on %s, with no new check, and stays after a login with no result',
    async (platform, status) => {
      await check('10:07', { platform, error: refusal(status, 'reconnect_required') });
      expect(await states()).toContainEqual([platform, 'reconnect', platform === 'meta' && 'maybe']);
      account = loginAt('10:20');
      expect(await states()).toContainEqual([platform, 'connected', false]);
    },
  );

  it('stays when Zernio knows no time of the login', async () => {
    await check('10:07', { error: ended });
    for (const body of [{}, { metadata: null }, { metadata: {} }, { metadata: { connectedAt: 'x' } }]) {
      account = { body };
      expect(await states()).toContainEqual(['meta', 'reconnect', 'maybe']);
    }
  });

  it('is not known when Zernio does not say which of the two is newer', async () => {
    await check('10:07', { error: ended });
    for (const status of [403, 404, 500]) {
      account = { status, body: { error: { code: 'x', message: 'x' } } };
      expect((await setup()).find(({ platform }) => platform === 'meta')?.state).toBe('unknown');
    }
  });

  it('says nothing of another connection that the person chose since', async () => {
    await check('10:07', { error: ended });
    h.accounts = [GOOGLE, { ...META, socialAccountId: 'd'.repeat(24) }];
    expect(await states()).toContainEqual(['meta', 'connected', false]);
  });

  it('is an ended login as Zernio says it too, with no word of Facebook, whatever a check stored', async () => {
    isDead = true;
    await check('10:07', { error: ended });
    expect(await states()).toEqual([
      ['google', 'reconnect', false],
      ['meta', 'reconnect', false],
    ]);
  });

  it('takes no reason from a check of another kind, of a Madison before this one, or of another workspace', async () => {
    const row = { workspaceId: 'zernio', customerId: META.customerId, kind: 'hourly', trigger: 'cron', status: 'parked' } as const;
    const loginEnded = { connection: META.socialAccountId };
    const base = { checks: {}, sources: {}, counts: { opened: 0, updated: 0, resolved: 0, escalated: 0, held: 0 } } as never as object;
    await db.insert(madisonSweeps).values([
      { ...row, startedAt: at('10:07'), summary: base as never },
      { ...row, kind: 'daily', startedAt: at('10:08'), summary: { ...base, loginEnded } as never },
      { ...row, workspaceId: 'other', startedAt: at('10:09'), summary: { ...base, loginEnded } as never },
      { ...row, startedAt: at('10:10'), summary: null },
    ]);
    expect(await findLoginEnded(db, { workspaceId: 'zernio', customerId: META.customerId })).toBeNull();
    expect(await states()).toContainEqual(['meta', 'connected', false]);
  });
});
