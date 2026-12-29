import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

// The first daily check of a self-hosted Madison, with the real statements on the real migrations. Only the check itself is made up.

const h = vi.hoisted(() => ({
  sweep: vi.fn(),
  model: vi.fn(),
  numbers: vi.fn(),
  nextDaily: null as string | null,
  accounts: [] as Array<{ workspaceId: string; customerId: string; platform: string }>,
}));
vi.mock('./run-scheduled', async (original) => ({
  ...(await original<typeof import('./run-scheduled')>()),
  sweep: h.sweep,
  enabledAccounts: () => h.accounts,
}));
vi.mock('@madison/core/madison/setup/model-state', () => ({ readModelState: h.model }));
vi.mock('@madison/core/madison/services/ad-numbers', () => ({ hasAdNumbers: h.numbers }));
vi.mock('@madison/core/madison/setup/next-runs', () => ({ nextRunsNow: () => ({ daily: h.nextDaily }) }));

import { madisonState } from '@madison/core/db/schema/madison-state';
import { madisonSweeps } from '@madison/core/db/schema/madison-sweeps';
import { firstDailyKey, orderKey, readSweepOrders } from '@madison/core/madison/repositories/sweep-orders';
import { hadGoodHourly } from '@madison/core/madison/repositories/sweeps.repository';
import { SETUP_DONE } from '@madison/core/madison/setup/setup-done';
import type { MadisonDb } from '@madison/core/madison/types';
import { startFirstDailies } from './first-daily';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const NOW = new Date('2026-12-21T14:20:00Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), flush: async () => undefined };
const env = { MADISON_SHADOW: 'off', ZERNIO_STAFF_API_KEY: 'k', MADISON_AGENT_URL: 'http://127.0.0.1:8787', MADISON_AGENT_TOKEN: 'token' };
const client = { client: true };
const look = (minutes = 0, settings: Record<string, string> = env) =>
  startFirstDailies({
    runtime: { env: settings, withDb: (query: (from: unknown) => unknown) => query(db), createLogger: () => logger } as never,
    client: client as never,
    logger,
    now: at(minutes),
  });
const ran = (values: Partial<typeof madisonSweeps.$inferInsert> = {}) =>
  db
    .insert(madisonSweeps)
    .values({ workspaceId: 'own', customerId: '1', kind: 'hourly', trigger: 'cron', status: 'ok', startedAt: at(-1), ...values });
const endSetup = () => db.insert(madisonState).values({ workspaceId: 'own', customerId: SETUP_DONE });
const note = async (customerId = '1') => (await readSweepOrders(db, 'own'))[firstDailyKey(customerId)];
const started = () =>
  h.sweep.mock.calls.map(([{ kind, accounts }]) => [kind, accounts.map((one: { customerId: string }) => one.customerId)]);

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
beforeEach(async () => {
  vi.resetAllMocks();
  await pg.execute(sql`delete from madison_state`);
  await pg.execute(sql`delete from madison_sweeps`);
  h.model.mockResolvedValue('ready');
  h.numbers.mockResolvedValue(true);
  h.nextDaily = '2026-12-22T06:20:00.000Z';
  h.accounts = [
    { workspaceId: 'own', customerId: '1', platform: 'google' },
    { workspaceId: 'own', customerId: 'act_2', platform: 'meta' },
  ];
});

it('starts the daily check of the new ad accounts in one go, once, also after two hourly runs at the same time', async () => {
  await endSetup();
  await ran();
  await ran({ customerId: 'act_2' });
  await Promise.all([look(), look()]);
  const accounts = started().flatMap(([, ids]) => ids as string[]);
  expect(accounts.sort()).toEqual(['1', 'act_2']);
  expect(h.sweep.mock.calls[0]![0]).toMatchObject({ client, kind: 'daily', trigger: 'cron', now: NOW });
  await ran({ startedAt: at(47) });
  await look(48);
  expect(started().flatMap(([, ids]) => ids)).toHaveLength(2);
});

it('says of each ad account that its check is on its way until all have ended, also when they fail', async () => {
  await endSetup();
  const waits = async () => {
    const orders = await readSweepOrders(db, 'own');
    return ['1', 'act_2'].map((customerId) => orders[orderKey('daily', customerId)]);
  };
  await ran();
  await ran({ customerId: 'act_2' });
  let during: unknown[] = [];
  h.sweep.mockImplementationOnce(async () => {
    during = await waits();
    throw new Error('the database is down');
  });
  await expect(look()).rejects.toThrow('the database is down');
  expect(during).toEqual(Array(2).fill('2026-12-21T14:00:00.000Z early'));
  expect(await waits()).toEqual([undefined, undefined]);
  expect(await note()).toBe('ordered');
});

it('starts none for an ad account with old good checks and no note, as on the day of the update', async () => {
  await endSetup();
  await ran();
  await ran({ startedAt: at(-181) });
  await look();
  await ran({ startedAt: at(59) });
  await look(60);
  expect(h.sweep).not.toHaveBeenCalled();
  expect(h.numbers).not.toHaveBeenCalled();
  expect(await note()).toBe('passed');
});

it('starts the one of an ad account whose first look failed, at the next hourly check, and of one that connected just before the update', async () => {
  await endSetup();
  await ran({ startedAt: at(-61) });
  // The look after that check left no note.
  await ran();
  await look();
  expect(started()).toEqual([['daily', ['1']]]);
  await ran({ customerId: 'act_2', startedAt: at(-179) });
  await ran({ customerId: 'act_2' });
  await look();
  expect(started().at(-1)).toEqual(['daily', ['act_2']]);
});

it('starts none for an ad account of the last hours that had its daily check, and goes on with one that waited longer', async () => {
  await endSetup();
  await ran({ startedAt: at(-61) });
  await ran({ kind: 'daily', startedAt: at(-60) });
  await look();
  expect(await note()).toBe('passed');
  h.numbers.mockResolvedValue(false);
  await ran({ customerId: 'act_2', startedAt: at(-61) });
  await look();
  expect(await note('act_2')).toBe('waits');
  h.numbers.mockResolvedValue(true);
  await ran({ customerId: 'act_2', startedAt: at(299) });
  await look(300);
  expect(started()).toEqual([['daily', ['act_2']]]);
});

it('waits for the next hourly check while Zernio has no numbers yet, or does not say it', async () => {
  await endSetup();
  await ran();
  h.numbers.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('no answer'));
  await look();
  expect(h.numbers).toHaveBeenCalledWith({ client, config: h.accounts[0], now: NOW });
  await ran({ startedAt: at(59) });
  await look(60);
  expect(h.sweep).not.toHaveBeenCalled();
  expect(await note()).toBe('waits');
  await ran({ startedAt: at(119) });
  await look(120);
  await look(121);
  expect(started()).toEqual([['daily', ['1']]]);
  expect(h.numbers).toHaveBeenCalledTimes(3);
});

it('waits for the end of the set-up and for a model that works', async () => {
  await ran();
  await look();
  await endSetup();
  for (const state of ['none', 'lost', 'unknown']) {
    h.model.mockResolvedValue(state);
    await look(1);
  }
  expect(h.sweep).not.toHaveBeenCalled();
  expect(await note()).toBe('waits');
  h.model.mockResolvedValue('ready');
  await look(2);
  expect(started()).toEqual([['daily', ['1']]]);
});

it.each(['parked', 'failed'] as const)('starts no second one after one that is %s', async (status) => {
  await endSetup();
  await ran();
  await look();
  await ran({ kind: 'daily', status, startedAt: at(1) });
  await ran({ startedAt: at(47) });
  await look(48);
  expect(h.sweep).toHaveBeenCalledOnce();
  expect(await note()).toBe('ordered');
});

it('leaves it to the schedule when the planned one comes within three hours, and beside one that runs', async () => {
  await endSetup();
  await ran();
  h.nextDaily = at(180).toISOString();
  await look();
  expect(await note()).toBe('passed');
  await ran({ customerId: 'act_2' });
  await ran({ customerId: 'act_2', kind: 'daily', status: 'running' });
  h.nextDaily = '2026-12-22T06:20:00.000Z';
  await look(1);
  expect(h.sweep).not.toHaveBeenCalled();
});

it('starts none when nobody can write the report: shadow mode, or no agent service', async () => {
  await endSetup();
  await ran();
  await look(0, { ...env, MADISON_SHADOW: 'on' });
  await look(0, { ...env, MADISON_AGENT_URL: '' });
  expect(h.sweep).not.toHaveBeenCalled();
  expect(await note()).toBeUndefined();
});

it('goes on with the next ad account when the database fails for one, and says it in one line', async () => {
  await endSetup();
  await ran();
  await ran({ customerId: 'act_2' });
  h.model.mockRejectedValueOnce(new Error('connection refused'));
  await look();
  expect(started()).toEqual([['daily', ['act_2']]]);
  expect(logger.warn).toHaveBeenCalledOnce();
  await look(1);
  expect(started().at(-1)).toEqual(['daily', ['1']]);
});

it('knows an ad account of the first hours by its good hourly checks alone', async () => {
  const isOld = (customerId: string) => hadGoodHourly(db, { workspaceId: 'own', customerId, before: at(-12 * 60) });
  await ran({ startedAt: at(-11 * 60) });
  await ran({ startedAt: at(-25 * 60), status: 'failed' });
  await ran({ startedAt: at(-25 * 60), kind: 'daily' });
  await ran({ startedAt: at(-25 * 60), customerId: 'act_2' });
  expect(await isOld('1')).toBe(false);
  expect(await isOld('act_2')).toBe(true);
});
