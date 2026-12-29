import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

// The daily check that a self-hosted Madison missed while it was stopped, with the real statements on the real migrations and the real
// schedule. Only the check itself is made up: it writes its row, as the real one does before anything else.

const h = vi.hoisted(() => ({
  sweep: vi.fn(),
  model: vi.fn(),
  zone: { name: 'UTC' },
  schedule: { hourly: '7 * * * *', daily: '20 6 * * *' as string | null, weekly: null },
  accounts: [] as Array<{ workspaceId: string; customerId: string; platform: string }>,
}));
vi.mock('./run-scheduled', async (original) => ({
  ...(await original<typeof import('./run-scheduled')>()),
  sweep: h.sweep,
  enabledAccounts: () => h.accounts,
}));
vi.mock('@madison/core/madison/setup/model-state', () => ({ readModelState: h.model }));
vi.mock('@madison/core/madison/services/ad-numbers', () => ({ hasAdNumbers: async () => true }));
vi.mock('@madison/core/madison/schedule', async (original) => ({
  ...(await original<typeof import('@madison/core/madison/schedule')>()),
  SWEEP_CRONS: h.schedule,
  get SCHEDULE_TIME_ZONE() {
    return h.zone.name;
  },
}));

import { madisonState } from '@madison/core/db/schema/madison-state';
import { madisonSweeps } from '@madison/core/db/schema/madison-sweeps';
import { firstDailyKey, takeSweepOrder } from '@madison/core/madison/repositories/sweep-orders';
import { SETUP_DONE } from '@madison/core/madison/setup/setup-done';
import type { MadisonDb } from '@madison/core/madison/types';
import { startFirstDailies } from './first-daily';
import { dailyTurns, startMissedDailies } from './missed-daily';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), flush: async () => undefined };
/** Made-up settings of the process. */
const SETTINGS = {
  MADISON_SHADOW: 'off',
  ZERNIO_STAFF_API_KEY: 'k',
  MADISON_AGENT_URL: 'http://127.0.0.1:8787',
  MADISON_AGENT_TOKEN: 'made-up',
};
const client = { client: true };
const input = (settings: Record<string, string>) => ({
  runtime: { env: settings, withDb: (query: (from: unknown) => unknown) => query(db), createLogger: () => logger } as never,
  client: client as never,
  logger,
});
/** Madison looks at this time, two minutes after its start. It was stopped at 06:20, when the daily check was planned. */
const START = '2026-12-21T09:00:00Z';
const look = (now = START, settings: Record<string, string> = SETTINGS, { startedAt = '', turns = dailyTurns() } = {}) =>
  startMissedDailies({
    ...input(settings),
    startedAt: startedAt ? new Date(startedAt) : new Date(Date.parse(now) - 2 * 60_000),
    turns,
    now: () => new Date(now),
  });
const ran = (startedAt: string, values: Partial<typeof madisonSweeps.$inferInsert> = {}) =>
  db.insert(madisonSweeps).values({
    workspaceId: 'own',
    customerId: '1',
    kind: 'daily',
    trigger: 'cron',
    status: 'ok',
    ...values,
    startedAt: new Date(startedAt),
  });
/** Only the names: a test that fails would print the whole database with the calls themselves. */
const started = () =>
  h.sweep.mock.calls.map(([{ kind, accounts }]) => [kind, ...accounts.map((one: { customerId: string }) => one.customerId)]);

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
beforeEach(async () => {
  vi.resetAllMocks();
  await pg.execute(sql`delete from madison_state`);
  await pg.execute(sql`delete from madison_sweeps`);
  h.model.mockResolvedValue('ready');
  h.sweep.mockImplementation(async ({ kind, now, accounts }) => {
    for (const { customerId } of accounts) await ran(now.toISOString(), { kind, customerId });
    return accounts.map(({ customerId }: { customerId: string }) => ({ customerId, sweepId: `sweep-${customerId}`, status: 'ok' }));
  });
  h.zone.name = 'UTC';
  h.schedule.daily = '20 6 * * *';
  h.accounts = [{ workspaceId: 'own', customerId: '1', platform: 'google' }];
});

it('runs the one that was missed, once, however often Madison starts again that day', async () => {
  await ran('2026-12-20T06:20:00Z');
  expect(await look()).toBe(true);
  expect(started()).toEqual([['daily', '1']]);
  expect(h.sweep.mock.calls[0]![0]).toMatchObject({ client, trigger: 'cron', now: new Date(START) });
  for (const later of ['2026-12-21T09:03:00Z', '2026-12-21T15:00:00Z', '2026-12-22T01:00:00Z']) expect(await look(later)).toBe(true);
  expect(started()).toHaveLength(1);
});

it.each(['ok', 'running', 'failed', 'parked', 'skipped'] as const)(
  'runs none when one started since the planned time: %s',
  async (status) => {
    await ran('2026-12-20T06:20:00Z');
    await ran('2026-12-21T06:20:00Z', { status });
    expect(await look()).toBe(true);
    expect(started()).toEqual([]);
  },
);

it('runs none on a day that has one already, from before the planned time, in the time zone of the schedule', async () => {
  await ran('2026-12-21T02:00:00Z');
  await look();
  expect(started()).toEqual([]);
  // In New York that was the evening before, and the daily check is planned at 11:20 UTC.
  h.zone.name = 'America/New_York';
  await look('2026-12-21T13:00:00Z');
  expect(started()).toHaveLength(1);
});

it('takes the day of the schedule also when the next one has begun in UTC', async () => {
  h.zone.name = 'America/New_York';
  await ran('2026-12-20T11:20:00Z');
  // One in the morning in New York, before the planned one. Madison starts there at nine in the evening of that day.
  await ran('2026-12-21T06:00:00Z');
  await look('2026-12-22T02:00:00Z');
  expect(started()).toEqual([]);
});

it('leaves it to the next planned one when that comes within three hours', async () => {
  await ran('2026-12-20T06:20:00Z');
  h.schedule.daily = '20 6,12 * * *';
  expect(await look('2026-12-21T09:20:00Z')).toBe(true);
  expect(started()).toEqual([]);
  await look('2026-12-21T09:19:00Z');
  expect(started()).toHaveLength(1);
});

it('runs none after midnight for the day before, in the time zone of the schedule: the planned one of the day comes', async () => {
  await ran('2026-12-20T06:20:00Z');
  expect(await look('2026-12-22T01:00:00Z')).toBe(true);
  expect(started()).toEqual([]);
  await look('2026-12-21T23:59:00Z');
  expect(started()).toHaveLength(1);
  // In New York it was planned at 11:20 UTC, and that day ends at 05:00 UTC.
  await pg.execute(sql`delete from madison_sweeps`);
  await ran('2026-12-20T11:20:00Z');
  h.zone.name = 'America/New_York';
  await look('2026-12-22T05:00:00Z');
  expect(started()).toHaveLength(1);
  await look('2026-12-22T04:59:00Z');
  expect(started()).toHaveLength(2);
});

it('leaves a time after the start to the schedule, also when the look comes just after it', async () => {
  await ran('2026-12-20T06:20:00Z');
  expect(await look('2026-12-21T06:21:00Z', SETTINGS, { startedAt: '2026-12-21T06:19:00Z' })).toBe(true);
  // The computer slept from 06:10 to 09:00: the timer of the schedule fires late by itself.
  expect(await look(START, SETTINGS, { startedAt: '2026-12-21T06:10:00Z' })).toBe(true);
  expect(await look('2026-12-21T06:22:00Z', SETTINGS, { startedAt: '2026-12-21T06:20:00Z' })).toBe(true);
  expect(started()).toEqual([]);
  await look('2026-12-21T06:22:00Z', SETTINGS, { startedAt: '2026-12-21T06:20:00.001Z' });
  expect(started()).toHaveLength(1);
});

it('runs none when the daily checks are off, or when none was planned on this day', async () => {
  await ran('2026-12-01T06:20:00Z');
  h.schedule.daily = null;
  expect(await look()).toBe(true);
  // Only on Mondays, and this is a Wednesday.
  h.schedule.daily = '20 6 * * 1';
  expect(await look('2026-12-23T09:00:00Z')).toBe(true);
  expect(started()).toEqual([]);
  await look('2026-12-21T09:00:00Z');
  expect(started()).toHaveLength(1);
});

it('takes no ad account for a missed one that was not there at the planned time', async () => {
  await ran('2026-12-21T08:07:00Z', { kind: 'hourly' });
  await look();
  expect(started()).toEqual([]);
});

it('runs one for an ad account whose planned one was to be the first, and that one was missed', async () => {
  await ran('2026-12-21T05:07:00Z', { kind: 'hourly' });
  await takeSweepOrder(db, { workspaceId: 'own', key: firstDailyKey('1'), order: 'passed' });
  await look();
  expect(started()).toEqual([['daily', '1']]);
});

it('never runs together with the first daily check after an hourly one', async () => {
  await db.insert(madisonState).values({ workspaceId: 'own', customerId: SETUP_DONE });
  await ran('2026-12-20T22:07:00Z', { kind: 'hourly' });
  h.model.mockResolvedValue('none');
  await startFirstDailies({ ...input(SETTINGS), now: new Date('2026-12-20T22:08:00Z') });
  h.model.mockResolvedValue('ready');
  // The person added a model since: the next hourly check starts it.
  await look();
  expect(started()).toEqual([]);
  // It was started, and waits for the check of another ad account before it has its row.
  h.sweep.mockResolvedValueOnce([]);
  await startFirstDailies({ ...input(SETTINGS), now: new Date(START) });
  expect(started()).toHaveLength(1);
  await look('2026-12-21T09:00:10Z');
  expect(started()).toHaveLength(1);
  // On another day it is an ad account as each other one.
  await ran('2026-12-21T09:00:20Z');
  await look('2026-12-22T09:00:00Z');
  expect(started()).toHaveLength(2);
});

it('runs one ad account after the other, and looks again right before each one', async () => {
  h.accounts.push(
    { workspaceId: 'own', customerId: 'act_2', platform: 'meta' },
    { workspaceId: 'own', customerId: '3', platform: 'google' },
  );
  for (const customerId of ['1', 'act_2', '3']) await ran('2026-12-20T06:20:00Z', { customerId });
  h.sweep.mockImplementationOnce(async () => {
    // A person starts the check of the next one in this time.
    await ran('2026-12-21T09:01:00Z', { customerId: 'act_2', trigger: 'manual', status: 'running' });
    return [{ customerId: '1', sweepId: 'sweep-1', status: 'ok' }];
  });
  await look();
  expect(started()).toEqual([
    ['daily', '1'],
    ['daily', '3'],
  ]);
});

it('waits for the agent service, which writes the review, and asks it only when a check was missed', async () => {
  expect(await look()).toBe(true);
  expect(h.model.mock.calls.length).toBe(0);
  await ran('2026-12-20T06:20:00Z');
  h.model.mockResolvedValue('unknown');
  expect(await look()).toBe(false);
  expect(started()).toEqual([]);
  h.model.mockResolvedValue('ready');
  expect(await look()).toBe(true);
  expect(started()).toHaveLength(1);
});

it.each([
  ['with no model yet', 'none', SETTINGS],
  ['with a login that has ended', 'lost', SETTINGS],
  ['in shadow mode', 'unknown', { ...SETTINGS, MADISON_SHADOW: 'on' }],
  ['with no agent service', 'unknown', { ...SETTINGS, MADISON_AGENT_URL: '' }],
])('runs it as the schedule does: %s', async (_, model, settings) => {
  h.model.mockResolvedValue(model);
  await ran('2026-12-20T06:20:00Z');
  expect(await look(START, settings)).toBe(true);
  expect(started()).toHaveLength(1);
});

it('goes on with the next ad account when the check of one cannot begin, and asks again', async () => {
  h.accounts.push({ workspaceId: 'own', customerId: 'act_2', platform: 'meta' });
  for (const customerId of ['1', 'act_2']) await ran('2026-12-20T06:20:00Z', { customerId });
  // As the real one answers when the database refuses the connection: it does not throw.
  h.sweep.mockResolvedValueOnce([{ customerId: '1', sweepId: null, status: 'failed', counts: null, error: 'made up' }]);
  expect(await look()).toBe(false);
  expect(await look('2026-12-21T09:01:00Z')).toBe(true);
  expect(started()).toEqual([
    ['daily', '1'],
    ['daily', 'act_2'],
    ['daily', '1'],
  ]);
});

it('does not ask again for a check that began and failed: it was paid', async () => {
  await ran('2026-12-20T06:20:00Z');
  h.sweep.mockResolvedValueOnce([{ customerId: '1', sweepId: 'sweep-1', status: 'failed', counts: null, error: 'made up' }]);
  expect(await look()).toBe(true);
  expect(started()).toHaveLength(1);
});

it('asks again when it cannot know', async () => {
  await ran('2026-12-20T06:20:00Z');
  h.model.mockRejectedValueOnce(new Error('connection refused'));
  expect(await look()).toBe(false);
  expect(logger.warn).toHaveBeenCalledOnce();
  expect(started()).toEqual([]);
});

/** A promise that the test ends itself. */
const pending = () => {
  let end = () => {};
  const promise = new Promise<void>((resolve) => {
    end = resolve;
  });
  return { promise, end };
};

it('starts nothing while a round of daily checks is on, also when the round failed or has checked this ad account not yet', async () => {
  await ran('2026-12-20T06:20:00Z');
  const turns = dailyTurns();
  const { promise, end } = pending();
  const round = turns.round(() => promise);
  expect(await look(START, SETTINGS, { turns })).toBe(false);
  expect(started()).toEqual([]);
  end();
  await round;
  await expect(turns.round(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
  expect(await look(START, SETTINGS, { turns })).toBe(true);
  expect(started()).toHaveLength(1);
});

it('stops before the next ad account when a round begins, and the round leaves out the one that runs', async () => {
  h.accounts.push({ workspaceId: 'own', customerId: 'act_2', platform: 'meta' });
  for (const customerId of ['1', 'act_2']) await ran('2026-12-20T06:20:00Z', { customerId });
  const turns = dailyTurns();
  const { promise, end } = pending();
  const leftOut: string[][] = [];
  let round = Promise.resolve();
  h.sweep.mockImplementationOnce(async () => {
    round = turns.round((leaveOut) => {
      leftOut.push([...leaveOut]);
      return promise;
    });
    return [{ customerId: '1', sweepId: 'sweep-1', status: 'ok' }];
  });
  expect(await look(START, SETTINGS, { turns })).toBe(false);
  expect(started()).toEqual([['daily', '1']]);
  expect(leftOut).toEqual([['1']]);
  end();
  await round;
  // After the look a person may start each one.
  await turns.round(async (leaveOut) => void leftOut.push([...leaveOut]));
  expect(leftOut[1]).toEqual([]);
});

it('looks once more after the answer of the agent service: a round can begin and end in that time', async () => {
  await ran('2026-12-20T06:20:00Z');
  const turns = dailyTurns();
  h.model.mockImplementationOnce(async () => {
    await turns.round(() => ran('2026-12-21T09:00:10Z', { trigger: 'manual' }));
    return 'ready';
  });
  expect(await look(START, SETTINGS, { turns })).toBe(true);
  expect(started()).toEqual([]);
});

it('does not leave out of a round an ad account whose check could not begin', async () => {
  h.accounts.push({ workspaceId: 'own', customerId: 'act_2', platform: 'meta' });
  for (const customerId of ['1', 'act_2']) await ran('2026-12-20T06:20:00Z', { customerId });
  const turns = dailyTurns();
  const leftOut: string[][] = [];
  h.sweep.mockResolvedValueOnce([{ customerId: '1', sweepId: null, status: 'failed', counts: null, error: 'made up' }]);
  h.sweep.mockImplementationOnce(async () => {
    await turns.round(async (leaveOut) => void leftOut.push([...leaveOut]));
    return [{ customerId: 'act_2', sweepId: 'sweep-2', status: 'ok' }];
  });
  expect(await look(START, SETTINGS, { turns })).toBe(false);
  expect(leftOut).toEqual([['act_2']]);
});
