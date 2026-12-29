import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// The hourly read of the results on a real Postgres engine with the real migrations, through core's own `withWorkspace` and a login that
// row-level security holds, as the scheduler's login is.

const h = vi.hoisted(() => ({ client: null as unknown as PGlite }));
vi.mock('pg', () => {
  type Config = string | { text: string; values?: unknown[]; rowMode?: 'array' };
  const query = async (config: Config, values?: unknown[]) => {
    const { text, rowMode, ...rest } = typeof config === 'string' ? { text: config } : config;
    const { rows, affectedRows } = await h.client.query(text, values ?? (rest as { values?: unknown[] }).values ?? [], { rowMode });
    return { rows, rowCount: affectedRows ?? rows.length, fields: [], command: '' };
  };
  // The engine has one session: a transaction waits for the one before it.
  let before: Promise<void> = Promise.resolve();
  class Pool {
    query = query;
    on = () => this;
    connect = async () => {
      const turn = before;
      let release = () => {};
      before = new Promise((resolve) => (release = resolve));
      await turn;
      const connection = { query, release, on: () => connection };
      return connection;
    };
  }
  return { Pool, default: { Pool } };
});

import { withWorkspace } from '@madison/core/db/client';
import { MADISON_ROLES, tenantStatements } from '@madison/core/db/roles';
import { readAdChangeEnds } from './ad-change-ends';
import { poolWorkspaceReads } from './workspaces';

const CLOUD = { MADISON_MODE: 'cloud' };
const MIGRATIONS = fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url));
const change = (letter: string) => letter.repeat(24);

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://fake/db');
  h.client = new PGlite();
  await h.client.exec(
    'create role madison_tenant nologin; create role madison_scheduler; create role madison_web; create role madison_staff;',
  );
  await migrate(drizzle(h.client, { casing: 'snake_case' }), { migrationsFolder: MIGRATIONS });
  await h.client.exec('grant select, insert, update, delete on all tables in schema public to madison_scheduler;');
  for (const statement of tenantStatements(MADISON_ROLES)) await h.client.exec(statement);
}, 60_000);
afterAll(() => vi.unstubAllEnvs());

let rows = 0;
async function confirmed(workspace: string, letter: string, detail: object) {
  rows += 1;
  const row = { changeId: change(letter), chatId: `chat-${workspace}`, decision: 'approve', status: 504, ...detail };
  await h.client.query(
    `insert into madison_audit (id, workspace_id, action, detail, created_at, updated_at) values ($1, $2, 'ad_change.decided', $3, now() - interval '20 minutes', now())`,
    [`row${rows}`.padEnd(24, '0'), workspace, JSON.stringify(row)],
  );
}
const running = { outcome: 'in_progress', jobId: 'job_1' };

beforeEach(async () => {
  vi.clearAllMocks();
  await h.client.exec(`reset role; delete from madison_audit; delete from madison_workspaces;
    insert into madison_workspaces (id, name, slug, status, created_at, updated_at)
      select w, w, w, case when w = 'stopped' then 'suspended' else 'active' end, now(), now()
      from unnest(array['a', 'b', 'quiet', 'stopped']) w;`);
  await confirmed('a', 'a', running);
  await confirmed('b', 'b', running);
  await confirmed('quiet', 'c', { outcome: 'pushed', status: 200 });
  await confirmed('stopped', 'd', running);
  await h.client.exec('set role madison_scheduler');
});

const ended = async () => {
  await h.client.exec('reset role');
  const { rows: found } = await h.client.query<{ workspace_id: string; detail: Record<string, unknown> }>(
    `select workspace_id, detail from madison_audit where action = 'ad_change.ended' order by workspace_id`,
  );
  await h.client.exec('set role madison_scheduler');
  return found.map(({ workspace_id, detail }) => [workspace_id, detail.changeId, detail.outcome, detail.reason ?? null]);
};
const logger = { info: vi.fn(), warn: vi.fn() };
const read = (adChangeResults: (workspaceId: string, confirms: { changeId: string }[]) => Promise<{ results: unknown[] }>) => {
  const object = vi.fn(adChangeResults);
  const work = readAdChangeEnds({
    workspaceIds: poolWorkspaceReads(CLOUD).listIds,
    inWorkspace: (workspaceId) => (run) => withWorkspace(workspaceId, run, CLOUD),
    objectOf: () => ({ adChangeResults: object }),
    logger,
  });
  return work.then(() => object.mock.calls.map(([workspaceId]) => workspaceId).sort());
};
const failed = async (_workspaceId: string, confirms: { changeId: string }[]) => ({
  results: confirms.map(({ changeId }) => ({ changeId, state: 'failed', reason: 'It failed. Nothing was created.' })),
});

it('keeps the end of each open change once, and asks only for active workspaces that have one', async () => {
  expect(await read(failed)).toEqual(['a', 'b']);
  expect(await ended()).toEqual([
    ['a', change('a'), 'failed', 'It failed. Nothing was created.'],
    ['b', change('b'), 'failed', 'It failed. Nothing was created.'],
  ]);
  expect(await read(failed)).toEqual([]);
  expect(await ended()).toHaveLength(2);
});

it('leaves a change that still runs, and one workspace that fails does not hold back the next', async () => {
  const asked = await read(async (workspaceId, confirms) => {
    if (workspaceId === 'a') throw new TypeError('The RPC receiver does not implement the method "adChangeResults".');
    return { results: confirms.map(({ changeId }) => ({ changeId, state: 'in_progress' })) };
  });
  expect(asked).toEqual(['a', 'b']);
  expect(await ended()).toEqual([]);
  expect(logger.warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ workspaceId: 'a' }));
});
