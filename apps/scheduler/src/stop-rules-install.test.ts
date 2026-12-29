import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanyConfig } from '@madison/core/madison/company-schema';

/** The command with the real settings reader, the real reads and pauses, a database in memory, and answers in the shape of Zernio's. */
const h = vi.hoisted(() => ({ db: null as unknown, accounts: [] as unknown[] | undefined }));
vi.mock('@madison/core/db/client', async (original) => ({ ...(await original<object>()), getDb: () => h.db }));
vi.mock('@madison/core/madison/company-config', async (original) => {
  const real = await original<{ companyConfig: () => CompanyConfig }>();
  return { ...real, companyConfig: () => ({ ...real.companyConfig(), accounts: h.accounts }) };
});

import { madisonAudit } from '@madison/core/db/schema/madison-tenancy';
import { deleteSecret, NO_WORKSPACE_ID, OWNER_OPEN, putSecret } from '@madison/core/madison/repositories/secrets.repository';
import type { MadisonDb } from '@madison/core/madison/types';
import { CODES, stopRules } from './stop-rules';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });

const GOOGLE = {
  platform: 'google',
  customerId: '1234567890',
  socialAccountId: '65f000000000000000000a01',
  profileId: '65f000000000000000000a00',
  currency: 'EUR',
  timeZone: 'Europe/Berlin',
};
const CHANGE = { id: 'change', type: 'ads.set_status', status: 'paused' };
const ASK = { id: 'ask', type: 'approval.request', expiresIn: '1d', approvers: ['x@acme.example.com'] };
const rule = (name: string, ...steps: object[]) => ({
  id: name.replaceAll(' ', '-'),
  name,
  version: 'v1',
  status: 'active',
  trigger: { type: 'schedule', every: '1h' },
  subjects: { each: 'campaign', adAccounts: [{ accountId: GOOGLE.socialAccountId, adAccountId: GOOGLE.customerId }] },
  conditions: { all: [{ metric: 'cpc', window: 'last_3d', op: '>', value: 3 }] },
  steps,
});

let rules: ReturnType<typeof rule>[] = [];
let readOnly = false;
/** Each call to Zernio, as `METHOD path`. */
const calls: string[] = [];
const text = ({ lines }: { lines: string[] }) => lines.join('\n');

beforeAll(async () => {
  h.db = pg;
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);

beforeEach(async () => {
  h.accounts = [GOOGLE];
  calls.length = 0;
  readOnly = false;
  rules = [
    rule('Night stop', CHANGE),
    rule('Asks first', ASK, CHANGE),
    rule('Alert', { id: 'tell', type: 'notify.send' }),
    rule('Budget', CHANGE),
  ];
  await pg.delete(madisonAudit);
  vi.stubEnv('ZERNIO_URL', 'https://zernio.test');
  vi.stubEnv('ZERNIO_API_KEY', 'made-up-key');
  vi.stubEnv('ZERNIO_RULES_API_KEY', '');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const call = `${init.method} ${new URL(url).pathname.replace('/v2', '')}`;
      calls.push(call);
      const pause = /^POST \/automations\/([^/]+)\/pause$/.exec(call);
      if (pause) {
        rules = rules.map((one) => (one.id === pause[1] ? { ...one, status: 'paused' } : one));
        return Response.json({ id: pause[1], status: 'paused' });
      }
      if (call === 'GET /automations') return Response.json({ data: rules, pagination: { nextCursor: null } });
      if (call === 'GET /auth/verify')
        return Response.json({
          access: { readOnly, readOnlyResourceGroups: [], disabledResourceGroups: [], restricted: false },
          key: { scope: 'full' },
        });
      return Response.json({});
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the command on a real install', () => {
  it.each([[[]], [undefined]])('asks nothing of a Madison that was never connected (accounts: %j)', async (accounts) => {
    h.accounts = accounts;
    vi.stubEnv('ZERNIO_API_KEY', '');
    vi.stubEnv('MADISON_SECRET_KEY', 'ab'.repeat(32));
    for (const action of ['count', 'brief'] as const) expect(await stopRules(action)).toEqual({ code: CODES.ok, lines: [] });
    expect(calls).toEqual([]);
  });

  it.each([
    ['whose saved key does not open any more', 'zernio', 'cd'.repeat(32), 'zernio-api-key'],
    ['that has lost its MADISON_SECRET_KEY', 'zernio', '', 'zernio-api-key'],
    ['whose database is of another company folder', 'the-company-before', 'ab'.repeat(32), 'zernio-api-key'],
    // The rows that scripts/new-owner.sql writes.
    ['that waits for a new owner', 'zernio', 'ab'.repeat(32), OWNER_OPEN],
    ['that waits for a new owner, of no company folder', NO_WORKSPACE_ID, 'ab'.repeat(32), OWNER_OPEN],
  ])('asks a Madison %s, also with no ad account in its settings', async (_, workspaceId, secret, name) => {
    h.accounts = [];
    vi.stubEnv('ZERNIO_API_KEY', '');
    vi.stubEnv('MADISON_SECRET_KEY', secret);
    const row = { workspaceId, name };
    await putSecret(pg as unknown as MadisonDb, { ...row, sealed: 'made up', last4: 'wxyz' });
    const answer = await stopRules('count');
    await deleteSecret(pg as unknown as MadisonDb, row);
    expect(answer.code).toBe(CODES.unread);
    expect(text(answer)).toContain('Madison has no key or login that works for Zernio');
  });

  it('says that it has no key when the settings name an ad account, also one that is switched off', async () => {
    vi.stubEnv('ZERNIO_API_KEY', '');
    for (const account of [GOOGLE, { ...GOOGLE, enabled: false }]) {
      h.accounts = [account];
      const answer = await stopRules('count');
      expect(answer.code).toBe(CODES.unread);
      expect(text(answer)).toContain('Madison has no key or login that works for Zernio');
    }
    expect(calls).toEqual([]);
  });

  it('counts, then pauses only the rules that change ads without asking, and names them', async () => {
    const count = await stopRules('count');
    expect(count.code).toBe(CODES.choose);
    expect(text(count)).toContain('2 rules change your ads without asking.');
    expect(text(count)).toContain('2 more are on and stay on');
    const done = await stopRules('pause');
    expect(done).toEqual({ code: CODES.ok, lines: ['Paused:', '  - Night stop', '  - Budget', expect.stringMatching(/^2 rules stay on/)] });
    expect(rules.filter(({ status }) => status === 'active').map(({ name }) => name)).toEqual(['Asks first', 'Alert']);
    const [row] = await pg.select().from(madisonAudit);
    expect(row).toMatchObject({ action: 'rules.stopped', actorUserId: null, detail: { paused: 2, stillOn: 0, from: 'command' } });
  });

  it('offers no pause with a key that can only read', async () => {
    readOnly = true;
    // A key of its own: Madison keeps what a key may do for some time.
    vi.stubEnv('ZERNIO_API_KEY', 'made-up-key-that-reads');
    const answer = await stopRules('count');
    expect(answer.code).toBe(CODES.unread);
    expect(text(answer)).toContain('can only read, so it cannot pause them');
  });

  it('reads and changes nothing for a hosted Madison', async () => {
    vi.stubEnv('MADISON_MODE', 'cloud');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await stopRules('pause')).code).toBe(CODES.unread);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Only for a Madison on your own computer'));
    expect(calls).toEqual([]);
    log.mockRestore();
  });
});
