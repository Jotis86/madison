import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The owner's switch for the model of the members: only an owner of a hosted workspace, from a page of this app, for the own workspace.

const h = vi.hoisted(() => ({ role: 'owner', save: vi.fn() }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: async () => ({ userId: 'u1', email: 'person@a.example', workspaceId: 'a' }) }));
vi.mock('@madison/core/madison/workspaces', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  withMadisonRequest: (_workspaceId: string, run: () => Promise<unknown>) => run(),
}));
vi.mock('@madison/core/db', () => ({ getDb: () => 'db' }));
vi.mock('@madison/core/db/client', () => ({
  getDb: () => 'db',
  currentWorkspaceId: () => 'a',
  withWorkspace: (_id: string, run: (db: unknown) => unknown) => run('db'),
}));
vi.mock('@madison/core/madison/members/members', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  roleOf: async () => h.role,
}));
vi.mock('@madison/core/madison/repositories/member-model.repository', () => ({ saveMembersChooseModel: h.save }));

import { PUT } from '../member-model/route';

const put = (body: unknown, origin = 'https://madison.test') =>
  PUT(
    new Request('https://madison.test/api/settings/member-model', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', host: 'madison.test', origin },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  h.role = 'owner';
  h.save.mockReset();
  vi.stubEnv('MADISON_MODE', 'cloud');
  vi.stubEnv('MADISON_AUTH_URL', 'https://madison.test');
});
afterEach(() => vi.unstubAllEnvs());

describe('the switch for the model of the members', () => {
  it('is saved by an owner for the own workspace', async () => {
    const answer = await put({ on: false });
    expect([answer.status, await answer.json()]).toEqual([200, { membersChooseModel: false }]);
    expect(h.save).toHaveBeenCalledExactlyOnceWith('db', 'a', false);
  });

  it('is refused to a member, from another site, in another form, and in a self-hosted Madison', async () => {
    h.role = 'member';
    expect((await put({ on: true })).status).toBe(403);
    h.role = 'owner';
    expect((await put({ on: true }, 'https://other.test')).status).toBe(403);
    for (const wrong of [{ on: 'yes' }, {}, { on: true, workspaceId: 'b' }]) expect((await put(wrong)).status).toBe(400);
    vi.stubEnv('MADISON_MODE', '');
    expect((await put({ on: true })).status).toBe(404);
    expect(h.save).not.toHaveBeenCalled();
  });
});
