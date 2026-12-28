// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdsConnection, SetupAnswer } from '@madison/core/madison';
import type { AdAccountChoice } from '@madison/core/madison/setup/connect-contract';

import { AdAccountsView } from '../ad-accounts/AdAccountsView';

vi.mock('next/navigation', () => ({
  usePathname: () => '/ad-accounts',
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const SECOND = 1000;
const STATE = 'a'.repeat(32);
const NEW_LOGIN = 'c'.repeat(24);
const OLD_LOGIN = 'b'.repeat(24);
const LOADING = 'Loading your ad accounts…';
const ad = (platform: 'google' | 'meta', state: AdsConnection['state']): AdsConnection => ({
  platform,
  state,
  customerId: null,
  name: null,
  adAccountName: null,
  issues: [],
});
const setup: SetupAnswer = {
  claude: { state: 'ok', setup: 'computer', kind: 'login', setting: null, plan: 'max' },
  claudeCode: null,
  agentDown: false,
  agentHasKey: true,
  zernio: 'connected',
  ads: [ad('google', 'not_chosen'), ad('meta', 'not_chosen')],
  complete: false,
  attention: true,
  zernioKey: { source: 'stored', last4: 'wxyz', canStore: true },
  company: null,
  earlierData: null,
  story: null,
  nextRuns: null,
};
const account = (customerId: string, name: string, connectionId = NEW_LOGIN): AdAccountChoice => ({
  connectionId,
  customerId,
  name,
  businessName: null,
  currency: 'EUR',
  timeZone: 'Europe/Madrid',
});
const ACME = account('111', 'Acme');
const BETA = account('222', 'Beta');
const CASA = account('333', 'Casa');

/** What Zernio has at a time, in seconds since the way back from the login. */
let has: (seconds: number, only: string[]) => AdAccountChoice[] | Response | Promise<Response>;
/** The answer to a choice. */
let saves: () => Response;
let platform: 'google' | 'meta';
let connectionIds: string[] | undefined;
let cameBackAt: number;
/** When each read of the list started, in seconds. */
let reads: number[];
/** The connections that each read asked for. None: all. */
let asked: string[][];
let openReads: number;
let mostOpenReads: number;

const later = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * SECOND));
const page = () => (
  <QueryClientProvider client={new QueryClient()}>
    <AdAccountsView canChange />
  </QueryClientProvider>
);
/** Back from a login that ended well. */
const comeBack = async () => {
  window.history.replaceState(null, '', `/ad-accounts?connect=${STATE}`);
  cameBackAt = Date.now();
  const view = render(page());
  await later(0.1);
  return view;
};
/** The page goes away with all that it holds, and loads again: React says nothing to the page of before. */
const reload = async (view: { container: HTMLElement }) => {
  const kept = sessionStorage.getItem('madison-new-ads-login');
  cleanup();
  view.container.remove();
  if (kept) sessionStorage.setItem('madison-new-ads-login', kept);
  render(page());
  await later(0.1);
};
const dialog = (name = 'Google Ads') => screen.queryByRole('dialog', { name: `Choose a ${name} account` });
const names = () => screen.queryAllByRole('option').map((option) => option.querySelector('p')?.textContent);
const search = () => screen.getByRole<HTMLInputElement>('combobox');
const marked = () => screen.getAllByRole('option').find((option) => option.getAttribute('aria-selected') === 'true')?.textContent;
const none = () => screen.queryByText('Your Google Ads login has no ad account. A new one can take a few minutes to show.');

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  has = () => [];
  platform = 'google';
  connectionIds = [NEW_LOGIN];
  reads = [];
  asked = [];
  saves = () => Response.json({ ok: true, agentKnows: true });
  openReads = 0;
  mostOpenReads = 0;
  cameBackAt = Date.now();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.startsWith('/api/setup/connect') && init?.method === 'POST') return Response.json({ error: 'No login now' }, { status: 502 });
      if (url.startsWith('/api/setup/connect'))
        return Response.json({ platform, status: 'connected', message: null, ...(connectionIds ? { connectionIds } : {}) });
      if (url.startsWith('/api/setup/ad-accounts') && init?.method === 'PUT') return saves();
      if (url.startsWith('/api/setup/ad-accounts')) {
        const seconds = (Date.now() - cameBackAt) / SECOND;
        const only = new URL(url, 'https://madison.example').searchParams.getAll('connection');
        reads.push(seconds);
        asked.push(only);
        mostOpenReads = Math.max(mostOpenReads, ++openReads);
        try {
          const answer = await has(seconds, only);
          if (!Array.isArray(answer)) return answer;
          const adAccounts = only.length > 0 ? answer.filter((one) => only.includes(one.connectionId)) : answer;
          return Response.json({ adAccounts, missing: null });
        } finally {
          openReads--;
        }
      }
      if (url.startsWith('/api/setup')) return Response.json(setup);
      if (url === '/api/ad-accounts') return Response.json({ accounts: [] });
      return Response.json({ error: 'not in this test' }, { status: 500 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('the ad accounts of a login that just ended come later', () => {
  it.each([
    ['google', 'Google Ads', 3],
    ['google', 'Google Ads', 60],
    ['google', 'Google Ads', 260],
    ['meta', 'Meta Ads', 3],
    ['meta', 'Meta Ads', 60],
  ] as const)('%s (%s): the list waits, and shows them after %i seconds by itself', async (which, name, seconds) => {
    platform = which;
    has = (now) => (now >= seconds ? [ACME] : []);
    await comeBack();
    expect(dialog(name)).toBeTruthy();
    await later(seconds - 0.5);
    expect(screen.getByText(LOADING)).toBeTruthy();
    expect(screen.queryByText(/has no ad account/)).toBeNull();
    expect(names()).toEqual([]);
    await later(11);
    expect(names()).toEqual(['Acme']);
    expect(screen.queryByText(LOADING)).toBeNull();
    expect(document.activeElement).toBe(search());
  });

  it('none in five minutes: only then the list says so, with its buttons, and nothing is read any more', async () => {
    await comeBack();
    await later(290);
    expect(screen.getByText(LOADING)).toBeTruthy();
    expect(none()).toBeNull();
    await later(11);
    expect(none()).toBeTruthy();
    expect(screen.queryByText(LOADING)).toBeNull();
    expect(screen.getByRole('button', { name: 'Connect another account' })).toBeTruthy();
    const count = reads.length;
    await later(600);
    expect(reads).toHaveLength(count);
    // "Look again" is one read, as before.
    fireEvent.click(screen.getByRole('button', { name: 'Look again' }));
    await later(60);
    expect(reads).toHaveLength(count + 1);
    expect(none()).toBeTruthy();
  });

  it('asks one question at a time, not faster than every 3 seconds, and slower later', async () => {
    has = () => new Promise((resolve) => setTimeout(() => resolve(Response.json({ adAccounts: [] })), 400));
    await comeBack();
    await later(310);
    const pauses = reads.slice(1).map((at, index) => at - reads[index]!);
    expect(mostOpenReads).toBe(1);
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(3);
    // The last read is at the end of the five minutes, so the pause before it can be shorter.
    expect(Math.min(...pauses.slice(20, -1))).toBeGreaterThanOrEqual(10);
    // Two requests to Zernio each, beside 12 of the set-up page: under its smallest limit, 60 in a minute.
    expect(reads.filter((at) => at < 60).length).toBeLessThanOrEqual(9);
    expect(reads.length).toBeLessThanOrEqual(34);
  });

  it('reads a list that takes long less often', async () => {
    has = () => new Promise((resolve) => setTimeout(() => resolve(Response.json({ adAccounts: [] })), 8 * SECOND));
    await comeBack();
    await later(60);
    expect(reads.length).toBeLessThanOrEqual(3);
  });

  it('they come in parts: the list grows, and the marked row, the search text and the focus stay', async () => {
    // The first one of Zernio's list comes last.
    has = (now) => (now >= 20 ? [CASA, ACME, BETA] : now >= 10 ? [BETA, ACME] : now >= 3 ? [ACME] : []);
    await comeBack();
    await later(8);
    expect(names()).toEqual(['Acme']);
    await later(8);
    expect(names()).toEqual(['Acme', 'Beta']);
    fireEvent.keyDown(search(), { key: 'ArrowDown' });
    fireEvent.change(search(), { target: { value: 'a' } });
    fireEvent.keyDown(search(), { key: 'ArrowDown' });
    expect(marked()).toContain('Beta');
    await later(10);
    expect(names()).toEqual(['Acme', 'Beta', 'Casa']);
    expect(marked()).toContain('Beta');
    expect(search().value).toBe('a');
    expect(document.activeElement).toBe(search());
    // Nothing new for half a minute: the end.
    await later(40);
    const count = reads.length;
    await later(300);
    expect(reads).toHaveLength(count);
  });

  it('a person who has other ad accounts sees them at once, and the new ones when they come', async () => {
    const old = account('999', 'Old', OLD_LOGIN);
    has = (now) => (now >= 100 ? [old, ACME] : [old]);
    await comeBack();
    expect(names()).toEqual(['Old']);
    await later(112);
    expect(names()).toEqual(['Old', 'Acme']);
  });

  it('ends in time when an older connection reaches the same ad accounts, and the row keeps that connection', async () => {
    const chosen: unknown[] = [];
    // The list of all names an ad account once, with the older connection.
    has = (_now, only) => (only.length > 0 ? [ACME] : [account('111', 'Acme', OLD_LOGIN)]);
    await comeBack();
    await later(45);
    const count = reads.length;
    expect(count).toBeLessThanOrEqual(8);
    await later(300);
    expect(reads).toHaveLength(count);
    expect(names()).toEqual(['Acme']);
    vi.mocked(fetch).mockImplementationOnce(async (_input, init) => {
      chosen.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, agentKnows: true });
    });
    fireEvent.click(screen.getByRole('option', { name: /Acme/ }));
    await later(1);
    expect(chosen).toMatchObject([{ connectionId: OLD_LOGIN, customerId: '111' }]);
  });
  it('reads all connections once, and then only the ones of the login', async () => {
    has = () => [account('999', 'Old', OLD_LOGIN)];
    await comeBack();
    await later(100);
    expect(asked[0]).toEqual([]);
    expect(asked.length).toBeGreaterThan(5);
    expect(asked.slice(1).every((only) => only.length === 1 && only[0] === NEW_LOGIN)).toBe(true);
    expect(names()).toEqual(['Old']);
  });
  it('makes fewer reads when the login has many connections', async () => {
    connectionIds = ['1', '2', '3', '4', '5', '6', '7', '8'].map((letter) => letter.repeat(24));
    await comeBack();
    await later(59);
    // Nine requests to Zernio each.
    expect(reads.length).toBeLessThanOrEqual(3);
  });
  it('reads all connections again when a part of the list failed, three times at most', async () => {
    let bad = 1;
    const part = () => Response.json({ adAccounts: [ACME], missing: 'some' });
    has = (_now, only) => (only.length === 0 && bad-- > 0 ? part() : [ACME, account('999', 'Old', OLD_LOGIN)]);
    const view = await comeBack();
    await later(60);
    expect(names()).toEqual(['Acme', 'Old']);
    expect(screen.queryByText('Zernio did not give all your ad accounts.')).toBeNull();
    expect(asked.filter((only) => only.length === 0)).toHaveLength(2);
    cleanup();
    view.container.remove();
    reads = [];
    asked = [];
    bad = 100;
    await comeBack();
    await later(80);
    expect(asked.filter((only) => only.length === 0)).toHaveLength(3);
    expect(screen.getByText('Zernio did not give all your ad accounts.')).toBeTruthy();
  });
  it('looks on while the ad accounts that came cannot be chosen yet', async () => {
    has = (now) => (now >= 100 ? [ACME, BETA] : [{ ...ACME, currency: null }]);
    await comeBack();
    await later(90);
    expect(screen.getByRole('option').getAttribute('aria-disabled')).toBe('true');
    await later(25);
    expect(names()).toEqual(['Acme', 'Beta']);
    expect(screen.getAllByRole('option')[0]!.getAttribute('aria-disabled')).toBe('false');
  });
  it('a read that is refused for good says why at once', async () => {
    has = () => Response.json({ error: 'Zernio does not have this.' }, { status: 409 });
    await comeBack();
    expect(screen.getByRole('alert').textContent).toContain('Zernio does not have this.');
    await later(60);
    expect(reads).toHaveLength(1);
  });
  it('looks on after a choice that was not saved', async () => {
    saves = () => Response.json({ error: 'Choose it again.', details: { reason: 'zernio_changed' } }, { status: 409 });
    has = (now) => (now >= 60 ? [ACME, BETA] : [ACME]);
    await comeBack();
    fireEvent.click(screen.getByRole('option', { name: /Acme/ }));
    await later(1);
    fireEvent.click(screen.getByRole('button', { name: 'Load again' }));
    await later(20);
    expect(names()).toEqual(['Acme']);
    expect(reads.length).toBeGreaterThan(3);
    saves = () => Response.json({ ok: true, agentKnows: true });
    fireEvent.click(screen.getByRole('option', { name: /Acme/ }));
    await later(1);
    expect(sessionStorage.getItem('madison-new-ads-login')).toBeNull();
  });

  it('says the change once to a screen reader, and not again when the list grows', async () => {
    has = (now) => (now >= 12 ? [ACME, BETA] : now >= 6 ? [ACME] : []);
    await comeBack();
    const said: string[] = [];
    const region = screen.getAllByRole('status').find((status) => status.textContent === '')!;
    const watch = new MutationObserver(() => said.push(region.textContent ?? ''));
    watch.observe(region, { childList: true, characterData: true, subtree: true });
    const waits = screen.getByText(LOADING);
    await later(4);
    // The same words in the same place: nothing new to say.
    expect(screen.getByText(LOADING)).toBe(waits);
    await later(60);
    expect(names()).toEqual(['Acme', 'Beta']);
    watch.disconnect();
    expect(said).toEqual(['Choose a Google Ads account']);
  });

  it('a read that fails in between is not the end', async () => {
    const failed = () => Response.json({ error: 'Zernio did not answer' }, { status: 502 });
    has = (now) => (now >= 40 ? [ACME] : now >= 2 && now < 20 ? failed() : []);
    await comeBack();
    await later(18);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(LOADING)).toBeTruthy();
    await later(40);
    expect(names()).toEqual(['Acme']);
  });

  it('reads that go on failing end with the error, and Try again looks on', async () => {
    let down = true;
    has = () => (down ? Response.json({ error: 'Zernio did not answer' }, { status: 502 }) : []);
    await comeBack();
    await later(40);
    const problem = within(screen.getByRole('alert'));
    expect(reads).toHaveLength(3);
    down = false;
    fireEvent.click(problem.getByRole('button', { name: 'Try again' }));
    await later(20);
    expect(screen.getByText(LOADING)).toBeTruthy();
    expect(reads.length).toBeGreaterThan(5);
  });

  it('reads that go on failing leave the ad accounts that are there, and say that some can be missing', async () => {
    has = (now) => (now < 2 ? [ACME] : Response.json({ error: 'Zernio did not answer' }, { status: 502 }));
    await comeBack();
    await later(12);
    expect(screen.queryByText('Zernio did not give all your ad accounts.')).toBeNull();
    await later(40);
    expect(names()).toEqual(['Acme']);
    expect(screen.getByText('Zernio did not give all your ad accounts.')).toBeTruthy();
    expect(reads).toHaveLength(4);
  });

  const busy = (waitSeconds: number) =>
    Response.json({ error: 'Zernio is busy. Try again in a minute.', details: { reason: 'zernio_is_busy', waitSeconds } }, { status: 503 });
  it('waits as long as a busy Zernio says, and does not count it as a failed read', async () => {
    has = (now) => (now < 100 ? busy(20) : [ACME]);
    await comeBack();
    await later(95);
    expect(reads.map(Math.round)).toEqual([0, 20, 40, 60, 80]);
    expect(screen.getByText(LOADING)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    await later(10);
    expect(names()).toEqual(['Acme']);
  });
  it('waits also when only a part of the list met the limit, with the ad accounts that came', async () => {
    has = (now) => (now < 5 ? Response.json({ adAccounts: [ACME], missing: 'some', waitSeconds: 25 }) : [ACME, BETA]);
    await comeBack();
    await later(20);
    expect(names()).toEqual(['Acme']);
    expect(screen.queryByText('Zernio did not give all your ad accounts.')).toBeNull();
    expect(reads).toHaveLength(1);
    await later(10);
    expect(names()).toEqual(['Acme', 'Beta']);
  });
  it('a wait that is longer than the time that is left is the end, with the words of the limit', async () => {
    has = () => busy(3600);
    await comeBack();
    expect(screen.getByRole('alert').textContent).toContain('Zernio is busy.');
    await later(400);
    expect(reads).toHaveLength(1);
  });
  it('does not say that ad accounts are missing when it only looked and none failed', async () => {
    has = (now) => (now >= 3 ? [ACME] : []);
    await comeBack();
    await later(310);
    expect(names()).toEqual(['Acme']);
    expect(screen.queryByText('Zernio did not give all your ad accounts.')).toBeNull();
  });

  it.each([
    ['closes the panel', () => fireEvent.keyDown(dialog()!, { key: 'Escape' })],
    ['connects another login', () => fireEvent.click(within(dialog()!).getByRole('button', { name: 'Connect another account' }))],
    ['leaves the page', () => cleanup()],
  ])('stops when the person %s', async (_what, does) => {
    await comeBack();
    await later(10);
    does();
    const count = reads.length;
    await later(120);
    expect(dialog()).toBeNull();
    expect(reads).toHaveLength(count);
  });

  it('stops when an ad account is chosen', async () => {
    has = () => [ACME];
    await comeBack();
    fireEvent.click(screen.getByRole('option', { name: /Acme/ }));
    const count = reads.length;
    await later(120);
    expect(dialog()).toBeNull();
    expect(reads).toHaveLength(count);
  });

  it('stays on the button that the person went to when the list comes', async () => {
    has = (now) => (now >= 5 ? [ACME] : []);
    await comeBack();
    const other = within(dialog()!).getByRole('button', { name: 'Connect another account' });
    other.focus();
    await later(12);
    expect(names()).toEqual(['Acme']);
    expect(document.activeElement).toBe(other);
  });

  it('a reload opens the panel again, for the rest of the five minutes', async () => {
    const view = await comeBack();
    await later(200);
    await reload(view);
    expect(dialog()).toBeTruthy();
    expect(screen.getByText(LOADING)).toBeTruthy();
    await later(85);
    expect(none()).toBeNull();
    await later(16);
    expect(none()).toBeTruthy();
    await reload(view);
    expect(dialog()).toBeNull();
  });

  it('a panel that the person closed stays closed after a reload, and "Choose ad account" looks on', async () => {
    has = (now) => (now >= 60 ? [ACME] : []);
    const view = await comeBack();
    fireEvent.keyDown(dialog()!, { key: 'Escape' });
    await later(5);
    await reload(view);
    expect(dialog()).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Choose ad account' })[0]!);
    await later(20);
    expect(screen.getByText(LOADING)).toBeTruthy();
    await later(50);
    expect(names()).toEqual(['Acme']);
  });

  it('looks for the first ones also when Zernio does not name the connection of the login', async () => {
    connectionIds = undefined;
    has = (now) => (now >= 30 ? [ACME] : []);
    await comeBack();
    await later(45);
    expect(names()).toEqual(['Acme']);
    await later(40);
    const count = reads.length;
    await later(300);
    expect(reads).toHaveLength(count);
  });
});

describe('opened with no new login', () => {
  const openByHand = async () => {
    window.history.replaceState(null, '', '/ad-accounts');
    render(page());
    await later(0.1);
    fireEvent.click(screen.getAllByRole('button', { name: 'Choose ad account' })[0]!);
    await later(0.1);
  };
  it('an empty list says so at once, and is read once', async () => {
    await openByHand();
    expect(none()).toBeTruthy();
    await later(400);
    expect(reads).toHaveLength(1);
  });
  it('a failed read says so at once', async () => {
    has = () => Response.json({ error: 'Zernio did not answer' }, { status: 502 });
    await openByHand();
    expect(screen.getByRole('alert').textContent).toContain('Zernio did not answer');
    expect(reads).toHaveLength(1);
  });
});
