import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// What the settings page gets of the last call with each model key. The routes, the stored keys and the role of the person are real, on the
// real migrations and under row-level security; the workspace's object, which keeps the last calls, is a fake.

const h = vi.hoisted(() => ({
  db: null as unknown,
  open: null as unknown as AsyncLocalStorage<{ workspaceId: string; tx: unknown }>,
  staff: vi.fn(),
  logged: [] as unknown[],
}));
vi.mock('@madison/core/logger', () => {
  const log = (...line: unknown[]) => void h.logged.push(line);
  return { logger: { info: log, warn: log, error: log } };
});
vi.mock('next/headers', () => ({ cookies: async () => ({ has: () => false }) }));
vi.mock('@madison/core/madison/workspace-active', () => ({ requireActiveWorkspace: async () => {} }));
vi.mock('@/libs/auth', async (actual) => ({ ...(await actual<typeof import('@/libs/auth')>()), requireStaffApi: h.staff }));
vi.mock('@madison/core/db/client', async (actual) => {
  const { sql } = await import('drizzle-orm');
  type Handle = { execute: (query: unknown) => Promise<unknown>; transaction: (run: (tx: Handle) => Promise<unknown>) => Promise<unknown> };
  const inWorkspace = (workspaceId: string, run: (db: unknown) => Promise<unknown>) => {
    const joined = h.open.getStore();
    if (joined) return run(joined.tx);
    return (h.db as Handle).transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
      return h.open.run({ workspaceId, tx }, () => run(tx));
    });
  };
  return {
    ...(await actual<typeof import('@madison/core/db/client')>()),
    currentWorkspaceId: () => h.open.getStore()?.workspaceId ?? null,
    getDb: () => h.open.getStore()?.tx ?? h.db,
    inWorkspaceTransaction: () => h.open.getStore() !== undefined,
    withRequestWorkspace: (workspaceId: string, run: () => Promise<unknown>) => inWorkspace(workspaceId, run),
    withWorkspace: inWorkspace,
  };
});

import { tenantStatements } from '@madison/core/db/roles';
import { setCloudChatObjects, type WorkspaceChatObject } from '@madison/core/madison/chat/agent-backend';
import type { RefusedCalls } from '@madison/core/madison/workspace-chat-rpc';

import { PUT } from '../keys/[name]/route';
import { GET } from '../keys/route';

const SITE = 'https://app.example.org';
// In parts, so that the secret scan does not take a made-up key for a real one.
const KEYS = {
  anthropic: ['sk', 'ant', 'api03', 'made-up-key-abcdefghijklmnopANT1'].join('-'),
  openai: ['sk', 'proj', 'made-up-key-abcdefghijklmnop0123456789OPA1'].join('-'),
  gemini: ['AI', 'za', 'Made_up-key-abcdefghijklmnop0123GEM1'].join(''),
} as const;
const SECRET_TEXT = 'the made-up words of the provider';

const client = new PGlite();
const db = drizzle(client, { casing: 'snake_case' });
/** What the workspace's object says, and the workspaces that were asked. */
let answer: () => Promise<RefusedCalls>;
let asked: string[];

async function asAdmin<T>(run: () => Promise<T>): Promise<T> {
  await client.query('reset role');
  try {
    return await run();
  } finally {
    await client.query('set role madison_app');
  }
}
const save = async (name: keyof typeof KEYS) => {
  const headers = { host: new URL(SITE).host, origin: SITE };
  const request = new Request(`${SITE}/api/settings/keys/${name}`, { method: 'PUT', headers, body: JSON.stringify({ key: KEYS[name] }) });
  const response = await PUT(request, { params: Promise.resolve({ name }) });
  expect(response.status).toBe(200);
  return (await response.json()).keys;
};
const read = async () => {
  const response = await GET();
  expect(response.status).toBe(200);
  return (await response.json()).keys;
};
const savedAt = async (name: string) =>
  asAdmin(async () => {
    const { rows } = await db.execute(sql`select updated_at from madison_secrets where workspace_id = 'hosted' and name = ${name}`);
    return new Date(rows[0]!.updated_at as string).getTime();
  });
const role = (as: 'owner' | 'admin' | 'member') => asAdmin(() => client.query('update madison_members set role = $1', [as]));

beforeAll(async () => {
  h.db = db;
  h.open = new AsyncLocalStorage();
  await client.exec(`create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;`);
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../../../../../packages/core/drizzle', import.meta.url)) });
  await client.exec(`grant select, insert, update, delete on all tables in schema public to madison_app;`);
  await client.exec(`grant usage, select on all sequences in schema public to madison_app;`);
  for (const statement of tenantStatements([])) await client.exec(statement);
  await client.exec(`
    insert into madison_workspaces (id, name, slug, created_at, updated_at) values ('hosted', 'hosted', 'hosted', now(), now());
    insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at)
      values ('ada', 'Ada', 'ada@example.org', true, now(), now());
    insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values ('m', 'hosted', 'ada', 'owner', now(), now());`);
  await client.query('set role madison_app');
}, 60_000);
beforeEach(async () => {
  h.logged.length = 0;
  asked = [];
  answer = async () => ({});
  h.staff.mockResolvedValue({ workspaceId: 'hosted', userId: 'ada', email: 'ada@example.org' });
  // Each provider's check of a new key accepts it: no real call goes out.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({})),
  );
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.stubEnv('MADISON_AUTH', '');
  vi.stubEnv('MADISON_SECRET_KEY', 'ab'.repeat(32));
  vi.stubEnv('BETTER_AUTH_URL', SITE);
  vi.stubEnv('BETTER_AUTH_SECRET', 'a-test-secret-of-at-least-32-characters-0000');
  for (const name of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'TURNSTILE_SECRET_KEY', 'TURNSTILE_SITE_KEY']) vi.stubEnv(name, 'test');
  setCloudChatObjects((workspaceId) => {
    asked.push(workspaceId);
    return { refusedCalls: () => answer() } as unknown as WorkspaceChatObject;
  });
  await asAdmin(() => client.exec('delete from madison_secrets; delete from madison_audit'));
  await role('owner');
});
afterEach(() => {
  setCloudChatObjects(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the last call beside a stored model key', () => {
  it('tells an owner which key was refused and which account has no credit left, and nothing more', async () => {
    for (const name of ['anthropic', 'openai', 'gemini'] as const) await save(name);
    const [claude, codex] = [await savedAt('anthropic-api-key'), await savedAt('openai-api-key')];
    answer = async () => ({
      claude: { savedAt: claude, word: 'organisation', at: 5 },
      codex: { savedAt: codex, word: 'credit', at: 6 },
    });
    expect(await read()).toEqual({
      zernio: { state: 'none', last4: null },
      anthropic: { state: 'set', last4: 'ANT1', lastCall: 'refused' },
      openai: { state: 'set', last4: 'OPA1', lastCall: 'credit' },
      gemini: { state: 'set', last4: 'GEM1' },
    });
    expect(new Set(asked)).toEqual(new Set(['hosted']));
  });

  it('has no sign beside a key that was saved after the refused one, also when the refusal comes late', async () => {
    await save('anthropic');
    const old = await savedAt('anthropic-api-key');
    answer = async () => ({ claude: { savedAt: old, word: 'invalid', at: old + 1 } });
    expect((await read()).anthropic.lastCall).toBe('refused');
    // Another moment than the key before.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await save('anthropic')).anthropic).toEqual({ state: 'set', last4: 'ANT1' });
    expect(await savedAt('anthropic-api-key')).toBeGreaterThan(old);
    answer = async () => ({ claude: { savedAt: old, word: 'invalid', at: Date.now() + 1000 } });
    expect((await read()).anthropic).toEqual({ state: 'set', last4: 'ANT1' });
  });

  it('leaves the sign out for everyone who cannot change the key: the object is not asked', async () => {
    await save('anthropic');
    const at = await savedAt('anthropic-api-key');
    answer = async () => ({ claude: { savedAt: at, word: 'invalid', at } });
    asked = [];
    for (const as of ['member', 'admin'] as const) {
      await role(as);
      expect((await read()).anthropic).toEqual({ state: 'set', last4: 'ANT1' });
    }
    expect(asked).toEqual([]);
  });

  it('shows the keys as before when the object does not say, is of an older version, or says a word that is not in the list', async () => {
    await save('anthropic');
    const at = await savedAt('anthropic-api-key');
    for (const says of [
      async () => {
        throw new Error(`${SECRET_TEXT} ${KEYS.anthropic}`);
      },
      () => {
        throw new TypeError('refusedCalls is not a function');
      },
      async () => ({ claude: { savedAt: at, word: SECRET_TEXT, at } }),
    ]) {
      answer = says as typeof answer;
      expect((await read()).anthropic).toEqual({ state: 'set', last4: 'ANT1' });
    }
    setCloudChatObjects(null);
    expect((await read()).anthropic).toEqual({ state: 'set', last4: 'ANT1' });
    const said = JSON.stringify(h.logged);
    expect(said).toContain('the last calls were not read');
    expect(said).not.toContain(SECRET_TEXT);
    expect(said).not.toContain('ANT1');
  });

  it('does not wait for an object that does not answer', async () => {
    await save('anthropic');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      answer = () => new Promise(() => {});
      const page = read();
      await vi.waitFor(() => expect(asked.length).toBeGreaterThan(1));
      await vi.advanceTimersByTimeAsync(2_000);
      expect((await page).anthropic).toEqual({ state: 'set', last4: 'ANT1' });
    } finally {
      vi.useRealTimers();
    }
  });
});
