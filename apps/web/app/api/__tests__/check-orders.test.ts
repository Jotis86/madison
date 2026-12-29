import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// "Run now" in the cloud, with the real statements on the real migrations: one order per kind, ad account and hour.

const h = vi.hoisted(() => ({
  db: null as unknown,
  workspace: 'w1',
  nextDaily: '2026-12-22T06:00:00.000Z' as string | null,
  numbers: vi.fn(),
}));
vi.mock('@madison/core/db', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('@madison/core/madison/active-workspace', () => ({
  activeCompanyConfig: () => ({
    accounts: [
      { platform: 'google', customerId: '1' },
      { platform: 'meta', customerId: '2' },
    ],
  }),
  activeWorkspaceId: () => h.workspace,
}));
vi.mock('@madison/core/madison/services/ad-numbers', () => ({ hasAdNumbers: h.numbers }));
vi.mock('@madison/core/madison/config', async (original) => ({
  ...(await original<object>()),
  madisonAccount: (customerId: string) => ({ customerId }),
}));
vi.mock('@madison/core/madison/user-rules/zernio-rules-api', () => ({ ownRulesApis: () => ({ api: 'the api' }) }));
vi.mock('@madison/core/madison/setup/next-runs', () => ({ nextRunsNow: () => ({ daily: h.nextDaily }) }));
vi.mock('@madison/core/madison/services/require-model', () => ({ requireModel: async () => {} }));
vi.mock('@madison/core/madison/setup/read-setup', () => ({ readModelLogin: async () => ({ claude: { state: 'ok' } }) }));

import { madisonRulesSetup } from '@madison/core/db/schema/madison-rules-setup';
import { madisonSecrets } from '@madison/core/db/schema/madison-secrets';
import { madisonSweeps } from '@madison/core/db/schema/madison-sweeps';
import { nextSweepPlace } from '@madison/core/madison/repositories/ended-sweeps';
import { dropSweepOrders, firstDailyKey, readFirstOrders, readSweepOrders } from '@madison/core/madison/repositories/sweep-orders';
import { findFirstGoodSweeps } from '@madison/core/madison/repositories/sweeps.repository';
import { hadFirstChecks, startFirstChecks } from '@madison/core/madison/services/first-check';
import {
  queueFirstCheck,
  queueFirstDaily,
  queueSweep,
  setCloudSweepQueue,
  type SweepOrder,
} from '@madison/core/madison/services/sweep-queue';
import { markSetupDone } from '@madison/core/madison/setup/setup-done';
import type { MadisonDb } from '@madison/core/madison/types';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const NOW = new Date('2026-12-21T14:20:00Z');
const sent: string[] = [];
const press = (input: Partial<Parameters<typeof queueSweep>[0]> = {}) => queueSweep({ kind: 'hourly', now: NOW, ...input });

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../../packages/core/drizzle', import.meta.url)) });
  h.db = db;
}, 60_000);
beforeEach(async () => {
  await pg.execute(sql`delete from madison_state`);
  await pg.execute(sql`delete from madison_sweeps`);
  await pg.execute(sql`delete from madison_rules_setup`);
  h.workspace = 'w1';
  sent.length = 0;
  setCloudSweepQueue(async (orders) => void sent.push(...orders.map((one) => `${one.workspaceId} ${one.kinds[0]} ${one.customerId}`)));
});
afterAll(() => setCloudSweepQueue(null));

it('takes one order an hour for each kind and ad account of a workspace, whatever the number of presses', async () => {
  const presses = await Promise.allSettled([press(), press(), press()]);
  expect(presses.map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
  expect([...sent].sort()).toEqual(['w1 hourly 1', 'w1 hourly 2']);
  expect(await press({ platform: 'google' })).toEqual({ since: { google: '2026-12-21T14:00:00.000Z' } });
  expect(sent).toHaveLength(2);
  sent.length = 0;
  await press({ kind: 'daily', platform: 'google' });
  await press({ now: new Date('2026-12-21T15:15:00Z') });
  h.workspace = 'w2';
  await press({ platform: 'meta' });
  expect(sent).toEqual(['w1 daily 1', 'w1 hourly 1', 'w1 hourly 2', 'w2 hourly 2']);
});

it('starts a daily or weekly check by hand while fewer than two ran in the last 20 hours, and always leaves a place for the planned one', async () => {
  const of = { workspaceId: 'w1', customerId: '1', kind: 'daily' as const };
  const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
  const ran = async (hours: number, more: Partial<typeof madisonSweeps.$inferInsert> = {}) =>
    db.insert(madisonSweeps).values({ ...of, trigger: 'cron', status: 'ok', startedAt: ago(hours), ...more });
  const daily = () => press({ kind: 'daily', platform: 'google' });

  // The planned one of yesterday, and what does not count: another kind, account or workspace, and one that died.
  await ran(23);
  await ran(1, { kind: 'weekly' });
  await ran(1, { customerId: '2' });
  await ran(1, { workspaceId: 'w2' });
  await ran(1, { status: 'failed', error: 'abandoned: closed after 20 minutes' });
  await ran(15);
  await daily();
  expect(sent).toEqual(['w1 daily 1']);

  await pg.execute(sql`delete from madison_state`);
  // A check that ran and failed takes a place too.
  await ran(5, { status: 'failed', error: 'Zernio 500' });
  const refused = (next: string) => ({
    status: 409,
    message: `This check ran twice in the last 20 hours.${next}`,
    details: { reason: 'ran-enough' },
  });
  await expect(daily()).rejects.toMatchObject(refused(' The next one starts by itself at 2026-12-22 06:00 UTC.'));
  h.nextDaily = null;
  await expect(daily()).rejects.toMatchObject(refused(' You can start one again at 2026-12-21 19:21 UTC.'));
  expect(sent).toHaveLength(1);
  // The person can start one at that minute, and not a minute before.
  await expect(press({ kind: 'daily', platform: 'google', now: new Date('2026-12-21T19:20:00Z') })).rejects.toMatchObject({ status: 409 });
  await press({ kind: 'daily', platform: 'google', now: new Date('2026-12-21T19:21:00Z') });
  expect(sent).toHaveLength(2);

  // The planned one has the third place; after it, the next one waits until the first of the three is 20 hours old.
  const place = (more = {}) => nextSweepPlace(db, { ...of, now: NOW, ...more });
  expect(await place()).toBeNull();
  await ran(2);
  expect(await place()).toEqual(new Date('2026-12-21T19:21:00Z'));
  expect(await place({ now: new Date('2026-12-21T19:21:00Z') })).toBeNull();
  expect(await place({ kind: 'weekly' })).toBeNull();
  // The hourly check has no such limit.
  for (const hours of [2, 3, 4, 5]) await ran(hours, { kind: 'hourly' });
  expect(await place({ kind: 'hourly' })).toBeNull();
  await press({ platform: 'google' });
  expect(sent).toEqual(['w1 daily 1', 'w1 daily 1', 'w1 hourly 1']);

  // Not in the hour of the last one either.
  await pg.execute(sql`delete from madison_sweeps`);
  await ran(20 - 1 / 6);
  await ran(1 / 6);
  expect(await daily()).toEqual({ since: { google: '2026-12-21T14:10:00.000Z' } });
  expect(sent).toHaveLength(3);
});

it('starts the first check of the set-up once, for two saves and a press, and none where a check ran before', async () => {
  await Promise.all([startFirstChecks(), startFirstChecks()]);
  await startFirstChecks();
  expect([...sent].sort()).toEqual(['w1 hourly 1', 'w1 hourly 2']);
  // The first one ran, and the person comes back some hours later for the last press.
  await pg.execute(sql`delete from madison_state`);
  sent.length = 0;
  await db.insert(madisonSweeps).values({
    workspaceId: 'w1',
    customerId: '1',
    kind: 'hourly',
    trigger: 'cron',
    status: 'ok',
    startedAt: new Date(Date.now() - 5 * 3_600_000),
  });
  await startFirstChecks();
  expect(sent).toEqual(['w1 hourly 2']);
  // The set-up goes on when the queue does not take it.
  await pg.execute(sql`delete from madison_state`);
  setCloudSweepQueue(null);
  await expect(startFirstChecks()).resolves.toBeUndefined();
});

it('knows that the first check ran once each ad account had one that ended, well or not', async () => {
  const check = { workspaceId: 'w1', kind: 'hourly' as const, trigger: 'cron' as const, startedAt: new Date() };
  expect(await hadFirstChecks()).toBe(false);
  await db.insert(madisonSweeps).values({ ...check, customerId: '1', status: 'ok' });
  await db.insert(madisonSweeps).values({ ...check, customerId: '2', status: 'running' });
  await db.insert(madisonSweeps).values({ ...check, customerId: '2', kind: 'daily', status: 'ok' });
  await db.insert(madisonSweeps).values({ ...check, customerId: '2', workspaceId: 'w2', status: 'ok' });
  expect(await hadFirstChecks()).toBe(false);
  await pg.execute(sql`update madison_sweeps set status = 'failed' where status = 'running'`);
  expect(await hadFirstChecks()).toBe(true);
  h.db = null;
  expect(await hadFirstChecks()).toBe(false);
  h.db = db;
});

it('starts one more first check when the alerts were made after the first one began, once', async () => {
  const startedAt = new Date();
  const checked = { workspaceId: 'w1', kind: 'hourly' as const, trigger: 'cron' as const, status: 'ok' as const, startedAt };
  await db.insert(madisonSweeps).values(['1', '2'].map((customerId) => ({ ...checked, customerId })));
  const rules = (customerId: string, minutes: number) => ({
    workspaceId: 'w1',
    customerId,
    platform: 'google' as const,
    state: 'ready' as const,
    updatedAt: new Date(startedAt.getTime() + minutes * 60_000),
  });
  await db.insert(madisonRulesSetup).values([rules('1', 2), rules('2', -2)]);
  await startFirstChecks();
  await startFirstChecks();
  expect(sent).toEqual(['w1 hourly 1']);
});

it('starts one more check after one that died in the hour, and only one', async () => {
  await press({ platform: 'google', now: new Date('2026-12-21T14:01:00Z') });
  const startedAt = new Date('2026-12-21T14:02:00Z');
  await db.insert(madisonSweeps).values({
    workspaceId: 'w1',
    customerId: '1',
    kind: 'hourly',
    trigger: 'cron',
    status: 'failed',
    error: 'abandoned: closed after 20 minutes',
    startedAt,
  });
  await Promise.all([press({ platform: 'google' }), press({ platform: 'google' })]);
  await press({ platform: 'google' });
  expect(sent).toEqual(['w1 hourly 1', 'w1 hourly 1']);
});

it('forgets the orders of a message that the queue dropped, of its hour, account and workspace only', async () => {
  await press();
  await press({ kind: 'daily', platform: 'google' });
  h.workspace = 'w2';
  await press({ platform: 'google' });
  const drop = (hour: string) => dropSweepOrders(db, { workspaceId: 'w1', customerId: '1', kinds: ['hourly', 'weekly'], hour });
  const left = async (workspace: string) => Object.keys(await readSweepOrders(db, workspace)).sort();
  await drop('2026-12-21T13:00:00.000Z');
  expect(await left('w1')).toEqual(['daily:1', 'hourly:1', 'hourly:2']);
  await drop('2026-12-21T14:00:00.000Z');
  expect(await left('w1')).toEqual(['daily:1', 'hourly:2']);
  expect(await left('w2')).toEqual(['hourly:1']);
  expect(await left('w3')).toEqual([]);
});

it('says for a minute after the set-up of a self-hosted install that its first checks start', async () => {
  const at = (seconds: number) =>
    readFirstOrders(db, { workspaceId: 'w1', customerIds: ['1', '2'], now: new Date(NOW.getTime() + seconds * 1000) });
  expect(await at(0)).toEqual({});
  const done = (workspace: string) =>
    pg.execute(
      sql`insert into madison_state (customer_id, workspace_id, created_at, updated_at) values ('install:setup-done', ${workspace}, ${NOW.toISOString()}, now())`,
    );
  await done('w2');
  expect(await at(5)).toEqual({});
  await done('w1');
  expect(await at(59)).toEqual({ 'hourly:1': '2026-12-21T14:00:00.000Z', 'hourly:2': '2026-12-21T14:00:00.000Z' });
  expect(await at(60)).toEqual({});
});

it('goes on saying so for the second ad account while the first one is checked, and for a moment after', async () => {
  const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
  // The view of one platform asks for its own account only.
  const orders = (seconds: number) => readFirstOrders(db, { workspaceId: 'w1', customerIds: ['2'], now: at(seconds) });
  const ran = (startedAt: Date, finishedAt: Date | null, workspaceId = 'w1') =>
    db.insert(madisonSweeps).values({
      workspaceId,
      customerId: '1',
      kind: 'hourly',
      trigger: 'manual',
      status: finishedAt ? 'ok' : 'running',
      startedAt,
      finishedAt,
    });
  await pg.execute(
    sql`insert into madison_state (customer_id, workspace_id, created_at, updated_at) values ('install:setup-done', 'w1', ${NOW.toISOString()}, now())`,
  );
  // An older check, and one of another workspace, say nothing.
  await ran(at(-300), at(30));
  await ran(at(1), null, 'w2');
  expect(await orders(80)).toEqual({});
  await ran(at(2), null);
  expect(await orders(200)).toEqual({ 'hourly:2': '2026-12-21T14:00:00.000Z' });
  await db
    .update(madisonSweeps)
    .set({ status: 'ok', finishedAt: at(240) })
    .where(eq(madisonSweeps.startedAt, at(2)));
  expect(await orders(299)).toEqual({ 'hourly:2': '2026-12-21T14:00:00.000Z' });
  expect(await orders(300)).toEqual({});
});

it('finds the first check of each ad account that ended well, however many failed since', async () => {
  const at = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
  const ran = (hours: number, status: 'ok' | 'failed' | 'parked' | 'running', customerId = '1', workspaceId = 'w1') =>
    db.insert(madisonSweeps).values({ workspaceId, customerId, kind: 'hourly', trigger: 'cron', status, startedAt: at(hours) });
  const found = async () => Object.fromEntries(await findFirstGoodSweeps(db, { workspaceId: 'w1' }));
  await ran(0, 'running');
  await ran(1, 'failed');
  await ran(2, 'parked');
  await ran(5, 'ok', '1', 'w2');
  expect(await found()).toEqual({});
  await ran(300, 'ok');
  await ran(301, 'ok');
  await ran(3, 'ok', '2');
  await db.insert(madisonSweeps).values(
    Array.from({ length: 220 }, (_, index) => ({
      workspaceId: 'w1',
      customerId: '1',
      kind: 'hourly' as const,
      trigger: 'cron' as const,
      status: 'failed' as const,
      startedAt: at(4 + index),
    })),
  );
  expect(await found()).toEqual({ 1: at(301), 2: at(3) });
});

it('gives back only the orders that the queue did not take', async () => {
  await press({ kind: 'daily' });
  setCloudSweepQueue(async () => {
    throw new Error('queue down');
  });
  await expect(press()).rejects.toThrow('queue down');
  setCloudSweepQueue(async (orders) => void sent.push(...orders.map(({ customerId }) => customerId)));
  sent.length = 0;
  await press();
  expect(sent).toEqual(['1', '2']);
  await press({ kind: 'daily' });
  expect(sent).toEqual(['1', '2']);
});

it('gives the first order back when the second one could not be stored', async () => {
  let inserts = 0;
  h.db = new Proxy(db, {
    get(target, name) {
      if (name === 'insert' && ++inserts === 2) throw new Error('connection lost');
      const value = Reflect.get(target, name) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  try {
    await expect(press()).rejects.toThrow('connection lost');
  } finally {
    h.db = db;
  }
  expect(sent).toEqual([]);
  await press();
  expect([...sent].sort()).toEqual(['w1 hourly 1', 'w1 hourly 2']);
});

describe('the check that reads the first alerts of an ad account', () => {
  const orders: SweepOrder[] = [];
  const first = (minutes = 0) => queueFirstCheck({ platform: 'google', customerId: '1', now: new Date(NOW.getTime() + minutes * 60_000) });
  const ran = (values: Partial<typeof madisonSweeps.$inferInsert> = {}) =>
    db
      .insert(madisonSweeps)
      .values({ workspaceId: 'w1', customerId: '1', kind: 'hourly', trigger: 'cron', status: 'ok', startedAt: NOW, ...values });
  beforeEach(() => {
    orders.length = 0;
    setCloudSweepQueue(async (all) => void orders.push(...all));
  });

  it('is the one of the hour when none ran yet, and an order that waits is enough', async () => {
    await first();
    await first(1);
    expect(orders).toEqual([{ v: 1, workspaceId: 'w1', customerId: '1', hour: '2026-12-21T14:00:00.000Z', kinds: ['hourly'] }]);
  });

  it('is one more after a check of this hour, once a day, also with presses at the same time and another login', async () => {
    await ran();
    await Promise.all([first(1), first(1), first(2)]);
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({ customerId: '1', kinds: ['hourly'], after: expect.stringMatching(/^2026-12-21T14:2[12]/) });
    await ran({ startedAt: new Date(NOW.getTime() + 5 * 60_000) });
    await first(10);
    expect(orders).toHaveLength(1);
    await ran({ startedAt: new Date(NOW.getTime() + 24 * 3_600_000) });
    await first(24 * 60 + 1);
    expect(orders).toHaveLength(2);
    // Another workspace has its own.
    h.workspace = 'w2';
    await ran({ workspaceId: 'w2' });
    await first(1);
    expect(orders).toHaveLength(3);
  });

  it('is one more while a check runs, which may have read the alerts before they were there', async () => {
    await ran({ status: 'running' });
    await first(1);
    expect(orders).toEqual([expect.objectContaining({ after: '2026-12-21T14:21:00.000Z' })]);
  });

  it('can be asked again when the queue did not take it', async () => {
    await ran();
    setCloudSweepQueue(async () => {
      throw new Error('queue down');
    });
    await expect(first(1)).rejects.toThrow('queue down');
    setCloudSweepQueue(async (all) => void orders.push(...all));
    await first(2);
    expect(orders).toHaveLength(1);
  });
});

describe('the first daily check of a new ad account', () => {
  const orders: SweepOrder[] = [];
  const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
  const ask = (minutes = 0) =>
    queueFirstDaily(db, { workspaceId: h.workspace, customerId: '1', now: at(minutes), settings: {}, hasNumbers: h.numbers });
  const note = async () => (await readSweepOrders(db, 'w1'))[firstDailyKey('1')];
  const ran = (values: Partial<typeof madisonSweeps.$inferInsert> = {}) =>
    db
      .insert(madisonSweeps)
      .values({ workspaceId: 'w1', customerId: '1', kind: 'hourly', trigger: 'cron', status: 'ok', startedAt: at(-1), ...values });
  const giveModel = () => db.insert(madisonSecrets).values({ workspaceId: 'w1', name: 'anthropic-api-key', sealed: 'x', last4: 'x' });
  const EARLY = { v: 1, workspaceId: 'w1', customerId: '1', hour: '2026-12-21T14:00:00.000Z', kinds: ['daily'], early: true };

  beforeEach(async () => {
    await pg.execute(sql`delete from madison_secrets`);
    orders.length = 0;
    h.numbers.mockReset().mockResolvedValue(true);
    h.nextDaily = '2026-12-22T06:00:00.000Z';
    setCloudSweepQueue(async (all) => void orders.push(...all));
  });

  it('starts once after the first good hourly check, for ten calls at the same time, and shows as an order that waits', async () => {
    await Promise.all([markSetupDone(), giveModel(), ran()]);
    const started = await Promise.all(Array.from({ length: 10 }, () => ask()));
    expect(started.filter(Boolean)).toHaveLength(1);
    expect(orders).toEqual([EARLY]);
    expect(await note()).toBe('ordered');
    // The page says that it waits, also when it went back into the next hour. Until then a press of a person starts no other one.
    const minutes = [0, 30, 70];
    for (const minute of minutes) await press({ kind: 'daily', platform: 'google', now: at(minute) });
    await ran({ startedAt: at(47) });
    expect(await ask(48)).toBe(false);
    expect(orders).toHaveLength(1);
  });

  it('starts none for an ad account with old good checks and no note, as on the day that this version comes', async () => {
    await Promise.all([markSetupDone(), giveModel(), ran(), ran({ startedAt: at(-181) })]);
    expect(await ask()).toBe(false);
    // Also in the later hours, and with the last press of the set-up.
    await ran({ startedAt: at(59) });
    expect(await ask(60)).toBe(false);
    await startFirstChecks();
    expect(orders.filter(({ kinds }) => kinds[0] === 'daily')).toEqual([]);
    expect(h.numbers).not.toHaveBeenCalled();
    // The note ends the reads of the later hours.
    expect(await note()).toBe('passed');
  });

  it('starts the one of an ad account whose first look failed, at the check of the next hour', async () => {
    await Promise.all([markSetupDone(), giveModel(), ran({ startedAt: at(-61) }), ran()]);
    expect(await ask()).toBe(true);
    expect(await note()).toBe('ordered');
  });

  it('waits for the end of the set-up and for a model, and starts at the next look', async () => {
    await ran();
    expect(await ask()).toBe(false);
    expect(await note()).toBe('waits');
    await markSetupDone();
    expect(await ask(1)).toBe(false);
    expect(await note()).toBe('waits');
    await giveModel();
    // The last hourly check did not end well: what it could not read, a daily one cannot read either.
    await ran({ startedAt: at(47), status: 'parked' });
    expect(await ask(48)).toBe(false);
    await ran({ startedAt: at(107) });
    expect(await ask(108)).toBe(true);
    expect(orders).toEqual([{ ...EARLY, hour: '2026-12-21T16:00:00.000Z' }]);
  });

  it('waits while Zernio has no numbers of the ad account, or does not say it, and starts at the next look that finds some', async () => {
    await Promise.all([markSetupDone(), giveModel(), ran()]);
    h.numbers.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('no answer'));
    expect(await ask()).toBe(false);
    await expect(ask(60)).rejects.toThrow('no answer');
    expect(await note()).toBe('waits');
    expect(orders).toEqual([]);
    expect(await ask(120)).toBe(true);
    expect(orders).toHaveLength(1);
  });

  it('leaves it to the planned one when Zernio never has numbers, as with campaigns that did not run for a long time', async () => {
    await Promise.all([markSetupDone(), giveModel(), ran()]);
    h.numbers.mockResolvedValue(false);
    expect(await ask()).toBe(false);
    h.nextDaily = '2026-12-21T17:20:00.000Z';
    expect(await ask(60)).toBe(false);
    expect(await note()).toBe('passed');
    expect(h.numbers).toHaveBeenCalledOnce();
    expect(orders).toEqual([]);
  });

  it('starts with "Open Madison" when the first check ended before that press', async () => {
    await Promise.all([giveModel(), ran({ startedAt: new Date(Date.now() - 60_000) })]);
    h.nextDaily = new Date(Date.now() + 9 * 3_600_000).toISOString();
    await startFirstChecks();
    const daily = () => orders.filter(({ kinds }) => kinds[0] === 'daily').map(({ customerId }) => customerId);
    expect(daily()).toEqual([]);
    expect(await note()).toBe('waits');
    await markSetupDone();
    await startFirstChecks();
    await startFirstChecks();
    expect(daily()).toEqual(['1']);
    expect(h.numbers.mock.calls).toEqual([
      [{ client: 'the api', config: { customerId: '1' }, now: expect.any(Date), stop: expect.any(AbortSignal) }],
    ]);
  });

  it.each([
    ['comes within three hours', '2026-12-21T17:20:00.000Z'],
    ['is off', null],
  ])('leaves it to the schedule when the planned one %s', async (_name, next) => {
    await Promise.all([markSetupDone(), giveModel(), ran()]);
    h.nextDaily = next;
    expect(await ask()).toBe(false);
    expect(await note()).toBe('passed');
    h.nextDaily = '2026-12-22T17:20:00.000Z';
    expect(await ask(60)).toBe(false);
    expect(orders).toEqual([]);
  });

  it('starts when the planned one is more than three hours away', async () => {
    await Promise.all([markSetupDone(), giveModel(), ran()]);
    h.nextDaily = '2026-12-21T17:21:00.000Z';
    expect(await ask()).toBe(true);
  });

  it.each(['running', 'ok', 'parked', 'failed'] as const)('starts none beside or after a daily check that is %s', async (status) => {
    await Promise.all([markSetupDone(), ran()]);
    expect(await ask()).toBe(false);
    await giveModel();
    await ran({ kind: 'daily', status });
    expect(await ask(1)).toBe(false);
    expect(await note()).toBe('passed');
    expect(orders).toEqual([]);
  });

  it.each(['parked', 'failed'] as const)('starts no second early one after an early one that is %s', async (status) => {
    await Promise.all([markSetupDone(), giveModel(), ran()]);
    expect(await ask()).toBe(true);
    await ran({ kind: 'daily', status, startedAt: at(2) });
    await ran({ startedAt: at(47) });
    expect(await ask(48)).toBe(false);
    expect(await note()).toBe('ordered');
    // Also when no row of it is there: its message was dropped.
    await pg.execute(sql`delete from madison_sweeps where kind = 'daily'`);
    expect(await ask(49)).toBe(false);
    expect(orders).toHaveLength(1);
  });

  it('waits no more when its message was dropped: then a person can start one', async () => {
    await Promise.all([markSetupDone(), giveModel(), ran()]);
    expect(await ask()).toBe(true);
    await dropSweepOrders(db, { workspaceId: 'w1', customerId: '1', kinds: ['daily'], hour: '2026-12-21T14:00:00.000Z' });
    await press({ kind: 'daily', platform: 'google', now: at(5) });
    expect(orders.map(({ early }) => early)).toEqual([true, undefined]);
  });

  it('leaves the first place to a daily check that a person started', async () => {
    await Promise.all([markSetupDone(), giveModel(), ran()]);
    await press({ kind: 'daily', platform: 'google' });
    expect(await ask(1)).toBe(false);
    expect(orders).toHaveLength(1);
    expect(orders[0]).not.toHaveProperty('early');
  });

  it('asks again after an error of the queue, and starts none without a queue', async () => {
    await Promise.all([markSetupDone(), giveModel(), ran()]);
    setCloudSweepQueue(async () => {
      throw new Error('queue down');
    });
    await expect(ask()).rejects.toThrow('queue down');
    expect(await note()).toBe('waits');
    setCloudSweepQueue(null);
    expect(await ask(1)).toBe(false);
    setCloudSweepQueue(async (all) => void orders.push(...all));
    expect(await ask(2)).toBe(true);
    expect(orders).toHaveLength(1);
  });

  it('starts none in a workspace that staff stopped, and asks again later', async () => {
    await Promise.all([markSetupDone(), giveModel(), ran()]);
    const settings = { MADISON_MODE: 'cloud', MADISON_SERVICE_STOPPED: '1' };
    expect(await queueFirstDaily(db, { workspaceId: 'w1', customerId: '1', now: NOW, settings, hasNumbers: h.numbers })).toBe(false);
    expect(h.numbers).not.toHaveBeenCalled();
    expect(await note()).toBe('waits');
    expect(await ask(1)).toBe(true);
  });
});
