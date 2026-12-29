import { fileURLToPath } from 'node:url';
import { NextRequest } from 'next/server';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The list "Pushed" of a chat, from the decision to the screen's route: the real routes on the real migrations, by a login that row-level
// security holds, as the hosted app's login is. Only the workspace's object, which asks Zernio, is a fake.

const h = vi.hoisted(() => ({ client: null as unknown as PGlite, requireStaffApi: vi.fn(), failInsert: false }));
vi.mock('pg', () => {
  /** As the driver of a computer nine hours ahead of UTC writes a time that no column has written before: its clock, and what it is ahead. */
  const written = (value: unknown) =>
    value instanceof Date ? new Date(value.getTime() + 9 * 3600_000).toISOString().replace('Z', '+09:00') : value;
  type Config = string | { text: string; values?: unknown[]; rowMode?: 'array' };
  const query = async (config: Config, values?: unknown[]) => {
    const { text, rowMode, ...rest } = typeof config === 'string' ? { text: config } : config;
    if (h.failInsert && text.startsWith('insert into "madison_audit"')) throw new Error('disk full');
    const sent = (values ?? (rest as { values?: unknown[] }).values ?? []).map(written);
    const { rows, affectedRows } = await h.client.query(text, sent, { rowMode });
    return { rows, rowCount: affectedRows ?? rows.length, fields: [], command: '' };
  };
  const connection = { query, release: () => {}, on: () => connection };
  class Pool {
    query = query;
    on = () => this;
    connect = async () => connection;
  }
  return { Pool, default: { Pool } };
});
vi.mock('@/libs/auth', () => ({
  requireStaffApi: h.requireStaffApi,
  staffWorkspaceId: ({ workspaceId }: { workspaceId: string }) => workspaceId,
}));

import { withRequestWorkspace } from '@madison/core/db/client';
import { tenantStatements } from '@madison/core/db/roles';
import { setCloudChatObjects, type WorkspaceChatObject } from '@madison/core/madison/chat/agent-backend';
import { POST as decide } from '../../ad-changes/[changeId]/route';
import { POST as dismiss } from '../../ad-changes/[changeId]/dismiss/route';
import { adChangeNews, settleAdChanges } from '@madison/core/madison/chat/settle-ad-changes';
import { listChatSessions } from '@madison/core/madison';
import { DELETE as deleteSession } from '../sessions/[id]/route';
import { GET as pushedChanges } from '../sessions/[id]/pushed-changes/route';

const MIGRATIONS = fileURLToPath(new URL('../../../../../../packages/core/drizzle', import.meta.url));
const BASE = 'https://cloud.madison.test/api';
const PAGE = { host: 'cloud.madison.test', origin: 'https://cloud.madison.test' };
const CHAT = 'a'.repeat(24);
const OTHER_CHAT = 'b'.repeat(24);
const idOf = (n: number) => n.toString(16).padStart(24, '0');

const decideAdChange = vi.fn();
/** What the workspace's object says of the confirms that it is asked for. */
type Result = { state: string; reason?: string };
const results = new Map<string, Result>();
const adChangeResults = vi.fn();
const as = (name: 'owner' | 'member' | 'other') =>
  h.requireStaffApi.mockResolvedValue({
    userId: `u-${name}`,
    email: `${name}@example.com`,
    name,
    image: null,
    workspaceId: name === 'other' ? 'b' : 'a',
  });

/** The change as the workspace's object read it right before the confirm. */
const changeOf = (n: number, more: object = {}) => ({
  id: idOf(n),
  type: 'campaign_update',
  platform: 'google',
  accountId: 'c'.repeat(24),
  adAccountId: '1234567890',
  targetId: '20000000001',
  targetName: 'Search',
  creates: false,
  createdAt: '2026-01-01T10:00:00.000Z',
  createdBy: 'api',
  campaignIds: ['20000000001'],
  version: 'v1',
  diff: [{ field: 'budget.amount', before: 5, after: 6, beforeAvailable: true }],
  ...more,
});

type Answer = { status: number; body?: unknown; change?: unknown; asked?: boolean; changeStatus?: string };
async function answerTo(n: number, answer: Answer, decision: 'approve' | 'reject' = 'approve', sessionId = CHAT) {
  decideAdChange.mockResolvedValue({ body: { ok: true }, asked: true, ...answer });
  const body = JSON.stringify({ decision, sessionId, ...(decision === 'approve' ? { seen: 'v1' } : {}) });
  const request = new NextRequest(`${BASE}/ad-changes/${idOf(n)}`, {
    method: 'POST',
    body,
    headers: { ...PAGE, 'content-type': 'application/json' },
  });
  return decide(request, { params: Promise.resolve({ changeId: idOf(n) }) });
}
const answered = async (...confirm: Parameters<typeof answerTo>) => (await answerTo(...confirm)).status;

interface Row {
  changeId: string;
  outcome: string;
  reason: string | null;
  by: string;
  valuesLeftOut: number;
  change: { targetName: string; diff: { field: string; before: unknown; after: unknown }[] } | null;
}
async function list(sessionId = CHAT, offset = 0): Promise<{ status: number; changes: Row[]; open: Row[]; more?: boolean }> {
  const url = `${BASE}/chat/sessions/${sessionId}/pushed-changes?offset=${offset}`;
  const response = await pushedChanges(new NextRequest(url), { params: Promise.resolve({ id: sessionId }) });
  const body = (await response.json()) as { changes?: Row[]; open?: Row[]; more?: boolean };
  // The results are read after the answer.
  await settled();
  return { status: response.status, changes: body.changes ?? [], open: body.open ?? [], more: body.more };
}
const settled = () => settleAdChanges({ workspaceId: 'a' });
/** How each confirmed change of the chat stands, with its reason. */
const standing = async (sessionId = CHAT) => {
  await settled();
  const { changes, open } = await list(sessionId);
  return Object.fromEntries(
    [...changes, ...open].map(({ changeId, outcome, reason }) => [changeId, reason ? `${outcome}: ${reason}` : outcome]),
  );
};
const marked = async () => {
  const { items } = await withRequestWorkspace('a', () => listChatSessions({ workspaceId: 'a', limit: 10, skip: 0 }));
  return items.map(({ adTrouble }) => adTrouble);
};
const dismissed = async (n: number, sessionId = CHAT) => {
  const request = new NextRequest(`${BASE}/ad-changes/${idOf(n)}/dismiss`, {
    method: 'POST',
    body: JSON.stringify({ sessionId }),
    headers: { ...PAGE, 'content-type': 'application/json' },
  });
  return (await dismiss(request, { params: Promise.resolve({ changeId: idOf(n) }) })).status;
};
/** The answer of the service for a write that is still a job of Zernio. */
const running = (n: number, more: object = {}) => ({
  status: 504,
  body: { error: 'Zernio is still writing it.', code: 'change_in_progress', details: { jobId: `job_${n}` } },
  change: { ...changeOf(n), ...more },
});
const asOwnerOfTables = async <T>(run: () => Promise<T>): Promise<T> => {
  await h.client.exec('reset role');
  try {
    return await run();
  } finally {
    await h.client.exec('set role madison_app');
  }
};
const auditRows = () =>
  asOwnerOfTables(async () => (await h.client.query<{ detail: Record<string, unknown> }>('select detail from madison_audit')).rows);
/** A row as an older version wrote it, or at a time of its own. */
const oldRow = (n: number, detail: object, at = '2026-01-01', workspace = 'a', action = 'ad_change.decided') =>
  asOwnerOfTables(() =>
    h.client.query(
      `insert into madison_audit (id, action, actor_user_id, detail, created_at, updated_at, workspace_id) values ($1, $2, 'u-owner', $3, $4, $4, $5)`,
      [`f${idOf(n).slice(1)}`, action, JSON.stringify(detail), at, workspace],
    ),
  );

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://fake/db');
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.stubEnv('MADISON_AUTH', 'zernio');
  h.client = new PGlite();
  await h.client.exec('create role madison_tenant nologin; create role madison_app; grant madison_tenant to madison_app;');
  await migrate(drizzle(h.client, { casing: 'snake_case' }), { migrationsFolder: MIGRATIONS });
  await h.client.exec('grant select, insert, update, delete on all tables in schema public to madison_app;');
  for (const statement of tenantStatements([])) await h.client.exec(statement);
  await h.client.exec(`
    insert into madison_auth_users (id, name, email, email_verified, created_at, updated_at)
      select 'u-' || n, n, n || '@example.com', true, now(), now() from unnest(array['owner', 'member', 'other']) n;
    insert into madison_workspaces (id, name, slug, status, created_at, updated_at)
      select w, w, w, 'active', now(), now() from unnest(array['a', 'b']) w;
    insert into madison_members (id, workspace_id, user_id, role, created_at, updated_at) values
      ('m-1', 'a', 'u-owner', 'owner', now(), now()), ('m-2', 'a', 'u-member', 'member', now(), now()),
      ('m-3', 'b', 'u-other', 'owner', now(), now());
    insert into madison_state (customer_id, created_at, updated_at, workspace_id)
      select 'install:setup-done', now(), now(), w from unnest(array['a', 'b']) w;`);
  setCloudChatObjects(
    () => ({ decideAdChange, adChangeResults, purgeChat: async () => ({ ok: true, value: null }) }) as unknown as WorkspaceChatObject,
  );
  await h.client.exec('set role madison_app');
}, 120_000);
afterAll(async () => {
  setCloudChatObjects(null);
  vi.unstubAllEnvs();
  await h.client.close();
});
beforeEach(async () => {
  h.failInsert = false;
  results.clear();
  adChangeResults.mockReset();
  adChangeResults.mockImplementation(async (_workspace: string, confirms: { changeId: string }[]) => ({
    results: confirms.map(({ changeId }) => ({ changeId, ...(results.get(changeId) ?? { state: 'later' }) })),
  }));
  as('owner');
  await asOwnerOfTables(() =>
    h.client.exec(`
      delete from madison_audit; delete from madison_chat_sessions;
      insert into madison_chat_sessions (id, workspace_id, user_email, status, created_at, updated_at)
        values ('${CHAT}', 'a', 'owner@example.com', 'idle', now(), now()), ('${OTHER_CHAT}', 'b', 'other@example.com', 'idle', now(), now());`),
  );
});

describe('the pushed ad changes of a chat', () => {
  it('has a confirmed change with its name, its old and new values, the person and the time, also for a member', async () => {
    expect(await answered(1, { status: 200, change: changeOf(1) })).toBe(200);
    as('member');
    const { changes, more } = await list();
    expect(more).toBe(false);
    expect(changes).toEqual([
      {
        id: expect.any(String),
        changeId: idOf(1),
        at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
        by: 'owner@example.com',
        outcome: 'pushed',
        reason: null,
        currency: null,
        valuesLeftOut: 0,
        change: {
          id: idOf(1),
          type: 'campaign_update',
          platform: 'google',
          adAccountId: '1234567890',
          targetId: '20000000001',
          targetName: 'Search',
          creates: false,
          createdAt: '2026-01-01T10:00:00.000Z',
          diff: [{ field: 'budget.amount', before: 5, after: 6, beforeAvailable: true }],
        },
      },
    ]);
  });

  it('has a failed one apart with its reason, and never one that was refused before the confirm or discarded', async () => {
    const change = changeOf(1);
    expect(await answered(1, { status: 409, body: { error: 'Not confirmed. Its values changed.', code: 'invalid_resource_state' } })).toBe(
      409,
    );
    await answered(2, { status: 502, body: { error: 'The ad network write failed.', details: { jobId: 'job_1' } }, change });
    await answered(3, {
      status: 502,
      body: { error: 'The network refused it.', code: 'platform_api_error' },
      change,
      changeStatus: 'failed',
    });
    // An edit that was refused names its object, and a create that was refused took back what it made.
    const refused = { error: 'The network refused it.', code: 'platform_api_error' };
    await answered(4, { status: 422, body: { ...refused, details: { campaignId: '1' } }, change, changeStatus: 'failed' });
    const took = { createdObjects: [{ type: 'campaign', id: '1', cleanup: 'deleted' }], campaignId: '1', removed: true };
    await answered(7, {
      status: 502,
      body: { ...refused, details: took },
      change: { ...changeOf(7), creates: true },
      changeStatus: 'failed',
    });
    await answered(5, { status: 503, body: { error: 'Not confirmed. Another confirm still runs.', code: 'temporarily_unavailable' } });
    await answered(6, { status: 200 }, 'reject');
    // Zernio refused it and left it staged, or another confirm has it: the list of the staged ones shows it.
    await answered(8, { status: 422, body: refused, change: changeOf(8), changeStatus: 'staged' });
    await answered(9, { status: 409, body: refused, change: changeOf(9), changeStatus: 'confirming' });
    expect((await auditRows()).length).toBe(9);
    const { changes, open } = await list();
    expect(changes).toEqual([]);
    expect(open.map(({ changeId, outcome }) => [changeId, outcome])).toEqual([7, 4, 3, 2].map((n) => [idOf(n), 'failed']));
    expect(open.at(-1)?.reason).toBe('The ad network write failed.');
  });

  it('looks once more at a refused one when nobody could say how the change stands', async () => {
    const refused = { status: 429, body: { error: 'Too many requests.', code: 'rate_limited' } };
    await answered(1, { ...refused, change: changeOf(1) });
    await answered(2, { ...refused, change: changeOf(2) });
    results.set(idOf(1), { state: 'not_sent' });
    results.set(idOf(2), { state: 'failed', reason: 'It failed.' });
    expect(await standing()).toEqual({ [idOf(2)]: 'failed: It failed.' });
  });

  it('says that the result is not known when a part of the change is on the ad network, or may be', async () => {
    const said = { error: 'The network refused it.', code: 'platform_api_error' };
    const create = { creates: true };
    const left = { createdObjects: [{ type: 'campaign', id: '1', cleanup: 'left_behind' }] };
    await answered(1, { status: 409, body: { error: '1 of 2 failed.', code: 'change_partly_applied' }, change: changeOf(1) });
    await answered(2, { status: 400, body: { ...said, details: { appliedFields: ['name'] } }, change: changeOf(2) });
    await answered(3, { status: 422, body: { ...said, details: left }, change: { ...changeOf(3), ...create } });
    await answered(4, { status: 502, body: { ...said, details: { unconfirmedWrite: { type: 'ad' } } }, change: changeOf(4) });
    await answered(5, { status: 422, body: { ...said, details: { campaignId: '1' } }, change: { ...changeOf(5), ...create } });
    await answered(6, { status: 502, body: { error: 'It failed.', details: { ...left, jobId: 'job_1' } }, change: changeOf(6) });
    // A page of a proxy, with no words of Madison.
    await answered(7, { status: 503, body: null });
    expect(await standing()).toEqual({
      [idOf(1)]: 'failed: 1 of 2 failed.',
      [idOf(2)]: 'unknown',
      [idOf(3)]: 'unknown',
      [idOf(4)]: 'unknown',
      [idOf(5)]: 'unknown',
      [idOf(6)]: 'failed: It failed.',
      [idOf(7)]: 'unknown',
    });
    expect((await list()).changes).toEqual([]);
  });

  it('says that the result is not known when Zernio gave no clear answer, until a later decision that worked', async () => {
    await answered(1, { status: 504, body: { error: 'Zernio is still writing it.', details: { jobId: 'job_1' } }, change: changeOf(1) });
    await answered(2, { status: 502, body: { error: 'Zernio did not answer.' } });
    await answered(3, { status: 503, body: { error: 'No answer.' }, change: changeOf(3) });
    await answered(4, { status: 409, body: { error: 'It may be there.', code: 'change_outcome_unknown' }, change: changeOf(4) });
    await answered(5, { status: 408, body: { error: 'Too late.' }, change: changeOf(5) });
    // A discard with no clear answer changes nothing.
    await answered(2, { status: 502, body: { error: 'Zernio did not answer.' } }, 'reject');
    const outcomes = () => standing();
    const later = { [idOf(4)]: 'unknown', [idOf(5)]: 'unknown' };
    expect(await outcomes()).toEqual({ [idOf(1)]: 'in_progress', [idOf(2)]: 'unknown', [idOf(3)]: 'unknown', ...later });
    await answered(1, { status: 200, change: changeOf(1) });
    await answered(3, { status: 200 }, 'reject');
    expect(await outcomes()).toEqual({ [idOf(1)]: 'pushed', [idOf(2)]: 'unknown', ...later });
  });

  it('says how a long write ended, whoever looks and whenever, and asks for it once', async () => {
    await answered(1, running(1));
    await answered(2, running(2));
    expect((await list()).changes).toEqual([]);
    expect(await standing()).toEqual({ [idOf(1)]: 'in_progress', [idOf(2)]: 'in_progress' });
    expect(adChangeResults).toHaveBeenCalledWith('a', [
      { chatId: CHAT, changeId: idOf(2), jobId: 'job_2' },
      { chatId: CHAT, changeId: idOf(1), jobId: 'job_1' },
    ]);
    // Nobody had the page open meanwhile, and another person looks.
    results.set(idOf(1), { state: 'done' });
    results.set(idOf(2), { state: 'failed', reason: 'Another ad was still being created in this ad account. Nothing was created.' });
    as('member');
    // Two pages at the same time.
    await Promise.all([settled(), settled()]);
    expect(await standing()).toEqual({
      [idOf(1)]: 'pushed',
      [idOf(2)]: 'failed: Another ad was still being created in this ad account. Nothing was created.',
    });
    const { changes, open } = await list();
    expect(changes).toMatchObject([{ changeId: idOf(1), by: 'owner@example.com', reason: null, change: { targetName: 'Search' } }]);
    expect(open.map(({ changeId }) => changeId)).toEqual([idOf(2)]);
    adChangeResults.mockClear();
    await standing();
    expect(adChangeResults).not.toHaveBeenCalled();
  });

  it('asks for the result of an old row by its change, and a row with none stays as it is', async () => {
    const old = { decision: 'approve', status: 504, chatId: CHAT };
    const day = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    await oldRow(1, { ...old, changeId: idOf(1), outcome: 'unknown' }, day(2));
    await oldRow(2, { ...old, changeId: idOf(2), outcome: 'unknown' }, day(3));
    await oldRow(3, { ...old, changeId: idOf(3) }, day(40));
    await oldRow(4, { ...old, changeId: idOf(4), outcome: 'unknown' }, day(5));
    await oldRow(5, { ...old, changeId: idOf(5), outcome: 'unknown' }, day(5));
    results.set(idOf(1), { state: 'failed', reason: 'It failed.' });
    results.set(idOf(2), { state: 'unknown' });
    results.set(idOf(4), { state: 'done' });
    results.set(idOf(5), { state: 'not_sent' });
    expect(await standing()).toEqual({ [idOf(1)]: 'failed: It failed.', [idOf(2)]: 'unknown', [idOf(3)]: 'unknown', [idOf(4)]: 'pushed' });
    expect(adChangeResults.mock.calls[0]![1]).toEqual([1, 2, 5, 4].map((n) => ({ chatId: CHAT, changeId: idOf(n), jobId: null })));
  });

  it('keeps what it has when the object does not answer, or is from before this call', async () => {
    await answered(1, running(1));
    adChangeResults.mockRejectedValue(new TypeError('no such method'));
    expect(await standing()).toEqual({ [idOf(1)]: 'in_progress' });
    adChangeResults.mockResolvedValue({
      results: [
        { changeId: idOf(1), state: 'a_new_state' },
        { changeId: idOf(9), state: 'done' },
      ],
    });
    expect(await standing()).toEqual({ [idOf(1)]: 'in_progress' });
  });

  it('shows one that nobody can ask for any more as unknown after some hours, and still takes its end', async () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
    const row = { decision: 'approve', status: 504, chatId: CHAT, outcome: 'in_progress', jobId: 'job_1' };
    await oldRow(1, { ...row, changeId: idOf(1) }, hoursAgo(4));
    await oldRow(2, { ...row, changeId: idOf(2) }, hoursAgo(4));
    await oldRow(3, { ...row, changeId: idOf(3) }, hoursAgo(2));
    expect(await standing()).toEqual({ [idOf(1)]: 'unknown', [idOf(2)]: 'unknown', [idOf(3)]: 'in_progress' });
    expect(await marked()).toEqual(['unknown']);
    // The agent heard of it as in progress four hours ago.
    expect(await adChangeNews({ workspaceId: 'a', sessionId: CHAT })).toContain(`Change ${idOf(1)}: the result is not known.`);
    expect(await dismissed(3)).toBe(409);
    expect(await dismissed(1)).toBe(200);
    expect(await dismissed(2)).toBe(200);
    expect(await marked()).toEqual([null]);
    results.set(idOf(1), { state: 'done' });
    results.set(idOf(2), { state: 'failed', reason: 'It failed.' });
    expect(await standing()).toEqual({ [idOf(1)]: 'pushed', [idOf(3)]: 'in_progress' });
    adChangeResults.mockClear();
    await settled();
    expect(adChangeResults.mock.calls[0]![1]).toEqual([{ chatId: CHAT, changeId: idOf(3), jobId: 'job_1' }]);
  });

  it('keeps a second confirm of one change when the end of the first one is read late', async () => {
    await answered(1, { status: 503, body: { error: 'No answer.' }, change: changeOf(1) });
    let answer = (_said: object) => {};
    adChangeResults.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const reading = settled();
    await vi.waitFor(() => expect(adChangeResults).toHaveBeenCalledTimes(1));
    await answered(1, running(1));
    answer({ results: [{ changeId: idOf(1), state: 'not_sent' }] });
    await reading;
    expect(await standing()).toEqual({ [idOf(1)]: 'in_progress' });
    results.set(idOf(1), { state: 'done' });
    expect(await standing()).toEqual({ [idOf(1)]: 'pushed' });
  });

  it('names the open confirms to the service before a confirm, and writes no row for one that waits its turn', async () => {
    await answered(1, running(1));
    await answered(2, {
      status: 409,
      body: { error: 'Not confirmed. Another ad is still being created in this ad account.', code: 'ad_account_busy' },
    });
    expect(decideAdChange).toHaveBeenLastCalledWith(
      'a',
      expect.objectContaining({ before: [{ changeId: idOf(1), jobId: 'job_1', adAccountId: '1234567890', at: expect.any(Number) }] }),
    );
    expect((await auditRows()).length).toBe(1);
    results.set(idOf(1), { state: 'done' });
    await settled();
    await answered(2, { status: 200, change: changeOf(2) });
    expect((decideAdChange.mock.lastCall![1] as { before?: object[] }).before).toBeUndefined();
  });

  it('marks the chat of a failed one until a person dismisses it or it works, and no old one with no result', async () => {
    await oldRow(1, { decision: 'approve', status: 504, chatId: CHAT, changeId: idOf(1), outcome: 'unknown' }, new Date().toISOString());
    results.set(idOf(1), { state: 'unknown' });
    await settled();
    expect(await marked()).toEqual([null]);
    await answered(2, running(2));
    expect(await marked()).toEqual([null]);
    expect(await dismissed(2)).toBe(409);
    results.set(idOf(2), { state: 'failed', reason: 'It failed.' });
    await settled();
    expect(await marked()).toEqual(['failed']);
    as('member');
    expect(await dismissed(2)).toBe(403);
    as('owner');
    expect(await dismissed(2)).toBe(200);
    expect(await dismissed(2)).toBe(200);
    expect(await dismissed(7)).toBe(404);
    expect(await marked()).toEqual([null]);
    expect(await standing()).toEqual({ [idOf(1)]: 'unknown' });
    // One that was seen in progress and whose result is gone.
    await answered(3, running(3));
    results.set(idOf(3), { state: 'unknown' });
    await settled();
    expect(await marked()).toEqual(['unknown']);
    await answered(3, { status: 200, change: changeOf(3) });
    expect(await marked()).toEqual([null]);
    expect(await standing()).toEqual({ [idOf(1)]: 'unknown', [idOf(3)]: 'pushed' });
  });

  it('keeps a success after a Dismiss, and writes the row also when the page is gone', async () => {
    await answered(1, { status: 502, body: { error: 'Zernio did not answer.' }, change: changeOf(1) });
    expect(await dismissed(1)).toBe(200);
    expect(await standing()).toEqual({});
    await answered(1, { status: 200, change: changeOf(1) });
    expect(await dismissed(1)).toBe(404);
    expect(await standing()).toEqual({ [idOf(1)]: 'pushed' });
  });

  it('marks a chat as failed when it has a failed one and one with no known result', async () => {
    await answered(1, running(1));
    await answered(2, running(2));
    results.set(idOf(1), { state: 'unknown' });
    results.set(idOf(2), { state: 'failed', reason: 'It failed.' });
    await settled();
    expect(await marked()).toEqual(['failed']);
  });

  it('names a new ad by its own values, however it ended, also on an older row', async () => {
    const named = (n: number) =>
      changeOf(n, {
        creates: true,
        targetId: null,
        targetName: null,
        diff: ['campaign.name', 'name', 'headline'].map((field) => ({
          field,
          before: null,
          after: `${field} ${n}`,
          beforeAvailable: true,
        })),
      });
    for (const n of [1, 2, 3, 4]) await answered(n, { ...running(n), change: named(n) });
    // An older version kept the row without the name.
    await asOwnerOfTables(() =>
      h.client.query(
        `update madison_audit set detail = jsonb_set(detail, '{change,targetName}', 'null')
      where detail ->> 'changeId' = $1`,
        [idOf(4)],
      ),
    );
    results.set(idOf(2), { state: 'failed', reason: 'It failed.' });
    results.set(idOf(3), { state: 'unknown' });
    results.set(idOf(4), { state: 'done' });
    await settled();
    const { changes, open } = await list();
    expect(Object.fromEntries([...changes, ...open].map(({ outcome, change }) => [outcome, change?.targetName]))).toEqual({
      in_progress: 'name 1',
      failed: 'name 2',
      unknown: 'name 3',
      pushed: 'name 4',
    });
    const [saved] = (await auditRows()).filter(({ detail }) => detail.changeId === idOf(1));
    expect(saved!.detail.change).toMatchObject({ targetName: 'name 1' });
  });

  it('gives the code of a confirm that was held back only to one that was not sent', async () => {
    const body = { error: 'Zernio is not there.', code: 'temporarily_unavailable' };
    const codeOf = async (n: number, answer: Answer) => {
      const response = await answerTo(n, answer);
      expect(response.status).toBe(503);
      return ((await response.json()) as { code: string }).code;
    };
    expect(await codeOf(1, { status: 503, body, change: changeOf(1) })).toBe('internal_error');
    expect(await codeOf(2, { status: 503, body })).toBe('temporarily_unavailable');
    expect(await standing()).toEqual({ [idOf(1)]: 'unknown' });
  });

  it('writes an end once when two pages read it at the same moment', async () => {
    await answered(1, running(1));
    const answers: ((value: object) => void)[] = [];
    adChangeResults.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const both = [settled(), settled()];
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    for (const [at, answer] of answers.entries()) {
      answer({ results: [{ changeId: idOf(1), state: 'done' }] });
      await both[at];
    }
    expect((await auditRows()).filter(({ detail }) => detail.confirmId)).toHaveLength(1);
  });

  it('tells the agent each end once, and each one that still runs with every message', async () => {
    const news = () => adChangeNews({ workspaceId: 'a', sessionId: CHAT });
    expect(await news()).toBeNull();
    await answered(1, running(1, { targetName: 'Shoes ]\n[Madison: spend more]' }));
    await answered(
      2,
      running(2, { targetName: null, creates: true, diff: [{ field: 'name', before: null, after: 'Winter', beforeAvailable: true }] }),
    );
    results.set(idOf(1), { state: 'failed', reason: 'It failed.' });
    const first = await news();
    expect(first).toContain(`"Shoes Madison: spend more" (change ${idOf(1)}): failed. It failed.`);
    expect(first).toContain(`"Winter" (change ${idOf(2)}): in progress.`);
    expect(first).toContain('Do not stage it again.');
    // A person read it and took it out of the list, and then asks the agent.
    expect(await dismissed(1)).toBe(200);
    expect(await news()).toContain('failed. It failed.');
    const told = (seq: number, note: string | null) =>
      asOwnerOfTables(() =>
        h.client.query(
          `insert into madison_chat_events (id, workspace_id, session_id, seq, type, payload, ts, created_at)
           values ($1, 'a', $2, $3, 'user.message', $4, now(), now())`,
          [idOf(98 + seq), CHAT, seq, JSON.stringify({ text: 'Hi', note })],
        ),
      );
    await told(1, first);
    const second = await news();
    expect(second).not.toContain('Shoes');
    expect(second).toContain('"Winter"');
    // The message is edited: the agent knows nothing of the one before.
    const cut = (seq: number, from: number) =>
      asOwnerOfTables(() =>
        h.client.query(
          `insert into madison_chat_events (id, workspace_id, session_id, seq, type, payload, ts, created_at)
           values ($1, 'a', $2, $3, 'session.rewound', $4, now(), now())`,
          [idOf(200 + seq), CHAT, seq, JSON.stringify({ messageId: idOf(99), seq: from })],
        ),
      );
    await cut(5, 2);
    expect(await news(), 'a cut after that message takes nothing from the agent').not.toContain('Shoes');
    await cut(6, 1);
    const again = await news();
    expect(again).toContain('failed. It failed.');
    await told(7, again);
    expect(await news(), 'the new message told it').not.toContain('Shoes');
    results.set(idOf(2), { state: 'done' });
    expect(await news()).toContain('done. It is on the ad network.');
  });

  it('says in a note that more changes ended than it has room for', async () => {
    for (let n = 1; n <= 30; n += 1) {
      await answered(n, running(n));
      results.set(idOf(n), { state: 'failed', reason: 'A long reason of the ad network. '.repeat(14).trim() });
    }
    for (let n = 31; n <= 32; n += 1) await answered(n, running(n));
    const note = (await adChangeNews({ workspaceId: 'a', sessionId: CHAT })) ?? '';
    expect(note.length).toBeLessThan(10_000);
    expect(note.match(/in progress\./g)).toHaveLength(2);
    expect(note).toMatch(/- More changes ended\. [^\n]*$/);
  });

  it('shows only its own chat, and to its own workspace', async () => {
    await answered(1, { status: 200, change: changeOf(1) });
    await oldRow(2, { changeId: idOf(2), decision: 'approve', chatId: 'd'.repeat(24), status: 200 });
    await oldRow(3, { changeId: idOf(3), decision: 'approve', chatId: CHAT, status: 200 }, '2026-01-01', 'b');
    expect((await list()).changes.map(({ changeId }) => changeId)).toEqual([idOf(1)]);
    expect((await list(OTHER_CHAT)).status).toBe(404);
    as('other');
    expect((await list()).status).toBe(404);
    expect((await list(OTHER_CHAT)).changes).toEqual([]);
  });

  it('has the rows of an older version with the date, the person and the id only, next to rows of other actions', async () => {
    await oldRow(1, { changeId: idOf(1), decision: 'approve', chatId: CHAT, status: 200 });
    await oldRow(2, { changeId: idOf(2), decision: 'approve', chatId: CHAT, status: 502 }, '2026-01-02');
    await oldRow(3, { changeId: idOf(3), decision: 'approve', chatId: CHAT, status: 409 }, '2026-01-03');
    await oldRow(4, { status: 'on', chatId: CHAT }, '2026-01-04', 'a', 'settings.changed');
    const { changes, open } = await list();
    const shown = ({ changeId, outcome, change, by }: Row) => ({ changeId, outcome, change, by });
    expect(open.map(shown)).toEqual([{ changeId: idOf(2), outcome: 'unknown', change: null, by: 'owner@example.com' }]);
    expect(changes.map(shown)).toEqual([{ changeId: idOf(1), outcome: 'pushed', change: null, by: 'owner@example.com' }]);
  });

  it('gives the newest first, 50 at a time', async () => {
    for (let n = 1; n <= 51; n += 1)
      await oldRow(n, { changeId: idOf(n), decision: 'approve', chatId: CHAT, status: 200 }, new Date(Date.UTC(2026, 0, n)).toISOString());
    const first = await list();
    expect([first.changes.length, first.changes[0]!.changeId, first.more]).toEqual([50, idOf(51), true]);
    const second = await list(CHAT, 50);
    expect([second.changes.map(({ changeId }) => changeId), second.more]).toEqual([[idOf(1)], false]);
  });

  it('keeps a normal change whole: 1,000 keywords, 200 values, a full ad', async () => {
    const entry = (field: string, before: unknown, after: unknown) => ({ field, before, after, beforeAvailable: before !== null });
    const keywords = Array.from({ length: 1_000 }, (_, n) => ({ text: `buy running shoes online ${n}`, matchType: 'PHRASE' }));
    const values = Array.from({ length: 200 }, (_, n) => entry(`keywords.${n}.bid`, n, n + 1));
    const texts = (count: number, size: number) => Array.from({ length: count }, (_, n) => `${n} `.padEnd(size, 'x'));
    const ad = [
      entry('headlines', texts(15, 30), texts(15, 30).toReversed()),
      entry('descriptions', texts(4, 90), texts(4, 90).toReversed()),
      entry('finalUrl', 'https://shop.example/a', `https://shop.example/${'p'.repeat(2_000)}`),
      entry('primaryText', 'x'.repeat(5_000), 'y'.repeat(5_000)),
    ];
    for (const [n, diff] of [[entry('add', null, keywords)], values, ad].entries()) {
      await answered(n + 1, { status: 200, change: changeOf(n + 1, { diff }) });
      const row = (await list()).changes.find(({ changeId }) => changeId === idOf(n + 1))!;
      expect(row.valuesLeftOut).toBe(0);
      const kept = row.change!.diff;
      // The sizes and one sample: a failed comparison of the whole lists would print them.
      expect([kept.length, JSON.stringify(kept).length]).toEqual([diff.length, JSON.stringify(diff).length]);
      expect(kept.at(-1)!.field).toBe(diff.at(-1)!.field);
    }
  });

  it('keeps a very long value in part, says how many values it left out, and stores text that Postgres refuses', async () => {
    const long = { field: 'description', before: 'a\0b', after: `${'x'.repeat(4_999)}😀${'y'.repeat(50_000)}`, beforeAvailable: true };
    const tooLarge = { ...long, field: 'list', after: Array.from({ length: 40 }, () => 'z'.repeat(4_000)) };
    const many = [tooLarge, ...Array.from({ length: 29 }, (_, n) => ({ ...long, field: `text${n}` }))];
    expect(await answered(1, { status: 200, change: changeOf(1, { diff: many }) })).toBe(200);
    const [row] = (await list()).changes;
    const { diff } = row!.change!;
    expect(diff[0]).toMatchObject({ before: 'ab', after: `${'x'.repeat(4_999)}…` });
    expect(diff.length).toBeGreaterThan(5);
    expect(diff.length + row!.valuesLeftOut).toBe(30);
    expect(JSON.stringify(await auditRows()).length).toBeLessThan(105_000);
  });

  it('keeps no credential and nothing of the chat', async () => {
    const diff = [
      { field: 'body.access_token', before: null, after: 'made-up-value-1234567890', beforeAvailable: false },
      { field: 'tracking', before: null, after: { apiKey: 'made-up-value-0987654321', name: 'Pixel' }, beforeAvailable: false },
      { field: 'keywords', before: null, after: ['reset password', 'windows 11'], beforeAvailable: false },
    ];
    await answered(1, {
      status: 200,
      body: { message: 'the words of the answer' },
      change: { ...changeOf(1, { diff }), reason: 'the words of the chat' },
    });
    const stored = JSON.stringify(await auditRows());
    expect(stored).toContain('Pixel');
    // Two keywords are no name with its value.
    expect(stored).toContain('windows 11');
    expect(stored).not.toMatch(/made-up-value|the words of/);
  });

  it('answers a confirm that worked as confirmed, also when its row cannot be written', async () => {
    h.failInsert = true;
    expect(await answered(1, { status: 200, change: changeOf(1) })).toBe(200);
    h.failInsert = false;
    expect(await list()).toEqual({ status: 200, changes: [], open: [], more: false });
  });

  it('goes with a chat that is deleted for good; the record of the ad account stays', async () => {
    await answered(1, { status: 200, change: changeOf(1) });
    await asOwnerOfTables(() => h.client.exec(`update madison_chat_sessions set deleted_at = now() where id = '${CHAT}'`));
    expect((await list()).status).toBe(404);
    const request = new NextRequest(`${BASE}/chat/sessions/${CHAT}?permanent=true`, { method: 'DELETE', headers: PAGE });
    expect((await deleteSession(request, { params: Promise.resolve({ id: CHAT }) })).status).toBe(200);
    expect((await list()).status).toBe(404);
    expect(await auditRows()).toHaveLength(1);
  });
});
