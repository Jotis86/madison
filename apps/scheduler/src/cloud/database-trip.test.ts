import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type * as Pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The Worker's own handlers, on the real pool of core's database code and on a real Postgres engine with the real migrations. Only the
// connections are stand-ins: they count themselves and the questions that they carry.

const QUESTION = 'select 1';

const h = vi.hoisted(() => ({
  engine: null as unknown as PGlite,
  connections: 0,
  asked: [] as string[],
  /** What the database does with the measured question. */
  answer: 'soon' as 'soon' | 'error' | 'late error' | 'never',
  /** Without the measurement, as a run was before it. */
  off: false,
}));
vi.mock('pg', async (original) => {
  const real = await original<{ default: typeof Pg }>();
  const { EventEmitter } = await import('node:events');
  type Config = string | { text: string; values?: unknown[]; rowMode?: 'array' };
  type Callback = (error: Error | null, result?: unknown) => void;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const run = async (config: Config, values?: unknown[]) => {
    const { text, rowMode, values: own } = typeof config === 'string' ? { text: config, rowMode: undefined, values: undefined } : config;
    h.asked.push(text);
    if (text === 'select 1') {
      if (h.answer === 'never') await new Promise(() => {});
      if (h.answer !== 'error') await wait(h.answer === 'soon' ? 30 : 1_100);
      if (h.answer !== 'soon') throw new Error('the database is away');
    }
    const { rows, affectedRows } = await h.engine.query(text, values ?? own ?? [], { rowMode });
    return { rows, rowCount: affectedRows ?? rows.length, fields: [], command: '' };
  };
  class Connection extends EventEmitter {
    _queryable = true;
    _ending = false;
    connect = (done: Callback) => {
      h.connections++;
      setImmediate(done, null);
    };
    query = (config: Config, values?: unknown[] | Callback, done?: Callback) => {
      const callback = typeof values === 'function' ? values : done;
      const answer = run(config, Array.isArray(values) ? values : undefined);
      if (!callback) return answer;
      answer.then((result) => callback(null, result), callback);
    };
    end = (done?: () => void) => {
      done?.();
      return Promise.resolve();
    };
  }
  class Pool extends real.default.Pool {
    constructor(options: Pg.PoolConfig) {
      super({ ...options, Client: Connection } as never);
    }
  }
  return { ...real, Pool, default: { ...real.default, Pool } };
});
vi.mock('cloudflare:workers', () => ({ WorkflowEntrypoint: class {} }));
vi.mock('./kill-switch', () => ({ hourlyKillSwitch: async () => null }));
vi.mock('./database-trip', async (original) => {
  const real = await original<typeof import('./database-trip')>();
  const logDatabaseTrip: typeof real.logDatabaseTrip = async (...call) => (h.off ? undefined : real.logDatabaseTrip(...call));
  return { ...real, logDatabaseTrip };
});

import { withRequestDatabase } from '@madison/core/db/request-database';
import { MADISON_ROLES, tenantStatements } from '@madison/core/db/roles';
import worker from '../../worker/index';
import { logDatabaseTrip } from './database-trip';
import { ROUTINES_CRON, type SchedulerBindings } from './entry';

const bindings = {
  MADISON_MODE: 'cloud',
  ZERNIO_URL: 'https://zernio.test',
  // A made-up key of the right shape.
  MADISON_SECRET_KEY: 'ab'.repeat(32),
  HYPERDRIVE: { connectionString: 'postgres://h' },
  SWEEPS: { sendBatch: vi.fn() },
} as unknown as SchedulerBindings;

const NOW = Date.parse('2026-12-21T14:00:00Z');
const message = (
  body: object = {
    v: 1,
    workspaceId: 'acme',
    customerId: '1100000000',
    hour: new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString(),
    kinds: ['hourly'],
  },
) => ({
  id: 'm1',
  body,
  attempts: 1,
  ack: vi.fn(),
  retry: vi.fn(),
});
const check = async (one = message()) => {
  await worker.queue({ queue: 'sweeps', messages: [one] }, bindings, { waitUntil: () => {} });
  return one;
};
const RUNS = {
  minute: () => worker.scheduled({ scheduledTime: NOW, cron: ROUTINES_CRON }, bindings),
  hour: () => worker.scheduled({ scheduledTime: NOW, cron: '0 * * * *' }, bindings),
  check: async () => {
    const one = await check();
    expect([one.ack.mock.calls.length, one.retry.mock.calls.length]).toEqual([1, 0]);
  },
};
type Run = keyof typeof RUNS;

const printed = vi.spyOn(console, 'log');
const lines = () =>
  printed.mock.calls
    .map(([line]) => JSON.parse(line as string) as Record<string, unknown>)
    .filter(({ message: text }) => text === 'Trip to the database');
/** What one call of the Worker asked, on how many connections, and the lines that it logged of the trip. */
async function seen(run: Run, how: { off?: boolean; answer?: typeof h.answer } = {}) {
  Object.assign(h, { off: false, answer: 'soon', ...how, connections: 0, asked: [] });
  printed.mockClear();
  await RUNS[run]();
  return { asked: [...h.asked], connections: h.connections, lines: lines() };
}

beforeAll(async () => {
  h.engine = new PGlite();
  await h.engine.exec(
    'create role madison_tenant nologin; create role madison_scheduler; create role madison_web; create role madison_staff;',
  );
  await migrate(drizzle(h.engine, { casing: 'snake_case' }), {
    migrationsFolder: fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url)),
  });
  await h.engine.exec('grant select, insert, update, delete on all tables in schema public to madison_scheduler;');
  for (const statement of tenantStatements(MADISON_ROLES)) await h.engine.exec(statement);
  await h.engine
    .exec(`insert into madison_workspaces (id, name, slug, created_at, updated_at) values ('acme', 'Acme', 'acme', now(), now());
    set role madison_scheduler;`);
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
  // The check of the login holds for a minute: with it out of the way each run asks the same.
  await RUNS.check();
}, 60_000);
beforeEach(() => {
  Object.assign(h, { off: false, answer: 'soon', connections: 0, asked: [] });
});
afterAll(() => vi.restoreAllMocks());

describe.each(['minute', 'hour', 'check'] as const)('a run of the kind %s', (run) => {
  it('logs one line with the kind of the run and the time, and nothing of a workspace', async () => {
    const { lines: said } = await seen(run);
    expect(said).toEqual([
      {
        level: 'INFO',
        message: 'Trip to the database',
        timestamp: expect.any(String),
        environment: expect.any(String),
        run,
        ms: expect.any(Number),
      },
    ]);
    // The answer takes 30 ms here. A timer can end one ms early.
    expect(said[0]!.ms).toBeGreaterThanOrEqual(29);
    expect(said[0]!.ms).toBeLessThan(1_000);
  });

  it('asks one question more than without it, after its first answer, and opens no connection for it', async () => {
    const before = await seen(run, { off: true });
    const { asked, connections } = await seen(run);
    expect(before.asked.length).toBeGreaterThan(0);
    expect(before.lines).toEqual([]);
    expect(asked.filter((text) => text === QUESTION)).toHaveLength(1);
    expect(asked.indexOf(QUESTION)).toBeGreaterThan(0);
    expect(asked.filter((text) => text !== QUESTION)).toEqual(before.asked);
    expect([before.connections, connections]).toEqual([1, 1]);
  });

  it('does the same work without a line when the question fails', async () => {
    const before = await seen(run, { off: true });
    const { asked, lines: said } = await seen(run, { answer: 'error' });
    expect(said).toEqual([]);
    expect(asked).toContain(QUESTION);
    expect(asked.filter((text) => text !== QUESTION)).toEqual(before.asked);
  });
});

it('goes on after a second without an answer, and an error that comes later is caught', async () => {
  const before = await seen('check', { off: true });
  for (const answer of ['never', 'late error'] as const) {
    const started = Date.now();
    const { asked, lines: said } = await seen('check', { answer });
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(said).toEqual([]);
    expect(asked).toContain(QUESTION);
    expect(asked.filter((text) => text !== QUESTION)).toEqual(before.asked);
  }
  // An error that nobody catches fails this file.
  await new Promise((resolve) => setTimeout(resolve, 200));
});

it('asks nothing where no connection is open: a message with a wrong body, and a run that had no answer yet', async () => {
  expect((await check(message({ v: 1 }))).ack).toHaveBeenCalledOnce();
  await withRequestDatabase('postgres://h', () => logDatabaseTrip('check', { info: vi.fn() }));
  expect([h.connections, h.asked]).toEqual([0, []]);
});
