import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { newDatabaseId } from '@madison/core/api/database-id';
import { tenantStatements } from '@madison/core/db/roles';
import {
  changeMcpServer,
  deleteMcpServer,
  findMcpServerRow,
  insertMcpServer,
  listMcpServerRows,
  mcpSecretName,
} from '@madison/core/madison/repositories/mcp-servers.repository';
import { resealWorkspaceSecrets } from '@madison/core/madison/secrets/rotate-keys';
import { seal, sealKeys, unseal } from '@madison/core/madison/secrets/seal';
import type { MadisonDb } from '@madison/core/madison/types';

// The MCP servers of two workspaces on the real migrations, by a login that row-level security holds: no workspace reads or changes a
// server of the other one, also when the query names it. A server and its sealed key come and go together, and the key rotates.

vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const MIGRATIONS = fileURLToPath(new URL('../../../../../../packages/core/drizzle', import.meta.url));
const OLD = { MADISON_SECRET_KEY: 'ab'.repeat(32) };
const NEW = { MADISON_SECRET_KEY: 'cd'.repeat(32), MADISON_SECRET_KEY_V1: 'ab'.repeat(32) };

const client = new PGlite();
const db = drizzle(client, { casing: 'snake_case' });
const inWorkspace = <T>(workspaceId: string, run: (tx: MadisonDb) => Promise<T>): Promise<T> =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
    return run(tx as unknown as MadisonDb);
  });
const tool = { name: 'search', remote: 'search', description: 'd', inputSchema: { type: 'object' }, rule: 'ask' as const };
const purpose = (workspaceId: string, id: string) => `${workspaceId}/${mcpSecretName(id)}`;
const add = (workspaceId: string, name: string, id = newDatabaseId()) =>
  inWorkspace(workspaceId, (tx) =>
    insertMcpServer(tx, {
      workspaceId,
      server: { id, name, host: 'h.example.com', hasKey: true, ownNetwork: false, tools: [tool], checkedAt: new Date() },
      sealed: seal(`access of ${name}`, { keys: sealKeys(OLD)!, purpose: purpose(workspaceId, id) }),
    }),
  );
const names = async (workspaceId: string) =>
  (await inWorkspace(workspaceId, (tx) => listMcpServerRows(tx, workspaceId))).map(({ name }) => name);
const secrets = (workspaceId: string) =>
  inWorkspace(
    workspaceId,
    async (tx) =>
      (await (tx as unknown as typeof db).execute<{ name: string; sealed: string }>(sql`select name, sealed from madison_secrets`)).rows,
  );
const audits = (workspaceId: string) =>
  inWorkspace(workspaceId, async (tx) =>
    (
      await (tx as unknown as typeof db).execute<{ action: string; rule?: string }>(
        sql`select action, detail->>'rule' as rule from madison_audit order by id`,
      )
    ).rows.map(({ action, rule }) => (rule ? { action, rule } : { action })),
  );

beforeAll(async () => {
  await client.exec(`create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;`);
  await migrate(db, { migrationsFolder: MIGRATIONS });
  await client.exec(`grant select, insert, update, delete on all tables in schema public to madison_app;`);
  await client.exec(`grant usage, select on all sequences in schema public to madison_app;`);
  for (const statement of tenantStatements([])) await client.exec(statement);
  await client.query('set role madison_app');
}, 60_000);

describe('the MCP servers of two workspaces', () => {
  it('stay apart, and a server goes with its key', async () => {
    const id = newDatabaseId();
    expect(await add('a', 'numbers', id)).toBe('added');
    expect(await add('a', 'numbers')).toBe('taken');
    expect(await add('b', 'numbers')).toBe('added');
    expect([await names('a'), await names('b')]).toEqual([['numbers'], ['numbers']]);
    expect(await secrets('a')).toHaveLength(1);

    // B with the id, and with the name of the other workspace.
    for (const workspaceId of ['a', 'b']) {
      expect(await inWorkspace('b', (tx) => findMcpServerRow(tx, workspaceId, id))).toBeNull();
      expect(await inWorkspace('b', (tx) => changeMcpServer(tx, { workspaceId, id }, () => ({ enabled: false })))).toBeNull();
      expect(await inWorkspace('b', (tx) => deleteMcpServer(tx, { workspaceId, id }))).toBe(false);
    }
    expect(await inWorkspace('a', (tx) => findMcpServerRow(tx, 'a', id))).toMatchObject({ enabled: true, tools: [tool] });

    const allowed = () => ({ tools: [{ ...tool, rule: 'allow' as const }] });
    for (let n = 0; n < 2; n += 1) await inWorkspace('a', (tx) => changeMcpServer(tx, { workspaceId: 'a', id }, allowed));
    expect(await inWorkspace('a', (tx) => deleteMcpServer(tx, { workspaceId: 'a', id }))).toBe(true);
    expect([await names('a'), await secrets('a')]).toEqual([[], []]);
    expect(await audits('a')).toEqual([
      { action: 'key.changed' },
      { action: 'settings.changed', rule: 'allow' },
      { action: 'key.removed' },
    ]);
    expect(await secrets('b')).toHaveLength(1);
  });

  it('are at most 10, and the one too many leaves nothing', async () => {
    for (let n = 0; n < 10; n += 1) expect(await add('c', `s${n}`)).toBe('added');
    expect(await add('c', 'one-more')).toBe('full');
    expect([(await names('c')).length, (await secrets('c')).length]).toEqual([10, 10]);
  });

  it('keep their key through a rotation of MADISON_SECRET_KEY', async () => {
    const id = newDatabaseId();
    await add('d', 'numbers', id);
    const done = await inWorkspace('d', (tx) => resealWorkspaceSecrets(tx, 'd', NEW));
    expect(done.resealed).toEqual([mcpSecretName(id)]);
    const [row] = await secrets('d');
    const only = sealKeys({ MADISON_SECRET_KEY: NEW.MADISON_SECRET_KEY })!;
    expect(unseal(row!.sealed, { keys: only, purpose: purpose('d', id) })).toBe('access of numbers');
  });
});
