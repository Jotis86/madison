import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, describe, expect, it } from 'vitest';

import { tenantStatements } from '@madison/core/db/roles';
import { isHeldToWorkspaceModel } from '@madison/core/madison/members/workspace-model';
import { readMembersChooseModel, saveMembersChooseModel } from '@madison/core/madison/repositories/member-model.repository';
import { readLastChatModel, saveLastChatModel } from '@madison/core/madison/repositories/chat-model.repository';
import type { MadisonDb } from '@madison/core/madison/types';

// The model that each person chose last, and the owner's switch for the members, on the real migrations, with a login that row-level security holds as in a hosted Madison.

const MIGRATIONS = fileURLToPath(new URL('../../../../../../packages/core/drizzle', import.meta.url));
const client = new PGlite();
const db = drizzle(client, { casing: 'snake_case' });

const inWorkspace = <T>(workspaceId: string, run: (tx: MadisonDb) => Promise<T>): Promise<T> =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
    return run(tx as unknown as MadisonDb);
  });
const read = (workspaceId: string, userId: string) => inWorkspace(workspaceId, (tx) => readLastChatModel(tx, { workspaceId, userId }));

beforeAll(async () => {
  await client.exec(`create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;`);
  await migrate(db, { migrationsFolder: MIGRATIONS });
  await client.exec(`grant select, insert, update, delete on all tables in schema public to madison_app;`);
  for (const statement of tenantStatements([])) await client.exec(statement);
  for (const id of ['a', 'b'])
    await db.execute(
      sql`insert into madison_workspaces (id, name, slug, created_at, updated_at) values (${id}, ${id}, ${id}, now(), now())`,
    );
  for (const role of ['owner', 'member'])
    await client.exec(`
      insert into madison_auth_users (id, name, email, created_at, updated_at) values ('${role}', '${role}', '${role}@example.com', now(), now());
      insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('${role}', 'a', '${role}', '${role}', now(), now());`);
  await client.query('set role madison_app');
}, 60_000);

describe('the last model of a person', () => {
  it('is of this person in this workspace, in one row for the workspace', async () => {
    const opus = { provider: 'claude', model: 'claude-opus-5-5' } as const;
    const flash = { provider: 'gemini', model: 'gemini-3.8-flash' } as const;
    const ofB = { provider: 'codex', model: null } as const;
    expect(await read('a', 'mia')).toBeNull();
    await inWorkspace('a', (tx) => saveLastChatModel(tx, { workspaceId: 'a', userId: 'mia' }, opus));
    await inWorkspace('a', (tx) => saveLastChatModel(tx, { workspaceId: 'a', userId: 'leo' }, flash));
    await inWorkspace('b', (tx) => saveLastChatModel(tx, { workspaceId: 'b', userId: 'mia' }, ofB));
    expect([await read('a', 'mia'), await read('a', 'leo'), await read('b', 'mia'), await read('b', 'leo')]).toEqual([
      opus,
      flash,
      ofB,
      null,
    ]);
    // The last one counts, and the one of the other person stays.
    await inWorkspace('a', (tx) => saveLastChatModel(tx, { workspaceId: 'a', userId: 'mia' }, flash));
    expect([await read('a', 'mia'), await read('a', 'leo')]).toEqual([flash, flash]);
    const rows = await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.workspace_id', 'a', true)`);
      return (await tx.execute(sql`select workspace_id from madison_state where customer_id = 'install:chat-model'`)).rows;
    });
    expect(rows).toEqual([{ workspace_id: 'a' }]);
    // Another workspace cannot read it, also when a query names it.
    expect(await inWorkspace('b', (tx) => readLastChatModel(tx, { workspaceId: 'a', userId: 'mia' }))).toBeNull();
  });
});

it('the switch for the members is of one workspace, and on until an owner turns it off', async () => {
  const on = (workspaceId: string) => inWorkspace(workspaceId, (tx) => readMembersChooseModel(tx, workspaceId));
  const set = (value: boolean) => inWorkspace('a', (tx) => saveMembersChooseModel(tx, 'a', value));
  expect([await on('a'), await on('b')]).toEqual([true, true]);
  await set(false);
  expect([await on('a'), await on('b')]).toEqual([false, true]);
  await set(true);
  expect(await on('a')).toBe(true);
});

it('the switch holds everyone who is no owner of the workspace, by id and by address', async () => {
  const held = (workspaceId: string, who: { userId: string } | { email: string }) =>
    inWorkspace(workspaceId, (tx) => isHeldToWorkspaceModel(tx, workspaceId, who));
  const people = [
    { userId: 'owner' },
    { email: 'Owner@Example.com' },
    { userId: 'member' },
    { email: 'member@example.com' },
    { email: 'gone@example.com' },
  ];
  const all = (workspaceId: string) => Promise.all(people.map((who) => held(workspaceId, who)));
  expect(await all('a')).toEqual([false, false, false, false, false]);
  for (const id of ['a', 'b']) await inWorkspace(id, (tx) => saveMembersChooseModel(tx, id, false));
  expect(await all('a')).toEqual([false, false, true, true, true]);
  // The owner of one workspace is nobody in another one.
  expect(await all('b')).toEqual([true, true, true, true, true]);
});
