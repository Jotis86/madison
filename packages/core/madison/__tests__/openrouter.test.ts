import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rows: new Map<string, { sealed: string; last4: string }>(), told: vi.fn(), provider: vi.fn() }));
vi.mock('../repositories/secrets.repository', () => ({
  findSecret: async (_db: unknown, { name }: { name: string }) => h.rows.get(name) ?? null,
  putSecret: async (_db: unknown, { name, sealed, last4 }: { name: string; sealed: string; last4: string }) =>
    void h.rows.set(name, { sealed, last4 }),
  deleteSecret: async (_db: unknown, { name }: { name: string }) => void h.rows.delete(name),
}));
vi.mock('../services/agent-client', () => ({ readAgentProvider: h.provider, tellAgentModelChoiceChanged: h.told }));
vi.mock('@madison/core/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { modelLoginOf } from '../agent-login';
import { modelName } from '../providers/chat-models';
import { OPENROUTER_MODELS, openRouterModelProblem, openRouterOn } from '../providers/openrouter';
import { MODEL_ID_PATTERN, PROVIDER_KEYS, providersOf, SUGGESTED_MODELS } from '../providers/providers';
import { PROVIDER_KEY_ROWS, readModelChoice, readStoredProviderKey, storeModelChoice } from '../secrets/provider-key';
import { changeModelChoice, changeProviderKey, checkProviderKey } from '../setup/change-provider';
import { hasModel, hasNoLogin, loginNeeded } from '../setup/contract';

const OFF = { MADISON_SECRET_KEY: 'ab'.repeat(32), MADISON_AUTH: 'local' };
const ON = { ...OFF, MADISON_OPENROUTER: 'true' };
// In parts, so that the secret scan does not take a made-up key for a real one.
const KEY = ['sk', 'or', 'v1', 'made-up-key-abcdefghijklmnop0123WXYZ'].join('-');
const db = () => ({}) as never;
const fetchOf = (status: number) => vi.fn(async (..._args: Parameters<typeof fetch>) => new Response('{"data":{}}', { status }));
const caught = (call: Promise<unknown>) =>
  call.then(
    () => null,
    (error: unknown) => error as { status: number; message: string; param?: string },
  );

beforeEach(() => {
  h.rows.clear();
  h.provider.mockResolvedValue({ provider: null });
  h.told.mockResolvedValue(true);
});
afterEach(() => vi.clearAllMocks());

describe('the switch of OpenRouter', () => {
  it('is off by default, and only a self-hosted Madison can turn it on', () => {
    expect(openRouterOn(ON)).toBe(true);
    expect(openRouterOn(OFF)).toBe(false);
    for (const word of ['', 'false', '1', 'yes']) expect(openRouterOn({ ...ON, MADISON_OPENROUTER: word })).toBe(false);
    expect(openRouterOn({ MADISON_OPENROUTER: 'true' })).toBe(false);
    expect(openRouterOn({ MADISON_OPENROUTER: 'true', MADISON_MODE: 'cloud', MADISON_AUTH: 'zernio' })).toBe(false);
  });

  it('off: the page has no OpenRouter, a choice of it is refused in the words of before, and a stored one is not used', async () => {
    expect(providersOf({ openRouter: false })).toEqual(['claude', 'codex', 'gemini']);
    expect(providersOf({ openRouter: true })).toEqual(['claude', 'codex', 'gemini', 'openrouter']);
    const refused = await caught(changeModelChoice(db, { provider: 'openrouter' }, { canStore: true, env: OFF }));
    expect(refused).toMatchObject({ status: 400, param: 'provider' });
    expect(refused?.message).not.toMatch(/openrouter/i);
    await storeModelChoice(db(), { provider: 'openrouter', model: OPENROUTER_MODELS[0].id, endpointUrl: null }, ON);
    expect(await readModelChoice(db, OFF)).toMatchObject({ choice: { provider: 'claude', model: null }, stored: false });
    expect(await readModelChoice(db, ON)).toMatchObject({ choice: { provider: 'openrouter' }, stored: true });
  });
});

describe('the models of OpenRouter', () => {
  it('are one list, each with a name and an id that Madison takes', () => {
    expect(SUGGESTED_MODELS.openrouter).toEqual(OPENROUTER_MODELS.map(({ id }) => id));
    for (const { id, name } of OPENROUTER_MODELS) {
      expect(openRouterModelProblem(id), id).toBeNull();
      expect(id).toMatch(MODEL_ID_PATTERN);
      expect(modelName(id)).toBe(name);
      // These companies have a choice of their own.
      expect(id).not.toMatch(/^(?:anthropic|openai|google)\//);
    }
  });

  it.each([
    'openrouter/auto',
    '@preset/mine',
    '~vendor/x-latest',
    'z-ai/glm-5.4:free',
    'z-ai/glm-5.4:online',
    'z-ai/glm-5.4:batch',
    'glm-5.4',
    'z-ai/glm 5.4',
    'z-ai/',
    '',
  ])('refuses %s', (id) => {
    expect(openRouterModelProblem(id)).toMatch(/\.$/);
  });

  it('takes any other model, also with an ending that only changes the host', () => {
    for (const id of ['z-ai/glm-5.4:nitro', 'deepseek/deepseek-v4', 'Vendor/x'.toLowerCase()])
      expect(openRouterModelProblem(id)).toBeNull();
  });

  it('a choice always names its model: the first of the list when the person named none', async () => {
    expect(await changeModelChoice(db, { provider: 'openrouter' }, { canStore: true, env: ON })).toEqual({
      provider: 'openrouter',
      model: OPENROUTER_MODELS[0].id,
      endpointUrl: null,
    });
    expect(
      await caught(changeModelChoice(db, { provider: 'openrouter', model: 'openrouter/auto' }, { canStore: true, env: ON })),
    ).toMatchObject({ status: 400, param: 'model' });
    // An address of a custom endpoint is for OpenAI only.
    expect(
      await caught(
        changeModelChoice(db, { provider: 'openrouter', endpointUrl: 'https://gw.example.com/v1' }, { canStore: true, env: ON }),
      ),
    ).toMatchObject({ status: 400, param: 'endpointUrl' });
  });
});

describe('the key of OpenRouter', () => {
  it('is checked where OpenRouter says something of the key itself: its list of models answers any key', async () => {
    const fetchImpl = fetchOf(200);
    expect(await checkProviderKey('openrouter', KEY, { env: {}, fetchImpl })).toBe('works');
    expect(fetchImpl.mock.calls.map(([url, init]) => ({ url, headers: init?.headers, redirect: init?.redirect }))).toEqual([
      { url: 'https://openrouter.ai/api/v1/key', headers: { authorization: `Bearer ${KEY}` }, redirect: 'manual' },
    ]);
    await checkProviderKey('openrouter', KEY, { env: { MADISON_OPENROUTER_URL: 'http://127.0.0.1:9/' }, fetchImpl });
    expect(fetchImpl.mock.calls[1]![0]).toBe('http://127.0.0.1:9/api/v1/key');
  });

  it('is refused on a 401 only, and unclear with no answer', async () => {
    expect(await checkProviderKey('openrouter', KEY, { fetchImpl: fetchOf(401) })).toBe('refused');
    for (const status of [302, 403, 429, 500])
      expect(await checkProviderKey('openrouter', KEY, { fetchImpl: fetchOf(status) })).toBe('unclear');
    const down = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await checkProviderKey('openrouter', KEY, { fetchImpl: down })).toBe('unclear');
  });

  it('is stored sealed in a row of its own; a refused one or one of another form is not stored, nor repeated', async () => {
    expect(await changeProviderKey(db, 'openrouter', { key: KEY }, { canStore: true, env: ON, fetchImpl: fetchOf(200) })).toEqual({
      checked: true,
    });
    expect([...h.rows.keys()]).toEqual(['openrouter-api-key']);
    expect(h.rows.get('openrouter-api-key')!.sealed).not.toContain(KEY);
    expect(await readStoredProviderKey(db, 'openrouter', ON)).toBe(KEY);
    expect(await readStoredProviderKey(db, 'openai', ON)).toBeNull();
    h.rows.clear();
    const refused = await caught(changeProviderKey(db, 'openrouter', { key: KEY }, { canStore: true, env: ON, fetchImpl: fetchOf(401) }));
    expect(refused).toMatchObject({
      status: 400,
      param: 'key',
      message: 'OpenRouter does not accept this key. Check it, and paste it again.',
    });
    const other = ['sk', 'proj', 'made-up-key-abcdefghijklmnop0123'].join('-');
    const wrong = await caught(changeProviderKey(db, 'openrouter', { key: other }, { canStore: true, env: ON, fetchImpl: fetchOf(200) }));
    expect(wrong).toMatchObject({ status: 400, param: 'key' });
    expect(wrong?.message).not.toContain(other);
    expect(h.rows.size).toBe(0);
  });

  it('has one row for each key name', () => {
    expect(new Set(PROVIDER_KEYS.map((name) => PROVIDER_KEY_ROWS[name])).size).toBe(PROVIDER_KEYS.length);
  });
});

describe('the login of an install that runs on OpenRouter', () => {
  const login = (openrouterKey?: 'settings' | 'app' | null) => ({
    claude: null,
    model: modelLoginOf({ provider: { running: 'openrouter' }, ...(openrouterKey === undefined ? {} : { openrouterKey }) }),
  });

  it('is its key', () => {
    expect(login('settings').model).toEqual({ runtime: 'openrouter', needed: false, signedIn: true, how: 'settings_key' });
    expect(hasModel(login('app'))).toBe(true);
    expect(loginNeeded(login(null))).toBe(true);
    expect(hasNoLogin(login(null))).toBe(true);
    // Not known: it holds nothing back.
    expect([loginNeeded(login()), hasModel(login())]).toEqual([false, false]);
  });
});
