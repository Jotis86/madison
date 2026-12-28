import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Database, madisonAuthUsers, madisonAuthVerifications, madisonSignups, madisonWorkspaces } from '@madison/core/db';
import { readCaps } from '@madison/core/limits/policy';

// As in the app: better-auth leaves out its own look at the addresses in a test. It reads this when it loads.
vi.hoisted(() => Object.assign(process.env, { NODE_ENV: 'development', TEST: '' }));

import { createCloudAuth } from '../cloud-auth';
import { createMadisonAuth } from '../madison-auth';
import { config as staffConfig, cookieHeader, createTestDatabase, MADISON, STAFF, ZERNIO } from './sign-in-harness';

// Where a login ends, in the browser: from the three addresses of its start to the address of the answer. For both ways to log in of a
// hosted Madison, and for the one with a list of staff.

type Way = 'hosted, Zernio' | 'hosted, Google' | 'staff list, Zernio';
const WAYS: Way[] = ['hosted, Zernio', 'hosted, Google', 'staff list, Zernio'];
type Addresses = { callbackURL?: string; newUserCallbackURL?: string; errorCallbackURL?: string };

const PERSON = { ...STAFF, sub: 'a'.repeat(24) };
const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function fakeServices(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { origin, pathname } = new URL(new Request(input, init).url);
      if (pathname.endsWith('/siteverify')) return Response.json({ success: true, hostname: 'localhost', action: 'sign-in' });
      const token = { access_token: 'access-1', refresh_token: 'refresh-1', token_type: 'Bearer', expires_in: 3600 };
      if (origin === 'https://oauth2.googleapis.com')
        return Response.json({
          ...token,
          id_token: `${base64url({ alg: 'RS256', kid: 'k1' })}.${base64url({ iss: 'https://accounts.google.com', aud: 'google-client', ...PERSON })}.sig`,
          scope: 'openid email profile',
        });
      if (origin === ZERNIO && pathname === '/api/oauth/token')
        return Response.json({ ...token, scope: 'accounts:read accounts:write ads:read ads:write email' });
      if (origin === ZERNIO && pathname === '/api/oauth/userinfo') return Response.json(PERSON);
      if (origin === ZERNIO && pathname === '/v2/auth/verify')
        return Response.json({ user: { id: PERSON.sub }, workspace: { id: 'c'.repeat(24), name: 'Acme' }, access: {} });
      return Response.json({});
    }),
  );
}

let db: Database;
const authOf = (way: Way) => {
  if (way === 'staff list, Zernio') return createMadisonAuth(staffConfig, db);
  const { zernioUrl, clientId, clientSecret, secret } = staffConfig;
  return createCloudAuth(
    {
      mode: 'cloud',
      signIn: 'both',
      zernio: { zernioUrl, clientId, clientSecret },
      secret,
      baseUrl: MADISON,
      googleClientId: 'google-client',
      googleClientSecret: 'google-secret',
      turnstileSecretKey: 'turnstile-secret',
      turnstileSiteKey: 'turnstile-site',
      caps: readCaps({}),
    },
    db,
    { killSwitchOn: async () => false, membershipDb: async () => db, connectLogin: async () => 'stored', addedSignIn: async () => {} },
  );
};

type Auth = { handler: (request: Request) => Promise<Response> };
const start = (auth: Auth, way: Way, addresses: Addresses) =>
  auth.handler(
    new Request(`${MADISON}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: MADISON, 'x-captcha-response': 'ok' },
      body: JSON.stringify({ provider: way.endsWith('Google') ? 'google' : 'zernio', ...addresses }),
    }),
  );

/** The address that the browser shows after the login. `answer`: what the provider sends back; `browser`: another one than of the start. */
async function landing(
  way: Way,
  addresses: Addresses,
  {
    answer = { code: 'code-1' },
    browser = 'the same',
    auth = authOf(way) as Auth,
  }: { answer?: Record<string, string>; browser?: 'the same' | 'another'; auth?: Auth } = {},
): Promise<URL> {
  fakeServices();
  const started = await start(auth, way, addresses);
  if (started.status !== 200) throw new Error(`The login did not start: ${started.status}`);
  const asked = new URL(((await started.json()) as { url: string }).url);
  const back = new URL(asked.searchParams.get('redirect_uri')!);
  back.search = new URLSearchParams({ ...answer, state: asked.searchParams.get('state')! }).toString();
  const answered = await auth.handler(new Request(back, { headers: browser === 'the same' ? { Cookie: cookieHeader(started) } : {} }));
  return new URL(answered.headers.get('location')!, back);
}
const shown = (url: URL) => `${url.origin === MADISON ? '' : url.origin}${url.pathname}${url.search}`;

beforeAll(async () => {
  db = await createTestDatabase();
});
beforeEach(async () => {
  await db.delete(madisonAuthUsers);
  await db.delete(madisonWorkspaces);
  await db.delete(madisonSignups);
  await db.delete(madisonAuthVerifications);
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(['/.//other.example', '/a/..//other.example/x', '/%2e//other.example'])(
  'a person of the staff list who adds an account ends at a page of the app: %s',
  async (address) => {
    fakeServices();
    const auth = authOf('staff list, Zernio') as Auth;
    const started = await start(auth, 'staff list, Zernio', { callbackURL: '/' });
    const asked = new URL(((await started.json()) as { url: string }).url);
    const back = new URL(asked.searchParams.get('redirect_uri')!);
    back.search = new URLSearchParams({ code: 'code-1', state: asked.searchParams.get('state')! }).toString();
    const signedIn = await auth.handler(new Request(back, { headers: { Cookie: cookieHeader(started) } }));
    const linked = await auth.handler(
      new Request(`${MADISON}/api/auth/link-social`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: MADISON, Cookie: cookieHeader(signedIn) },
        body: JSON.stringify({ provider: 'zernio', callbackURL: address, errorCallbackURL: address }),
      }),
    );
    expect(linked.status).toBe(200);
    const state = new URL(((await linked.json()) as { url: string }).url).searchParams.get('state')!;
    back.search = new URLSearchParams({ code: 'code-2', state }).toString();
    const answered = await auth.handler(new Request(back));
    expect(shown(new URL(answered.headers.get('location')!, back))).toBe('/?error=state_mismatch');
  },
);

describe.each(WAYS)('a login (%s)', (way) => {
  it.each([
    ['/', '/setup'],
    ['/join', '/setup?next=%2Frules'],
    ['/join?next=%2Frules%3Ftab%3Dx', '/setup?next=%2Frules%3Ftab%3Dx'],
    ['/join?invite=abc', '/join?invite=abc'],
    ['/settings?tab=x&tab=y', '/setup'],
    ['/chat?ask=%C3%BC%20%2F%2Fa%5Cb', '/setup'],
  ])('leads a new person and a known one to the page that was asked for: %s, %s', async (callbackURL, newUserCallbackURL) => {
    const addresses = { callbackURL, newUserCallbackURL, errorCallbackURL: '/' };
    const first = await landing(way, addresses);
    first.searchParams.delete('welcome');
    const firstPage = new URL(newUserCallbackURL, MADISON);
    expect([first.origin, first.pathname, [...first.searchParams]]).toEqual([MADISON, firstPage.pathname, [...firstPage.searchParams]]);
    expect(shown(await landing(way, addresses))).toBe(callbackURL);
  });

  it.each(['/', '/?invite=abc', '/?next=%2Frules', '/?invite=abc&next=%2Fsettings%3Ftab%3Dx'])(
    'that the person ends, or that comes back in another browser, leads to %s with the reason',
    async (errorCallbackURL) => {
      const addresses = { callbackURL: '/', newUserCallbackURL: '/setup', errorCallbackURL };
      const glue = errorCallbackURL.includes('?') ? '&' : '?';
      expect(shown(await landing(way, addresses, { answer: { error: 'access_denied' } }))).toBe(
        `${errorCallbackURL}${glue}error=access_denied`,
      );
      expect(shown(await landing(way, addresses, { browser: 'another' }))).toBe(`${errorCallbackURL}${glue}error=state_mismatch`);
    },
  );

  it.each([
    '/.//other.example',
    '/..//other.example/x',
    '/x/..//other.example',
    '/%2e//other.example',
    '/%2E%2E//other.example?a=1',
    '/./%2e//other.example',
    '/no-such-page',
    '/api/workspace/export',
    '/chat/../admin',
  ])('leads to the first page for an address that is no page of the app: %s', async (address) => {
    const addresses = { callbackURL: address, newUserCallbackURL: address, errorCallbackURL: address };
    const first = await landing(way, addresses);
    first.searchParams.delete('welcome');
    expect(shown(first)).toBe('/');
    expect(shown(await landing(way, addresses))).toBe('/');
    expect(shown(await landing(way, addresses, { answer: { error: 'access_denied' } }))).toBe('/?error=access_denied');
    expect(shown(await landing(way, addresses, { browser: 'another' }))).toBe('/?error=state_mismatch');
  });

  it('starts with no address of another site', async () => {
    fakeServices();
    for (const address of ['https://other.example', '//other.example', '/\\other.example', 'https:other.example', '/\t/other.example'])
      for (const name of ['callbackURL', 'newUserCallbackURL', 'errorCallbackURL'])
        expect((await start(authOf(way), way, { callbackURL: '/', [name]: address })).status, `${name} ${address}`).toBe(403);
  });

  it('has no page that confirms an address by a link', async () => {
    for (const path of ['verify-email', 'verify-email/', '%76erify-email', '/verify-email', 'x/../verify-email', 'VERIFY-EMAIL'])
      for (const callbackURL of ['/rules', '/.//other.example']) {
        const address = `${MADISON}/api/auth/${path}?${new URLSearchParams({ token: 'abc', callbackURL })}`;
        const answered = await authOf(way).handler(new Request(address));
        expect([answered.status, answered.headers.get('location')], address).toEqual([404, null]);
      }
  });

  it('takes a page by its whole address, and one with an address from before the pages moved', async () => {
    expect(shown(await landing(way, { callbackURL: `${MADISON}/rules?a=1`, newUserCallbackURL: `${MADISON}/rules?a=1` }))).toMatch(
      /^\/rules\?a=1/,
    );
    expect(shown(await landing(way, { callbackURL: '/app/chat', newUserCallbackURL: '/app/chat' }))).toBe('/chat');
  });
});

it('leads to the page also where Madison takes its own address from the request', async () => {
  const auth = createMadisonAuth({ ...staffConfig, baseUrl: undefined }, db);
  const addresses = { callbackURL: '/settings?tab=x', errorCallbackURL: '/?next=%2Frules' };
  expect(shown(await landing('staff list, Zernio', addresses, { auth }))).toBe('/settings?tab=x');
  expect(shown(await landing('staff list, Zernio', addresses, { auth, answer: { error: 'access_denied' } }))).toBe(
    '/?next=%2Frules&error=access_denied',
  );
});
