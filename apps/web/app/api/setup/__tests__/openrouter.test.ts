import { createHash } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  requireStaffApi: vi.fn(),
  rows: new Map<string, { sealed: string; last4: string }>(),
  tellAgent: vi.fn(),
  askModel: vi.fn(),
  readAgentProvider: vi.fn(),
  log: vi.fn(),
  openRouter: vi.fn(),
}));
vi.mock('@madison/core/logger', () => ({ logger: { info: h.log, warn: h.log, error: h.log } }));
vi.mock('@/libs/auth', () => ({ requireStaffApi: h.requireStaffApi }));
vi.mock('@madison/core/db', () => ({ getDb: () => ({}) }));
vi.mock('@madison/core/madison/repositories/secrets.repository', () => ({
  findSecret: async (_db: unknown, { name }: { name: string }) => h.rows.get(name) ?? null,
  putSecret: async (_db: unknown, { name, sealed, last4 }: { name: string; sealed: string; last4: string }) =>
    void h.rows.set(name, { sealed, last4 }),
  deleteSecret: async (_db: unknown, { name }: { name: string }) => void h.rows.delete(name),
}));
vi.mock('@madison/core/madison/services/agent-client', () => ({
  tellAgentModelChoiceChanged: h.tellAgent,
  tellAgentOpenRouterModel: h.askModel,
  readAgentProvider: h.readAgentProvider,
  readAgentLogin: vi.fn(async () => null),
  readAgentCodexSignIn: vi.fn(async () => null),
}));
// The real services, without the rest of the index.
vi.mock('@madison/core/madison', async () => ({
  ...(await import('@madison/core/madison/secrets/provider-key')),
  ...(await import('@madison/core/madison/setup/change-provider')),
  ...(await import('@madison/core/madison/services/agent-client')),
}));

import { GET as KEY_FOR_AGENT } from '../../internal/madison/provider-key/[name]/route';
import { DELETE as DELETE_KEY, PUT as PUT_KEY } from '../model/keys/[name]/route';
import { POST as ASK_MODEL } from '../model/openrouter/route';
import { GET as COME_BACK } from '../model/openrouter/sign-in/[state]/route';
import { POST as SIGN_IN } from '../model/openrouter/sign-in/route';
import { GET, PUT } from '../model/route';

// In parts, so that the secret scan does not take a made-up key for a real one.
const KEY = ['sk', 'or', 'v1', 'made-up-for-a-test-abcdefghijklmnop-wxyz'].join('-');
const CALLBACK = 'callback-token-of-the-agent-service';
const SITE = 'http://127.0.0.1:3000';
const ROUTE = '/api/setup/model/openrouter';
const request = (method: string, path: string, { body, origin = SITE }: { body?: unknown; origin?: string } = {}) =>
  new Request(`${SITE}${path}`, {
    method,
    headers: { host: '127.0.0.1:3000', origin },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const named = (name: string) => ({ params: Promise.resolve({ name }) });
const keyForAgent = () =>
  KEY_FOR_AGENT(
    new Request('http://web:3000/api/internal/madison/provider-key/openrouter', { headers: { authorization: `Bearer ${CALLBACK}` } }),
    named('openrouter'),
  );
const comeBack = (state: string, query = '', host = '127.0.0.1:3000') =>
  COME_BACK(new Request(`http://${host}${ROUTE}/sign-in/${state}${query}`, { headers: { host } }), { params: Promise.resolve({ state }) });
/** Starts a sign-in on `page`, and gives OpenRouter's address with the state of the way back. */
async function start(page = '/settings') {
  const response = await SIGN_IN(request('POST', `${ROUTE}/sign-in`, { body: { page } }));
  expect(response.status).toBe(200);
  const url = new URL(((await response.json()) as { url: string }).url);
  const back = new URL(url.searchParams.get('callback_url')!);
  return { url, back, state: back.pathname.split('/').at(-1)! };
}

beforeEach(() => {
  vi.resetAllMocks();
  h.rows.clear();
  vi.stubEnv('MADISON_AUTH', 'local');
  vi.stubEnv('MADISON_OPENROUTER', 'true');
  vi.stubEnv('MADISON_SECRET_KEY', 'ab'.repeat(32));
  vi.stubEnv('MADISON_AGENT_CALLBACK_TOKEN', CALLBACK);
  vi.stubEnv('MADISON_OPENROUTER_URL', 'http://openrouter.test');
  vi.stubGlobal('fetch', h.openRouter);
  h.openRouter.mockImplementation(async (url: string) =>
    Response.json(String(url).endsWith('/auth/keys') ? { key: KEY } : { data: { label: 'Madison', limit: 25 } }),
  );
  h.requireStaffApi.mockResolvedValue({ workspaceId: 'w1' });
  h.tellAgent.mockResolvedValue(true);
  h.askModel.mockResolvedValue(true);
  h.readAgentProvider.mockResolvedValue({ provider: null, openRouterSendsNoKey: null, openRouterTest: null });
});
afterEach(() => {
  // Whatever happened: the key is in no log line.
  expect(JSON.stringify(h.log.mock.calls)).not.toContain(KEY);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('without the switch', () => {
  it('has no route and no trace of OpenRouter', async () => {
    const { state } = await start();
    vi.stubEnv('MADISON_OPENROUTER', '');
    const answers = await Promise.all([
      ASK_MODEL(request('POST', ROUTE, { body: { action: 'test', model: 'z-ai/glm-5.4' } })),
      SIGN_IN(request('POST', `${ROUTE}/sign-in`, { body: { page: '/settings' } })),
      comeBack(state, '?code=c'),
      PUT_KEY(request('PUT', '/api/setup/model/keys/openrouter', { body: { key: KEY } }), named('openrouter')),
      DELETE_KEY(request('DELETE', '/api/setup/model/keys/openrouter'), named('openrouter')),
      keyForAgent(),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([404, 404, 404, 404, 404, 404]);
    expect((await PUT(request('PUT', '/api/setup/model', { body: { provider: 'openrouter' } }))).status).toBe(400);
    expect(await (await GET()).text()).not.toMatch(/openrouter/i);
    expect(h.rows.size).toBe(0);
  });

  it('lets the owner remove a key that is still stored, and does nothing else with it', async () => {
    const { state } = await start();
    await comeBack(state, '?code=c');
    expect(h.rows.size).toBe(1);
    vi.stubEnv('MADISON_OPENROUTER', '');
    const { model } = await (await GET()).json();
    expect([model.openRouter, model.leftOpenRouterKey.source]).toEqual([undefined, 'stored']);
    expect((await keyForAgent()).status).toBe(404);
    const removed = await DELETE_KEY(request('DELETE', '/api/setup/model/keys/openrouter'), named('openrouter'));
    expect(removed.status).toBe(200);
    expect(await removed.text()).not.toMatch(/openrouter/i);
    expect(h.rows.size).toBe(0);
  });

  it('is off in a hosted Madison, also with the switch', async () => {
    vi.stubEnv('MADISON_AUTH', '');
    expect((await comeBack('any', '?code=c')).status).toBe(404);
    expect((await keyForAgent()).status).toBe(404);
  });
});

describe('the sign-in', () => {
  it('opens OpenRouter with PKCE, a limit, and a way back that OpenRouter takes', async () => {
    const { url, back } = await start('/setup?step=brain');
    expect(url.origin + url.pathname).toBe('http://openrouter.test/auth');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('limit')).toBe('25');
    expect(back.host).toBe('localhost:3000');
  });

  it('goes on to the address that the person has open, keeps the key sealed, and lands on their page', async () => {
    const { url, back, state } = await start('/setup?step=brain');
    const first = await comeBack(state, '?code=the-code', back.host);
    expect(first.headers.get('location')).toBe(`${SITE}${ROUTE}/sign-in/${state}?code=the-code`);
    expect(h.openRouter).not.toHaveBeenCalled();

    const landed = await comeBack(state, '?code=the-code');
    expect(landed.status).toBe(303);
    expect(landed.headers.get('location')).toBe('/setup?step=brain&openrouter=connected');
    const sent = JSON.parse(h.openRouter.mock.calls[0]![1].body as string);
    expect(sent.code).toBe('the-code');
    expect(createHash('sha256').update(sent.code_verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
    expect(JSON.stringify([...h.rows])).not.toContain(KEY);
    expect(await (await keyForAgent()).json()).toEqual({ key: KEY });
    const page = await (await GET()).json();
    expect(page.model.openRouter.key.source).toBe('stored');
    expect(JSON.stringify(page)).not.toContain(KEY);
    expect(h.tellAgent).toHaveBeenCalledTimes(1);
  });

  it('counts once', async () => {
    const { state } = await start();
    await comeBack(state, '?code=one');
    const again = await comeBack(state, '?code=two');
    expect(again.headers.get('location')).toBe('/settings?openrouter=expired');
    expect(h.openRouter.mock.calls.filter(([url]) => String(url).endsWith('/auth/keys'))).toHaveLength(1);
  });

  it('leads back to the same page after Deny, and when OpenRouter gives no key', async () => {
    const denied = await start('/chat');
    expect((await comeBack(denied.state)).headers.get('location')).toBe('/chat?openrouter=denied');
    h.openRouter.mockResolvedValue(Response.json({ error: { message: `bad ${KEY}` } }, { status: 403 }));
    const refused = await start('/chat');
    expect((await comeBack(refused.state, '?code=c')).headers.get('location')).toBe('/chat?openrouter=failed');
    expect(h.rows.size).toBe(0);
  });

  it('says so when the key cannot be kept', async () => {
    h.openRouter.mockImplementation(async (url: string) =>
      String(url).endsWith('/auth/keys') ? Response.json({ key: KEY }) : Response.json({}, { status: 401 }),
    );
    const { state } = await start();
    expect((await comeBack(state, '?code=c')).headers.get('location')).toBe('/settings?openrouter=not-saved');
  });

  it('asks for a login first when the session is over, and spends nothing', async () => {
    const { state } = await start('/chat');
    h.requireStaffApi.mockRejectedValueOnce(new Error('signed out'));
    expect((await comeBack(state, '?code=c')).headers.get('location')).toMatch(/^\/\?error=/);
    expect(h.openRouter).not.toHaveBeenCalled();
  });

  it('takes a state only from a sign-in that began here, and a page only of the app', async () => {
    expect((await comeBack('made-up', '?code=c')).headers.get('location')).toBe('/settings?openrouter=expired');
    const { state } = await start('https://evil.example/x');
    expect((await comeBack(state)).headers.get('location')).toBe('/settings?openrouter=denied');
    const other = await SIGN_IN(request('POST', `${ROUTE}/sign-in`, { body: { page: '/' }, origin: 'https://evil.example' }));
    expect(other.status).toBe(403);
  });
});

describe('the tool test', () => {
  it('is asked for by the name of the model that the page shows', async () => {
    const ask = (body: object) => ASK_MODEL(request('POST', ROUTE, { body }));
    expect((await ask({ action: 'read-only', model: 'z-ai/glm-5.4' })).status).toBe(200);
    expect(h.askModel).toHaveBeenCalledWith({ action: 'read-only', model: 'z-ai/glm-5.4' });
    expect((await ask({ action: 'allow-all', model: 'z-ai/glm-5.4' })).status).toBe(400);
    h.askModel.mockResolvedValue(false);
    expect((await ask({ action: 'test', model: 'z-ai/glm-5.4' })).status).toBe(409);
  });
});
