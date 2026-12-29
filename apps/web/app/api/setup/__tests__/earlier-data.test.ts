import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';

const h = vi.hoisted(() => ({ requireStaffApi: vi.fn(), readRules: vi.fn() }));
vi.mock('@madison/core/madison/user-rules/rules-before-delete', () => ({ readRulesBeforeDelete: h.readRules }));
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));

import { earlierData, resetEarlierData, SETUP_WAITS_MS } from '@/libs/setup/earlier-data';

import { DELETE, GET } from '../../internal/setup/earlier-data/route';
import { GET as readRules, POST } from '../earlier-data/route';

const SITE = 'http://127.0.0.1:3000';
const TOKEN = 'a1'.repeat(32);
const choose = (body: unknown, origin: string | null = SITE) =>
  POST(
    new Request(`${SITE}/api/setup/earlier-data`, {
      method: 'POST',
      headers: { host: '127.0.0.1:3000', 'content-type': 'application/json', ...(origin ? { origin } : {}) },
      body: JSON.stringify(body),
    }),
  );
/** What setup asks, from the terminal: with the token of its run. */
const setupAsks = async (authorization: string | null = `Bearer ${TOKEN}`) => {
  const response = await GET(
    new Request(`${SITE}/api/internal/setup/earlier-data`, { headers: authorization ? { authorization } : {} }) as never,
  );
  return { status: response.status, body: (await response.json()) as { choice?: unknown } };
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
  resetEarlierData();
  vi.stubEnv('MADISON_AUTH', 'local');
  vi.stubEnv('MADISON_SETUP_TOKEN', TOKEN);
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'zernio' });
  h.readRules.mockResolvedValue({ state: 'never-connected' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('the choice about the data of an earlier Madison', () => {
  it('is nothing to choose without the token of a run of setup, or with a token that setup does not make', async () => {
    for (const value of ['', 'short', 'A1'.repeat(32), `${TOKEN} `.repeat(2)]) {
      vi.stubEnv('MADISON_SETUP_TOKEN', value);
      expect(earlierData()).toBeNull();
      expect((await setupAsks(`Bearer ${value}`)).status).toBe(401);
      expect((await choose({ choice: 'keep' })).status).toBe(409);
    }
  });

  it('gives setup the answer only with its token, and the answer is only the choice', async () => {
    expect((await setupAsks(null)).status).toBe(401);
    expect((await setupAsks(`Bearer ${'b2'.repeat(32)}`)).status).toBe(401);
    expect(await setupAsks()).toEqual({ status: 200, body: { choice: null } });
    expect(earlierData()).toEqual({ setupWaits: true, choice: null });
  });

  it('starts fresh only after the typed confirm, and only while setup waits', async () => {
    // Setup has not asked: it does not wait, so nothing would delete the data.
    expect((await choose({ choice: 'fresh', confirm: 'delete' })).status).toBe(409);
    await setupAsks();
    for (const body of [
      { choice: 'fresh' },
      { choice: 'fresh', confirm: 'yes' },
      { choice: 'fresh', confirm: 'DELETE' },
      { choice: 'run' },
      null,
    ]) {
      expect((await choose(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await setupAsks()).body.choice).toBeNull();
    const answer = await choose({ choice: 'fresh', confirm: 'delete' });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ earlierData: { setupWaits: true, choice: 'fresh' } });
    expect((await setupAsks()).body.choice).toBe('fresh');
    // Given once: keep after fresh changes nothing.
    expect((await choose({ choice: 'keep' })).status).toBe(409);
    expect((await setupAsks()).body.choice).toBe('fresh');
  });

  const on = (over: object = {}) => ({ state: 'read', on: 3, automatic: 0, complete: true, readOnly: false, ...over });
  const FRESH = { choice: 'fresh', confirm: 'delete' };

  it.each([
    ['a rule changes ads without asking', on({ automatic: 1 })],
    ['Madison cannot read all rules', on({ complete: false })],
    ['Madison has no key that works', { state: 'no-key' }],
    ['Zernio gives no answer', new Error('made up')],
  ])('deletes nothing without the choice of the person when %s', async (_, found) => {
    if (found instanceof Error) h.readRules.mockRejectedValue(found);
    else h.readRules.mockResolvedValue(found);
    await setupAsks();
    const answer = await choose(FRESH);
    expect(answer.status).toBe(409);
    expect(JSON.stringify(await answer.json())).toContain(
      found instanceof Error
        ? 'Nothing was deleted: Madison could not read your rules in Zernio. Try again.'
        : 'Nothing was deleted: rules in Zernio can still change your ads.',
    );
    expect((await setupAsks()).body.choice).toBeNull();
    expect((await choose({ ...FRESH, rules: 'off' })).status).toBe(400);
    expect((await choose({ ...FRESH, rules: 'keep' })).status).toBe(200);
    expect((await setupAsks()).body.choice).toBe('fresh');
  });

  it('starts fresh when no rule can change ads without asking, and asks Zernio only while a choice is open', async () => {
    h.readRules.mockResolvedValue(on());
    expect((await choose(FRESH)).status).toBe(409);
    expect(h.readRules).not.toHaveBeenCalled();
    await setupAsks();
    expect((await choose(FRESH)).status).toBe(200);
    expect(h.readRules).toHaveBeenCalledTimes(1);
  });

  it('gives the page what goes on in Zernio, only to the owner and only while there is earlier data', async () => {
    const page = () => readRules();
    h.readRules.mockResolvedValue(on({ automatic: 2 }));
    expect(await (await page()).json()).toEqual(on({ automatic: 2 }));
    h.readRules.mockClear();
    vi.stubEnv('MADISON_SETUP_TOKEN', '');
    expect((await page()).status).toBe(409);
    vi.stubEnv('MADISON_SETUP_TOKEN', TOKEN);
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await page()).status).toBe(401);
    expect(h.readRules).not.toHaveBeenCalled();
  });

  it('keeps the data at any time, and then cannot start fresh from the page', async () => {
    expect((await choose({ choice: 'keep' })).status).toBe(200);
    await setupAsks();
    expect((await choose({ choice: 'fresh', confirm: 'delete' })).status).toBe(409);
    expect((await setupAsks()).body.choice).toBe('keep');
  });

  it('says that setup does not wait any more when it stopped asking', async () => {
    vi.useFakeTimers();
    await setupAsks();
    vi.advanceTimersByTime(SETUP_WAITS_MS + 1);
    expect(earlierData()).toEqual({ setupWaits: false, choice: null });
    expect((await choose({ choice: 'fresh', confirm: 'delete' })).status).toBe(409);
  });

  it('when setup stops with no answer (Ctrl-C), a fresh that it did not take is no answer, and the page shows the command', async () => {
    const setupStops = async (authorization: string | null = `Bearer ${TOKEN}`) =>
      (
        await DELETE(
          new Request(`${SITE}/api/internal/setup/earlier-data`, {
            method: 'DELETE',
            headers: authorization ? { authorization } : {},
          }) as never,
        )
      ).status;
    await setupAsks();
    expect((await choose({ choice: 'fresh', confirm: 'delete' })).status).toBe(200);
    // Only with the token of the run.
    expect(await setupStops(null)).toBe(401);
    expect(await setupStops(`Bearer ${'b2'.repeat(32)}`)).toBe(401);
    expect(earlierData()).toEqual({ setupWaits: true, choice: 'fresh' });
    expect(await setupStops()).toBe(200);
    expect(earlierData()).toEqual({ setupWaits: false, choice: null });
    expect((await choose({ choice: 'fresh', confirm: 'delete' })).status).toBe(409);
    expect((await choose({ choice: 'keep' })).status).toBe(200);
    // A keep stays a keep.
    expect(await setupStops()).toBe(200);
    expect(earlierData()).toEqual({ setupWaits: false, choice: 'keep' });
  });

  it('takes the answer only from the logged-in owner, on a page of this app', async () => {
    await setupAsks();
    expect((await choose({ choice: 'fresh', confirm: 'delete' }, 'https://evil.example')).status).toBe(403);
    expect((await choose({ choice: 'fresh', confirm: 'delete' }, null)).status).toBe(403);
    h.requireStaffApi.mockRejectedValue(new ApiError({ code: ErrorCodes.MISSING_CREDENTIALS, status: 401, message: 'Log in first' }));
    expect((await choose({ choice: 'fresh', confirm: 'delete' })).status).toBe(401);
    expect((await setupAsks()).body.choice).toBeNull();
  });
});
