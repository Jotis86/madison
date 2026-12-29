// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CheckStatus, FeedResponse, SweepKind, SweepReviewJob } from '@madison/core/madison';
import type { AccountMessage } from '@madison/core/madison/feed/account-message';
import { HealthCard } from './HealthCard';

const NEXT = '2026-10-13T19:00:00.000Z';
const STOPPED: AccountMessage = { kind: 'stopped', nextAt: NEXT };
const check = (overrides: Partial<CheckStatus>): CheckStatus => ({
  key: 'spend-pace',
  label: 'Spend pace',
  kind: 'hourly',
  state: 'ok',
  reason: null,
  lastRunAt: '2026-10-13T18:00:00.000Z',
  ...overrides,
});

function show(
  checks: CheckStatus[],
  {
    forcing = null,
    dailyRunning = false,
    firstCheck = 'done',
    dailyJob = null,
    hourlyJob = null,
    failedSources = [],
    nextAt = NEXT,
    platform,
    message,
    stopped = false,
    ended = false,
    onForce = () => {},
  }: {
    stopped?: boolean;
    ended?: boolean;
    onForce?: (kind: SweepKind) => void;
    message?: { message: AccountMessage; title: string; text: string | null; isBack?: boolean };
    platform?: 'google' | 'meta';
    forcing?: SweepKind | null;
    dailyRunning?: boolean;
    firstCheck?: FeedResponse['status']['firstCheck'];
    dailyJob?: SweepReviewJob | null;
    hourlyJob?: SweepReviewJob | null;
    failedSources?: FeedResponse['status']['failedSources'];
    nextAt?: string | null;
  } = {},
) {
  const kind = { last: null, nextAt, running: false, lastJob: null };
  const jobs = { last24h: { count: 0, costUsd: 0 }, last30d: { count: 0, costUsd: 0 }, lastFailed: null };
  const status: FeedResponse['status'] = {
    campaignsWatched: 10,
    checks,
    failedSources,
    firstCheck,
    hadResults: firstCheck === 'done',
    unwatched: null,
    kinds: { hourly: { ...kind, lastJob: hourlyJob }, daily: { ...kind, running: dailyRunning, lastJob: dailyJob }, weekly: kind },
    jobs,
  };
  render(
    <HealthCard
      platform={platform}
      message={message}
      status={status}
      generatedAt="2026-10-13T18:20:00.000Z"
      forcing={forcing}
      stopped={stopped}
      ended={ended}
      onForce={onForce}
    />,
  );
}

beforeEach(() => vi.stubEnv('TZ', 'Europe/Madrid'));
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('HealthCard', () => {
  it('opens on the schedule, ahead of the status', () => {
    show([check({})]);

    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Schedule', 'Status']);
    expect(screen.getByRole('tab', { name: 'Schedule' }).getAttribute('aria-selected')).toBe('true');
  });

  it('says whose checks these are where there is more than one ad account', () => {
    show([check({})]);
    expect(screen.getByRole('heading', { name: 'Checks' }).textContent).toBe('Checks');
    cleanup();
    show([check({})], { platform: 'meta' });
    // The header has room for the name of the platform only.
    expect(screen.getByRole('heading', { name: 'Checks of Meta Ads' }).textContent).toBe('Meta Ads');
  });

  it('leaves what the ad platform refused to the bar of a login that ended, and keeps every other line', async () => {
    const failed = (source: string) => ({ kind: 'hourly', source, reason: `${source} not read` }) as never;
    const failedSources = ['campaigns', 'change-events', 'status-events'].map(failed);
    for (const ended of [false, true]) {
      show([check({ state: 'skipped' })], { failedSources, ended });
      await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
      expect(screen.getByText(/status-events not read/)).toBeTruthy();
      expect(screen.queryAllByText(/(campaigns|change-events) not read/)).toHaveLength(ended ? 0 : 2);
      cleanup();
    }
  });

  it('says a schedule that is off has no next run', () => {
    show([check({})], { nextAt: null });

    expect(screen.getAllByText('off')).toHaveLength(3);
    expect(screen.queryByText(/^next /)).toBeNull();
  });

  it('says that a check comes soon while it waits for its turn after its hour', () => {
    show([check({})], { nextAt: '2026-10-13T18:00:00.000Z' });

    expect(screen.getAllByText('next soon')).toHaveLength(3);
  });

  it("says every time in the clock of the person who looks, not in the ad account's", () => {
    vi.stubEnv('TZ', 'America/New_York');
    show([check({})]);

    // 19:00 UTC is 21:00 in Madrid.
    expect(screen.getAllByText('next 15:00')).toHaveLength(3);
    expect(screen.getByRole('img', { name: 'Spend pace: 14:00' })).toBeTruthy();
  });

  it('says only the hour for a check that ran today and only the date for an older run', () => {
    show([
      check({}),
      check({ key: 'search-term-waste', label: 'Wasted search terms', kind: 'weekly', lastRunAt: '2026-10-12T06:00:00.000Z' }),
    ]);

    expect(screen.getByRole('img', { name: 'Spend pace: 20:00' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Wasted search terms: Mon 12 Oct' })).toBeTruthy();
  });

  it('adds why a check did not run', () => {
    show([
      check({ state: 'skipped', reason: 'Google Ads returned no rows.' }),
      check({ key: 'zero-delivery', label: 'Delivery', state: 'not-run', lastRunAt: null }),
    ]);

    expect(screen.getByRole('img', { name: 'Spend pace: 20:00: Google Ads returned no rows.' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Delivery: Not run yet' })).toBeTruthy();
  });

  it('shows a check that the account does not use in grey, and does not count it or call it a problem', async () => {
    show([
      check({}),
      check({
        key: 'budget-limited',
        label: 'Budget limits',
        kind: 'daily',
        state: 'not-used',
        reason: 'Not used on this ad account.',
        lastRunAt: null,
      }),
    ]);

    expect(screen.getByRole('img', { name: 'Budget limits: Not used on this ad account.' }).className).toContain('bg-muted-foreground/30');
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
    expect(screen.getByText('1 of 1')).toBeTruthy();
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('asks for nothing and counts no failure while a new alert waits for its first check', async () => {
    const reason = 'This alert is new. The next check reads it.';
    show([check({ state: 'not-run', reason, lastRunAt: null })]);
    expect(screen.getByRole('img', { name: `Spend pace: ${reason}` })).toBeTruthy();
    expect(screen.queryByText(/not set up|did not run/i)).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
    expect(screen.queryByText(/not set up|did not run/i)).toBeNull();
  });

  it('names the checks that are not set up, in both views, and none when every check is', async () => {
    const missing = check({ state: 'not-set-up', reason: 'Not set up: what it needs in Zernio is missing or turned off.' });
    show([missing, check({ key: 'zero-delivery', label: 'Ads showing' })]);

    const notice =
      'Checks not set up at their last run: Spend pace. Madison does not watch these. After you set them up, their next run updates this.';
    expect(screen.getByText(notice)).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
    expect(screen.getByText(notice)).toBeTruthy();
    expect(screen.getByText('1 of 2')).toBeTruthy();
    cleanup();
    show([check({}), check({ key: 'zero-delivery', label: 'Ads showing', state: 'skipped', reason: 'Could not read its ad rules.' })]);
    expect(screen.queryByText(/not set up/)).toBeNull();
  });

  it('says apart what a person turned off or deleted in Zernio, with the way to the rules', () => {
    show([
      check({ state: 'not-set-up', reason: 'Turned off or deleted in Zernio.', gone: true }),
      check({ key: 'cpc-blowout', label: 'Click price', state: 'not-set-up', reason: 'Not set up.' }),
    ]);

    expect(
      screen.getByText(/^Turned off or deleted in Zernio: Spend pace\. Madison does not watch these\. After a change there,/),
    ).toBeTruthy();
    expect(screen.getByText(/^Checks not set up at their last run: Click price\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Rules' }).getAttribute('href')).toBe('/rules');
  });

  it('names the checks that Zernio cannot run on this ad account, and calls them no problem', async () => {
    show([
      check({ state: 'not-available', reason: 'Zernio does not keep hourly numbers for this ad account yet.' }),
      check({ key: 'status-flip', label: 'Campaign status' }),
    ]);

    expect(screen.getByText('Not available: Spend pace. Zernio does not keep hourly numbers for this ad account yet.')).toBeTruthy();
    expect(screen.queryByText(/not set up/)).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
    expect(screen.getByText('1 of 1').className).toContain('font-medium');
    expect(screen.getByText('1 of 1').querySelector('svg')).toBeNull();
  });

  it('says that a check runs in the place of its button, from the click until the feed says it ended, and holds the other runs back meanwhile', () => {
    show([check({})], { forcing: 'hourly', dailyRunning: true });

    expect(screen.getAllByRole('status').map(({ textContent }) => textContent)).toEqual([
      'The check is running',
      'The check is running',
      '',
    ]);
    for (const kind of ['hourly', 'daily']) expect(screen.queryByRole('button', { name: `Run the ${kind} checks now` })).toBeNull();
    expect((screen.getByRole('button', { name: 'Run the weekly checks now' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Weekly').closest('[aria-busy]')?.getAttribute('aria-busy')).toBe('false');
  });

  it('says that the first check is running, to a person who has seen none, and leaves the other kinds free', () => {
    show([check({ state: 'not-run', lastRunAt: null })], { dailyRunning: true, firstCheck: 'running' });

    expect(screen.getAllByRole('status').map(({ textContent }) => textContent)).toEqual(['', 'Your first check is running', '']);
    expect(
      screen.getAllByRole('button').map((button) => [button.getAttribute('aria-label'), (button as HTMLButtonElement).disabled]),
    ).toEqual([
      ['Run the hourly checks now', false],
      ['Run the weekly checks now', false],
    ]);
  });

  it("ends each schedule with Madison's review of its last run: grey done, black failed with why in words, light grey before her first", () => {
    show([check({})], {
      dailyJob: {
        kind: 'daily-review',
        status: 'invalid-result',
        error: 'The answer did not fit. (Error ID: ABCD2345)',
        finishedAt: '2026-10-13T05:30:00.000Z',
      },
    });

    const failed = screen.getByRole('img', { name: "Madison's review: Invalid result, 07:30" });
    expect(failed.className).toMatch(/ bg-foreground( |$)/);
    expect(screen.getByRole('img', { name: 'Madison has not reviewed the hourly checks yet' }).className).toContain(
      'bg-muted-foreground/30',
    );
  });

  it.each([
    ['failed', false, 'review failed', 'bg-foreground'],
    ['not-accepted', false, 'no review', 'bg-foreground'],
    ['requested', false, null, 'bg-transparent'],
    ['succeeded', false, null, 'bg-muted-foreground'],
    ['failed', true, null, 'bg-foreground'],
  ] as const)(
    'says on a phone what did not come of the last run: a review that is %s, a run now: %s',
    (status, dailyRunning, words, dot) => {
      show([check({ kind: 'daily' }), check({ key: 'zero-delivery', label: 'Ads showing', kind: 'daily', state: 'skipped' })], {
        dailyRunning,
        dailyJob: { kind: 'daily-review', status, error: null, finishedAt: null },
      });

      const said = screen.queryByText(/did not run|review/, { selector: 'span[aria-hidden]' });
      expect(said?.textContent ?? null).toBe(dailyRunning ? null : ['1 did not run', words].filter(Boolean).join(', '));
      expect(screen.getByRole('img', { name: /^Madison's review: / }).classList).toContain(dot);
    },
  );

  it('keeps the status to its three figures and puts a warning sign at the checks figure when a review failed', async () => {
    show([check({})], {
      dailyJob: {
        kind: 'daily-review',
        status: 'failed',
        error: 'Madison ran out of time before she finished. (Error ID: ABCD2345)',
        finishedAt: '2026-10-13T05:30:00.000Z',
      },
    });
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));

    const figure = screen.getByText('1 of 1');
    expect(figure.className).toContain('font-bold');
    expect(figure.className).toContain('text-foreground');
    expect(figure.className).not.toContain('danger');
    expect(figure.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    // In words on the page, so a phone has them too.
    expect(screen.getByRole('listitem').textContent).toMatch(/^Madison's daily review: Madison ran out of time/);
  });

  it('puts a warning sign at the checks figure for a source the last run could not read, even when every check ran', async () => {
    show([check({})], {
      failedSources: [{ kind: 'daily', source: 'impression-share-week', reason: 'Could not read the weekly impression share.' }],
    });
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));

    const figure = screen.getByText('1 of 1');
    expect(figure.className).toContain('font-bold');
    expect(figure.className).toContain('text-foreground');
    expect(figure.className).not.toContain('danger');
    expect(figure.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('listitem').textContent).toBe('Daily run: Could not read the weekly impression share.');
  });

  it('has a warning sign for a message, and none when the connection of the ad account is there again', () => {
    const signOf = (isBack: boolean) => {
      show([check({})], { message: { message: STOPPED, title: 'Meta Ads', text: null, isBack } });
      const sign = document.querySelector('[data-slot="callout"] > svg')?.innerHTML;
      cleanup();
      return sign;
    };
    expect(signOf(true)).toBeTruthy();
    expect(signOf(true)).not.toBe(signOf(false));
  });

  it('says the message of the ad account as text in both views, and its reason not a second time', async () => {
    const message = {
      message: { kind: 'no-report', since: NEXT, nextAt: null, tooMuch: true } as const,
      title: 'No daily report of Meta Ads today',
      text: 'Meta has too much data to send at once.',
    };
    show([check({})], {
      message,
      failedSources: [
        { kind: 'daily', source: 'campaign-economics', reason: 'Could not read the daily campaign results.' },
        { kind: 'daily', source: 'rule-checks', reason: "Could not read Madison's ad rules." },
      ],
    });
    expect(screen.getByText(message.title)).toBeTruthy();
    expect(screen.getByText(message.text)).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
    expect(screen.getByText(message.title)).toBeTruthy();
    expect(screen.getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
      "Daily run: Could not read Madison's ad rules.",
    ]);
  });

  it('says once why the daily review failed, and keeps the reason of another one', async () => {
    const lastJob = (kind: 'daily-review' | 'hourly-triage') =>
      ({ kind, status: 'failed', error: `${kind} failed.`, finishedAt: NEXT }) as const;
    const message = {
      message: { kind: 'no-review', reason: 'credit', provider: 'claude', since: NEXT, nextAt: null } as const,
      title: 'No daily report today: add credit at Anthropic.',
      text: null,
    };
    show([check({})], { message, dailyJob: lastJob('daily-review'), hourlyJob: lastJob('hourly-triage') });
    expect(screen.getByText(message.title)).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
    expect(screen.getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
      "Madison's hourly review: hourly-triage failed.",
    ]);
  });

  it('says once that the ad account is not active, and keeps every other reason and the warning sign', async () => {
    const checks = [
      check({
        label: 'Ads showing',
        key: 'zero-delivery',
        state: 'skipped',
        reason: 'This ad account is not active at Google.',
        notActive: true,
      }),
      check({ state: 'skipped', reason: "Its ad rule's last run failed." }),
    ];
    const failedSources: FeedResponse['status']['failedSources'] = [
      {
        kind: 'hourly',
        source: 'campaigns',
        reason: 'Could not read the campaign list: this ad account is not active at Google.',
        notActive: true,
      },
      { kind: 'daily', source: 'campaign-economics', reason: 'Could not read the daily campaign results (rate limit).' },
    ];
    const message = { message: { kind: 'not-active' } as const, title: 'Google says that this ad account is not active', text: null };
    const lines = async (over: Parameters<typeof show>[1], of = checks) => {
      show(of, over);
      await userEvent.click(screen.getByRole('tab', { name: 'Status' }));
      return screen.queryAllByRole('listitem').map(({ textContent }) => textContent);
    };
    expect(await lines({ message, failedSources })).toEqual([
      "Spend pace: Its ad rule's last run failed.",
      'Daily run: Could not read the daily campaign results (rate limit).',
    ]);
    cleanup();
    expect(await lines({ message, failedSources: failedSources.slice(0, 1) }, checks.slice(0, 1))).toEqual([]);
    expect(screen.getByText('0 of 1').querySelector('svg')).toBeTruthy();
    cleanup();
    // Without the message, as when a bar about the login goes first, nothing else says it.
    expect(await lines({ failedSources })).toHaveLength(4);
  });

  it('starts no check while the checks are stopped, and lets a person start one when they are not', () => {
    const onForce = vi.fn();
    const buttons = () => screen.getAllByRole('button', { name: /^Run the .+ checks now$/ });
    const message = { message: STOPPED, title: 'Madison stopped the checks of Meta Ads', text: null };
    show([check({})], { message, stopped: true, nextAt: null, onForce });
    expect(buttons().map((button) => (button as HTMLButtonElement).disabled)).toEqual([true, true, true]);
    for (const button of buttons()) fireEvent.click(button);
    expect(onForce).not.toHaveBeenCalled();
    cleanup();
    show([check({})], { message: { ...message, isBack: true }, nextAt: null, onForce });
    fireEvent.click(buttons()[0]);
    expect(onForce).toHaveBeenCalledWith('hourly');
  });

  it('keeps the keyboard on the row while the check that it started runs, and gives the button back after', async () => {
    const kind = { last: null, nextAt: NEXT, running: false, lastJob: null };
    const status = {
      campaignsWatched: 1,
      checks: [check({})],
      failedSources: [],
      firstCheck: 'done',
      hadResults: true,
      unwatched: null,
      kinds: { hourly: kind, daily: kind, weekly: kind },
      jobs: { last24h: { count: 0, costUsd: 0 }, last30d: { count: 0, costUsd: 0 }, lastFailed: null },
    } as FeedResponse['status'];
    function Page() {
      const [forcing, setForcing] = useState<SweepKind | null>(null);
      return (
        <>
          <HealthCard status={status} generatedAt="2026-10-13T18:20:00.000Z" forcing={forcing} onForce={setForcing} />
          <button type="button" onClick={() => setForcing(null)} onMouseDown={(event) => event.preventDefault()}>
            End
          </button>
        </>
      );
    }
    render(<Page />);
    screen.getByRole('button', { name: 'Run the daily checks now' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByText('The check is running'));
    fireEvent.click(screen.getByRole('button', { name: 'End' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Run the daily checks now' }));
  });
});
