// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CloudZernioLogin } from '@madison/core/madison/setup/cloud-keys-contract';

// The one bar over every page of a hosted workspace: which one, for whom, and where its button leads.

const nav = vi.hoisted(() => ({ path: '/', search: '', replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: nav.replace, refresh: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.search),
}));

import type { AdsConnection } from '@madison/core/madison';

import { ConnectAds } from '../setup/ConnectAds';
import { NO_LOGIN } from '../setup/use-connect-return';
import { ReadsOnly } from '../unwatched';
import { AccessBar } from './AccessBar';
import { accessNeedOf } from './access-need';

const LOGIN_API = '/api/settings/zernio-login';
const WORKS: CloudZernioLogin = {
  state: 'connected',
  workspaceName: 'Acme',
  mayWrite: true,
  readOnlyChosen: false,
  barClosed: false,
  connectedBy: 'u-olga',
};
const READS = { ...WORKS, mayWrite: false };
const ENDED = { ...WORKS, state: 'reconnect' as const };
const NO_ALERTS = 'Madison can see your ads, but can’t create alerts or change anything.';
const NEEDED = 'Complete the check on facebook.com, then connect again.';
const MAYBE = 'If Facebook asks for a check, complete it on facebook.com first. Then connect again.';
const google = (over: object = {}) => ({ platform: 'google', state: 'connected', customerId: '123', name: 'Shop', ...over });

let login: CloudZernioLogin | undefined;
let setup: { zernio: string; attention?: boolean; ads: object[] };
let canChange: boolean;
let sent: { method: string; url: string; body?: unknown }[];
let start: () => Response;
const assign = vi.fn();

const show = (page: React.ReactNode = <p>The page</p>, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) =>
  render(
    <QueryClientProvider client={client}>
      <AccessBar>{page}</AccessBar>
    </QueryClientProvider>,
  );
/** Once the page has both answers. */
async function settled() {
  await waitFor(() => expect(['/api/settings/keys', '/api/setup'].every((path) => sent.some(({ url }) => url === path))).toBe(true));
  await new Promise((done) => setTimeout(done, 20));
}
const buttons = () => screen.queryAllByRole('button').map(({ textContent }) => textContent);
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const changes = () => sent.filter(({ method }) => method !== 'GET');

beforeEach(() => {
  nav.path = '/';
  nav.search = '';
  nav.replace.mockReset();
  assign.mockReset();
  login = WORKS;
  setup = { zernio: 'connected', attention: false, ads: [google()] };
  canChange = true;
  sent = [];
  start = () => Response.json({ url: 'https://zernio.test/oauth/authorize?state=s' });
  vi.stubGlobal('location', { ...window.location, assign });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      sent.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (url === '/api/setup') return Response.json(setup);
      if (url === '/api/workspace/members')
        return Response.json({ members: [{ userId: 'u-olga', role: 'owner', name: 'Olga', email: 'olga@a.example' }] });
      if (url === LOGIN_API) return start();
      if (url === `${LOGIN_API}/bar`) login = { ...login!, barClosed: true };
      return Response.json({ keys: {}, model: { provider: 'claude', model: null }, canStore: true, canChange, zernioLogin: login });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('which bar', () => {
  const none = { rightIsSaid: false };
  const ended = google({ state: 'reconnect' });
  it.each([
    ['nothing is wrong', WORKS, [google()], none, null],
    ['an ended Zernio login goes first', { ...ENDED, mayWrite: false }, [ended], none, { kind: 'zernio' }],
    ['then the login of a watched ad account', READS, [ended], none, { kind: 'ads', platform: 'google' }],
    [
      'that login, which Meta wants a check for first',
      READS,
      [google({ platform: 'meta', state: 'reconnect', facebookCheck: 'needed' })],
      none,
      { kind: 'ads', platform: 'meta', facebookCheck: 'needed' },
    ],
    ['then the right', READS, [google()], none, { kind: 'right' }],
    ['no ad account is chosen on the ended login', READS, [google({ state: 'reconnect', customerId: null })], none, { kind: 'right' }],
    ['the right is said already', READS, [google()], { rightIsSaid: true }, null],
    ['a closed bar hides no ended login', { ...ENDED, barClosed: true }, [google()], { rightIsSaid: true }, { kind: 'zernio' }],
    ['a login that Madison cannot read now', { ...READS, state: 'unavailable' }, [google()], none, null],
    ['no login, as with an API key', { ...READS, state: 'none' }, [google()], none, null],
    ['no answer yet', undefined, [google()], none, null],
  ])('%s', (_name, zernioLogin, ads, options, need) => {
    const keys = zernioLogin === undefined ? undefined : { zernioLogin };
    expect(accessNeedOf(keys as never, { ads, zernio: 'connected' } as never, options)).toEqual(need);
  });

  it('does not say that a login may only read when Zernio refuses it', () => {
    expect(accessNeedOf({ zernioLogin: READS }, { ads: [], zernio: 'wrong_key' } as never, none)).toBeNull();
  });
});

describe('the bar over the page', () => {
  it('is not there while all works', async () => {
    show();
    await settled();
    expect(document.body.textContent).toBe('The page');
  });

  it.each([
    ['/', 'monitoring'],
    ['/chat/123', 'chat'],
    ['/rules', 'rules'],
    ['/brain', 'brain'],
    ['/ad-accounts', 'accounts'],
    ['/any-other-page', 'monitoring'],
  ])('of a login that may only read, on %s: one press goes to Zernio, and back to that page', async (path, from) => {
    nav.path = path;
    login = READS;
    show();
    expect(await screen.findByText(NO_ALERTS)).toBeTruthy();
    expect(buttons()).toEqual(['Allow changes', 'Close']);
    await press('Allow changes');
    await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('https://zernio.test/oauth/authorize?state=s'));
    expect(changes()).toEqual([{ method: 'POST', url: LOGIN_API, body: { from, wish: 'allow' } }]);
  });

  it('says so when Zernio’s page cannot be opened, and the button is ready again', async () => {
    login = READS;
    start = () => new Response('{}', { status: 500 });
    show();
    await screen.findByText(NO_ALERTS);
    await press('Allow changes');
    expect((await screen.findByRole('alert')).textContent!.length).toBeGreaterThan(10);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Allow changes' }).disabled).toBe(false);
  });

  it('closes for good, and asks Zernio for nothing', async () => {
    login = READS;
    show();
    await screen.findByText(NO_ALERTS);
    await press('Close');
    await waitFor(() => expect(screen.queryByText(NO_ALERTS)).toBeNull());
    expect(changes()).toEqual([{ method: 'DELETE', url: `${LOGIN_API}/bar` }]);
    cleanup();
    show();
    await settled();
    expect(screen.queryByText(NO_ALERTS)).toBeNull();
  });

  it('comes back for a person who was at Zernio for the right and did not give it', async () => {
    login = { ...READS, barClosed: true };
    nav.search = 'zernio=still-read-only';
    show();
    expect(await screen.findByText('Nothing changed. Madison can still only view your ads.')).toBeTruthy();
    expect(screen.getByText(/^To allow changes, choose “Read and write” for “Ads” and “Accounts and profiles” in Zernio\.$/)).toBeTruthy();
    expect(screen.queryByText(NO_ALERTS)).toBeNull();
    expect(buttons()).toEqual(['Allow changes', 'Close']);
    await press('Close');
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/', { scroll: false }));
  });

  it('has the button in Settings too, for an owner who came back there without the right', async () => {
    for (const readOnlyChosen of [false, true]) {
      login = { ...READS, readOnlyChosen, barClosed: true };
      nav.path = '/settings';
      nav.search = 'zernio=still-read-only';
      show();
      expect(await screen.findByText('Nothing changed. Madison can still only view your ads.')).toBeTruthy();
      expect(buttons()).toEqual(['Allow changes', 'Close']);
      await press('Allow changes');
      await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
      expect(changes()).toEqual([{ method: 'POST', url: LOGIN_API, body: { from: 'settings', wish: 'allow' } }]);
      cleanup();
      assign.mockClear();
      sent = [];
    }
    canChange = false;
    show();
    expect(await screen.findByText('Nothing changed. Madison can still only view your ads.')).toBeTruthy();
    expect(buttons()).toEqual([]);
  });

  it('is not of the right in Settings, which has the row, nor in the set-up', async () => {
    login = READS;
    for (const path of ['/settings', '/setup']) {
      nav.path = path;
      show();
      await settled();
      expect(document.body.textContent).toBe('The page');
      cleanup();
      sent = [];
    }
    nav.path = '/settings';
    login = ENDED;
    show();
    expect(await screen.findByText('Your Zernio connection has ended. Madison can’t see your ads.')).toBeTruthy();
  });

  it('of an ended Zernio login has one way on, and does not close', async () => {
    nav.path = '/rules';
    login = { ...ENDED, mayWrite: false };
    show();
    expect(await screen.findByText('Your Zernio connection has ended. Madison can’t see your ads.')).toBeTruthy();
    expect(screen.queryByText(NO_ALERTS)).toBeNull();
    expect(buttons()).toEqual(['Connect again']);
    await press('Connect again');
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(changes()).toEqual([{ method: 'POST', url: LOGIN_API, body: { from: 'rules', wish: 'connect' } }]);
  });

  it('of an ended ad platform login names the platform', async () => {
    setup.ads = [google({ state: 'reconnect' })];
    login = READS;
    show();
    expect(await screen.findByText('Your Google Ads connection has ended. Madison can’t check these ads.')).toBeTruthy();
    expect(screen.queryByText(NO_ALERTS)).toBeNull();
    expect(buttons()).toEqual(['Connect again']);
  });

  it.each([
    ['needed', NEEDED],
    ['maybe', MAYBE],
  ])(
    'of a login that Meta refused says the step first, under the same title and beside the same button: %s',
    async (facebookCheck, step) => {
      setup.ads = [google(), google({ platform: 'meta', state: 'reconnect', facebookCheck })];
      show();
      expect(await screen.findByText('Your Meta Ads connection has ended. Madison can’t check these ads.')).toBeTruthy();
      expect(screen.getByText(step)).toBeTruthy();
      expect(buttons()).toEqual(['Connect again']);
      cleanup();
      setup.ads = [google({ platform: 'meta', state: 'reconnect' })];
      show();
      expect(await screen.findByText('Your Meta Ads connection has ended. Madison can’t check these ads.')).toBeTruthy();
      expect(screen.queryByText(/facebook\.com/)).toBeNull();
    },
  );

  it('keeps the step of Meta when the login does not open, with the reason after it in the same text', async () => {
    const refuse = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) =>
      String(url).endsWith('/connect')
        ? Response.json({ error: 'The login did not open. Try again.' }, { status: 500 })
        : refuse(url, init),
    );
    for (const [facebookCheck, step] of [
      ['needed', NEEDED],
      ['maybe', MAYBE],
      [undefined, null],
    ]) {
      setup.ads = [google({ platform: 'meta', state: 'reconnect', facebookCheck })];
      show();
      await screen.findByText('Your Meta Ads connection has ended. Madison can’t check these ads.');
      await press('Connect again');
      const said = await screen.findByRole('alert');
      expect(said.textContent).toBe('The login did not open. Try again.');
      const title = 'Your Meta Ads connection has ended. Madison can’t check these ads.';
      expect(said.closest('p')!.textContent).toBe([title, step, said.textContent].filter(Boolean).join(' '));
      expect(buttons()).toEqual(['Connect again']);
      cleanup();
    }
  });

  it('says in the browser inside another app where to open Madison, and starts the login only with "Try here anyway"', async () => {
    const userAgent = vi
      .spyOn(window.navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (iPhone) Mobile/22B83 [FBAN/FBIOS;FBAV/493.0]');
    setup.ads = [google({ state: 'reconnect' })];
    // The page under the bar can be one that no login comes back to: the address is the one of the row.
    nav.path = '/chat/123';
    show();
    await screen.findByText('Your Google Ads connection has ended. Madison can’t check these ads.');
    expect(buttons()).toEqual(['Connect again']);
    await press('Connect again');
    expect((await screen.findByRole('alert')).textContent).toBe('Open Madison in Safari to connect Google Ads.');
    // The ways on take the place of the button, and the focus that was on it.
    expect(buttons()).toEqual(['Copy link', 'Try here anyway']);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Copy link' }));
    expect(changes()).toEqual([]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } });
    await press('Copy link');
    expect(await screen.findByRole('button', { name: 'Link copied' })).toBeTruthy();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(`${window.location.origin}/ad-accounts`);
    await press('Try here anyway');
    await waitFor(() => expect(changes().map(({ body }) => body)).toEqual([{ platform: 'google', from: 'accounts' }]));
    userAgent.mockRestore();
  });

  describe('in the browser inside another app, after a press on "Connect again"', () => {
    const SAYS = 'Open Madison in Safari to connect Google Ads.';
    beforeEach(() => {
      vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone) Mobile/22B83 [FBAN/FBIOS;FBAV/493.0]');
      nav.path = '/chat';
    });
    afterEach(() => void vi.restoreAllMocks());

    it('has "Connect again" back when the login that was tried here does not start, and that button tries it here again', async () => {
      setup.ads = [google({ state: 'reconnect' })];
      const others = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (url, init) => {
        const answer = await others(url, init);
        return String(url).endsWith('/connect') ? Response.json({ error: 'The login did not open. Try again.' }, { status: 500 }) : answer;
      });
      show();
      await screen.findByText('Your Google Ads connection has ended. Madison can’t check these ads.');
      await press('Connect again');
      expect((await screen.findByRole('alert')).textContent).toBe(SAYS);
      await press('Try here anyway');
      await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('The login did not open. Try again.'));
      expect(buttons()).toEqual(['Connect again']);
      expect(changes()).toHaveLength(1);
      await press('Connect again');
      await waitFor(() => expect(changes()).toHaveLength(2));
      expect(screen.queryByText(SAYS)).toBeNull();
    });

    it('says it of its own platform only: the bar of the next one has its button', async () => {
      setup.ads = [google({ state: 'reconnect' }), google({ platform: 'meta', state: 'reconnect' })];
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      show(undefined, client);
      await screen.findByText('Your Google Ads connection has ended. Madison can’t check these ads.');
      await press('Connect again');
      expect((await screen.findByRole('alert')).textContent).toBe(SAYS);
      // Google Ads is connected in the other browser.
      setup.ads = [google(), google({ platform: 'meta', state: 'reconnect' })];
      await act(() => client.invalidateQueries());
      await screen.findByText('Your Meta Ads connection has ended. Madison can’t check these ads.');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(buttons()).toEqual(['Connect again']);
    });
  });

  it('an ended login of an ad platform that Zernio does not open, because its own login may only read, has "Allow changes" too', async () => {
    login = READS;
    setup.ads = [google({ state: 'reconnect' })];
    nav.path = '/chat';
    const others = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) =>
      String(url).endsWith('/connect')
        ? Response.json({ error: 'What to choose.', details: { zernioPage: 'allow', reason: 'by_rights' } }, { status: 409 })
        : others(url, init),
    );
    show();
    await screen.findByText('Your Google Ads connection has ended. Madison can’t check these ads.');
    await press('Connect again');
    expect((await screen.findByRole('alert')).textContent).toBe('The new Google Ads login is not connected. What to choose.');
    expect(buttons()).toEqual(['Allow changes', 'Connect again']);
    await press('Allow changes');
    expect(changes().at(-1)).toEqual({ method: 'POST', url: LOGIN_API, body: { from: 'chat', wish: 'allow' } });
    await waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('https://zernio.test/oauth/authorize?state=s'));
  });

  it('tells a member who does it, with no button', async () => {
    canChange = false;
    for (const [is, ads, text] of [
      [READS, google(), 'Ask Olga (olga@a.example), the owner of the workspace, to allow it.'],
      [ENDED, google(), 'Ask Olga (olga@a.example), the owner of the workspace, to connect it again.'],
      [WORKS, google({ state: 'reconnect' }), 'Ask Olga (olga@a.example), the owner of the workspace, to connect it again.'],
      [
        WORKS,
        google({ platform: 'meta', state: 'reconnect', facebookCheck: 'needed' }),
        'Ask Olga (olga@a.example), the owner of the workspace, to complete the check on facebook.com, then connect it again.',
      ],
      [
        WORKS,
        google({ platform: 'meta', state: 'reconnect', facebookCheck: 'maybe' }),
        'Ask Olga (olga@a.example), the owner of the workspace, to complete any check on facebook.com, then connect it again.',
      ],
    ] as const) {
      login = is;
      setup.ads = [ads];
      show();
      expect(await screen.findByText(text)).toBeTruthy();
      expect(buttons()).toEqual([]);
      cleanup();
    }
  });

  it('says what came of the way to Zernio in its place, and once', async () => {
    login = READS;
    nav.search = 'zernio=denied';
    show();
    await settled();
    expect(screen.getByText('You did not finish at Zernio.', { exact: false })).toBeTruthy();
    expect(screen.queryByText(NO_ALERTS)).toBeNull();
    expect(buttons()).toEqual(['Close']);
  });

  describe('and the row of the ad account on the Ad accounts page', () => {
    const TITLE = 'Your Meta Ads connection has ended. Madison can’t check these ads.';
    const meta = (facebookCheck: unknown = 'maybe') => google({ platform: 'meta', state: 'reconnect', facebookCheck });
    const REFUSED = 'The new Meta Ads login is not connected.';
    const row = (connection: object = meta(), returned: object | null = null) => (
      <div data-testid="row">
        <ConnectAds
          connection={{ adAccountName: null, issues: [], ...connection } as unknown as AdsConnection}
          canRemove={false}
          canChoose
          from="accounts"
          login={{ ...NO_LOGIN, returned: returned as never }}
        />
      </div>
    );
    const inRow = (text: string) => screen.getByTestId('row').textContent!.includes(text);
    beforeEach(() => {
      nav.path = '/ad-accounts';
      setup.ads = [google(), meta()];
    });

    it.each([
      ['needed', NEEDED],
      ['maybe', MAYBE],
    ])('say the step of Meta one time, in the bar: %s', async (facebookCheck, step) => {
      setup.ads = [google(), meta(facebookCheck)];
      show(row(meta(facebookCheck)));
      expect(await screen.findByText(TITLE)).toBeTruthy();
      expect(screen.getAllByText(step, { exact: false })).toHaveLength(1);
      expect([inRow(step), inRow('Connection ended'), inRow('Reconnect')]).toEqual([false, true, true]);
    });

    it('say it one time after a refused login too, and the row keeps the words about that login', async () => {
      show(row(meta(), { platform: 'meta', kind: 'problem', tone: 'danger', retry: 'connect', again: true, text: REFUSED }));
      expect(await screen.findByText(TITLE)).toBeTruthy();
      expect(screen.getAllByText(MAYBE, { exact: false })).toHaveLength(1);
      expect([inRow(MAYBE), inRow('Connection ended'), inRow('Try again'), inRow(REFUSED)]).toEqual([false, true, true, true]);
    });

    it('leave it to the row where the bar is about the other platform', async () => {
      setup.ads = [google({ state: 'reconnect' }), meta()];
      show(row());
      expect(await screen.findByText('Your Google Ads connection has ended. Madison can’t check these ads.')).toBeTruthy();
      expect([screen.getAllByText(MAYBE, { exact: false }).length, inRow(MAYBE)]).toEqual([1, true]);
      cleanup();
      // Also when both had the same step: each platform has a login of its own.
      setup.ads = [google({ state: 'reconnect', facebookCheck: 'maybe' }), meta()];
      show(row());
      expect(await screen.findByText('Your Google Ads connection has ended. Madison can’t check these ads.')).toBeTruthy();
      expect(inRow(MAYBE)).toBe(true);
    });

    it('leave it to the row while the bar says what came of the way to Zernio', async () => {
      nav.search = 'zernio=denied';
      show(row());
      await settled();
      expect(screen.getByText('You did not finish at Zernio.', { exact: false })).toBeTruthy();
      expect([screen.queryByText(TITLE), inRow(MAYBE)]).toEqual([null, true]);
    });

    it('leave it to the row where the bar says another step', async () => {
      show(row(meta('needed')));
      expect(await screen.findByText(TITLE)).toBeTruthy();
      expect(inRow(NEEDED)).toBe(true);
    });

    it('leave it to the row where the bar says whom to ask', async () => {
      canChange = false;
      show(row());
      expect(await screen.findByText(/^Ask Olga/)).toBeTruthy();
      expect(inRow(MAYBE)).toBe(true);
    });

    it.each([
      ['with an API key, where people log in with Google only', undefined],
      ['of an ended Zernio login', ENDED],
    ])('leave it to the row where the bar has no word of Meta: %s', async (_, is) => {
      login = is;
      show(row());
      await settled();
      expect([screen.queryByText(TITLE), inRow(MAYBE)]).toEqual([null, true]);
    });

    it('say it one time, in the bar, with an API key where people log in with Zernio', async () => {
      login = { ...WORKS, state: 'none' };
      show(row());
      expect(await screen.findByText(TITLE)).toBeTruthy();
      expect([screen.getAllByText(MAYBE, { exact: false }).length, inRow(MAYBE)]).toEqual([1, false]);
    });

    it('leave it to the row on a server of its own and in the set-up, which have no such bar', async () => {
      render(<QueryClientProvider client={new QueryClient()}>{row()}</QueryClientProvider>);
      expect(inRow(MAYBE)).toBe(true);
      cleanup();
      nav.path = '/setup';
      show(row());
      await settled();
      expect([screen.queryByText(TITLE), inRow(MAYBE)]).toEqual([null, true]);
    });
  });

  it('leaves the button to the bar where a page under it says the same', async () => {
    login = READS;
    show(<ReadsOnly by="owner" from="rules" />);
    expect(await screen.findByText('Madison can only view your ads.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Allow changes' })).toHaveLength(1);
    cleanup();
    // The bar is closed: the page has the way on.
    login = { ...READS, barClosed: true };
    show(<ReadsOnly by="owner" from="rules" />);
    await settled();
    expect(screen.getAllByRole('button', { name: 'Allow changes' })).toHaveLength(1);
    expect(screen.queryByText(NO_ALERTS)).toBeNull();
  });
});
