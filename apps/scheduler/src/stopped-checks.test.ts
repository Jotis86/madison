import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { asc } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { madisonEvents } from '@madison/core/db/schema/madison-events';
import { madisonFindings } from '@madison/core/db/schema/madison-findings';
import { madisonSweeps } from '@madison/core/db/schema/madison-sweeps';
import { madisonAccounts } from '@madison/core/madison/config';
import { buildHistory } from '@madison/core/madison/feed/build-history';
import { findState } from '@madison/core/madison/repositories/state.repository';
import { findStop } from '@madison/core/madison/repositories/sweeps.repository';
import { CONNECTION_NOT_FOUND } from '@madison/core/madison/stored-errors';
import type { ChangeEvent, MadisonDb, SweepKind } from '@madison/core/madison/types';
import { runSweep } from './run-sweep';
import type { SourceContext, SourceResults } from './sources/types';

// The checks of an ad account whose connection is removed and comes back, with the real statements on the real migrations.

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const config = { ...madisonAccounts().find(({ platform }) => platform === 'google')!, timeZone: 'Europe/Madrid' };
const account = { workspaceId: config.workspaceId, customerId: config.customerId };
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

/** What a person changed in Google Ads at this time of the ad account (Madrid). */
const change = (time: string, resource: string): ChangeEvent => ({
  eventTime: `2026-10-08 ${time}`,
  at: new Date(`2026-10-08T${time}+02:00`),
  actor: 'mia',
  campaignId: 'c1',
  adGroupId: null,
  changedFields: ['amountMicros'],
  severity: 'warn',
  change: {
    operation: 'UPDATE',
    resourceType: 'CAMPAIGN_BUDGET',
    resourceName: `customers/1/campaignBudgets/${resource}`,
    client: 'GOOGLE_ADS_API',
    old: { amountMicros: '1' },
    new: { amountMicros: '2' },
  },
});
const reads = (changes: ChangeEvent[]) => async (): Promise<SourceResults> => ({
  campaigns: {
    status: 'ok',
    data: { campaigns: [{ id: 'c1', name: 'Bike bags', status: 'ENABLED' }], timeZone: 'Europe/Madrid' } as never,
    rows: 1,
  },
  'change-events': { status: 'ok', data: changes, rows: changes.length },
  'status-events': { status: 'ok', data: [], rows: 0 },
  'rule-checks': { status: 'ok', data: [], rows: 0 },
  'user-rules': { status: 'ok', data: [], rows: 0 },
});
const gone = { status: 'failed', error: CONNECTION_NOT_FOUND, rateLimited: false } as const;
const refused = async (): Promise<SourceResults> => ({ campaigns: gone, 'change-events': gone, 'status-events': gone });
const check = (
  time: string,
  {
    kind = 'hourly',
    ...more
  }: { kind?: SweepKind; isListed: () => Promise<boolean>; fetchSources: (c: SourceContext) => Promise<SourceResults> },
) =>
  runSweep({
    kind,
    trigger: 'cron',
    now: new Date(`2026-10-08T${time}:00Z`),
    config,
    db,
    client: { get: async () => ({ hourlyWindows: true }) } as never,
    logger,
    sleep: async () => {},
    ...more,
  });
const history = async () => {
  const events = await db.select().from(madisonEvents).orderBy(asc(madisonEvents.at));
  return buildHistory({ problems: [], events, timeZone: 'Europe/Madrid' }).map(({ label, text }) => [label, text]);
};
const findings = () => db.select({ id: madisonFindings.id, state: madisonFindings.state }).from(madisonFindings);
/** A check that ended well: this test makes no alert, and the check says so. */
const GOOD = 'checks-not-set-up';
const yes = async () => true;
const no = async () => false;

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);

describe('the checks of an ad account whose connection is removed', () => {
  it('stop once, stay stopped, start again with one line, and take no change of the time between', async () => {
    expect((await check('08:07', { isListed: yes, fetchSources: reads([change('09:30:00', '1')]) })).status).toBe(GOOD);
    const before = await findings();
    const cursor = (await findState(db, account))?.changeEventCursor;
    expect(cursor).toBeTruthy();

    // The answer alone stops nothing.
    expect((await check('09:07', { isListed: yes, fetchSources: refused })).status).toBe('parked');
    expect(await findStop(db, account)).toBeNull();

    // Nor does one look at the list, nor a second one that a person starts at once.
    expect((await check('10:07', { isListed: no, fetchSources: refused })).status).toBe('parked');
    expect((await check('10:12', { isListed: no, fetchSources: refused })).status).toBe('parked');
    expect(await findStop(db, account)).toBeNull();

    // The hourly check stops them while a daily one, which started after it, still reads: the last row is the one of the daily check.
    let hourly: string | undefined;
    const daily = await check('11:08', {
      kind: 'daily',
      isListed: no,
      fetchSources: async () => {
        hourly = (await check('11:07', { isListed: no, fetchSources: refused })).status;
        return refused();
      },
    });
    expect([hourly, daily.status]).toEqual(['stopped', 'stopped']);
    const stop = await findStop(db, account);
    expect(stop).toEqual({ since: '2026-10-08T11:07:00.000Z' });
    for (const kind of ['daily', 'weekly', 'hourly'] as const)
      expect((await check('12:07', { kind, isListed: no, fetchSources: refused })).status).toBe('stopped');
    expect(await findStop(db, account)).toEqual(stop);
    expect((await findState(db, account))?.changeEventCursor).toBe(cursor);
    expect(await findings()).toEqual(before);

    let readFrom: string | null | undefined;
    const back = await check('14:07', {
      isListed: yes,
      fetchSources: async (context) => {
        readFrom = context.changeEventCursor;
        return reads([change('10:30:00', '3')].filter(({ eventTime }) => eventTime > (readFrom ?? '')))();
      },
    });
    expect(back.status).toBe(GOOD);
    expect(readFrom).toBe('2026-10-08 16:07:00');
    expect(await findStop(db, account)).toBeNull();
    expect((await findings()).map(({ id }) => id)).toEqual(before.map(({ id }) => id));

    // The next one takes the changes as before, and tells nothing of the stop.
    expect((await check('15:07', { isListed: no, fetchSources: reads([change('16:30:00', '2')]) })).status).toBe(GOOD);
    expect((await findState(db, account))?.changeEventCursor).toContain('2026-10-08 16:30:00');
    // The last check that read the changes was at 10:07: one of 10:30 is not stored, although the checks stopped at 13:07.
    const stored = await db.select({ details: madisonEvents.details }).from(madisonEvents);
    expect(stored.flatMap(({ details }) => details?.change?.resourceName ?? [])).toEqual(
      ['1', '2'].map((id) => `customers/1/campaignBudgets/${id}`),
    );
    const lines = await history();
    expect(lines.filter(([label]) => label === 'Checks stopped')).toEqual([
      ['Checks stopped', 'Madison no longer finds this connection in Zernio'],
    ]);
    expect(lines.filter(([label]) => label === 'Checks started again')).toEqual([
      ['Checks started again', 'Changes made between Thu 8 Oct, 10:07 and Thu 8 Oct, 16:07 are not in this list'],
    ]);
    const rows = await db.select({ status: madisonSweeps.status }).from(madisonSweeps).orderBy(asc(madisonSweeps.startedAt));
    expect(rows.filter(({ status }) => status === 'skipped')).toHaveLength(5);
  });
});
