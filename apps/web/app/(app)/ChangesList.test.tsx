// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChangeItem } from '@madison/core/madison';

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => nav }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn() } }));

import { toast } from '@/components/ui/sonner';

import { ChangeFilters, ChangesList, NO_CHANGE_FILTERS } from './ChangesList';
import { AccountsProvider, PlatformProvider, type PlatformView } from './platform';

beforeEach(() => vi.stubEnv('TZ', 'Europe/Madrid'));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const change = (overrides: Partial<ChangeItem>): ChangeItem => ({
  platform: 'google',
  id: 'a',
  at: '2026-10-14T08:15:30.000Z',
  actor: 'mia@example.com',
  text: 'mia@example.com changed a campaign budget',
  campaign: null,
  adGroup: null,
  movesSpend: false,
  origin: 'staff',
  operation: 'UPDATE',
  resourceType: 'CAMPAIGN_BUDGET',
  client: 'GOOGLE_ADS_API',
  fields: [],
  notes: [],
  ...overrides,
});
const pager = { page: 1, limit: 50, loading: false, onPageChange: () => {} };
const show = (items: ChangeItem[], platform: PlatformView = 'google') =>
  render(
    <PlatformProvider value={platform}>
      <ChangesList
        changes={{ items, total: items.length, options: { actors: [], resourceTypes: [], clients: [] } }}
        pager={pager}
        filtered={false}
      />
    </PlatformProvider>,
  );

describe('ChangesList', () => {
  it('says when a change was made in the clock of the person who looks, with its zone where the ad account has another', () => {
    vi.stubEnv('TZ', 'America/New_York');
    render(
      <AccountsProvider value={[{ customerId: 'g', platform: 'google', timeZone: 'Europe/Madrid' }]}>
        <ChangesList
          changes={{ items: [change({})], total: 1, options: { actors: [], resourceTypes: [], clients: [] } }}
          pager={pager}
          filtered={false}
        />
      </AccountsProvider>,
    );

    expect(screen.getByText('Wed, 14 Oct 2026, 04:15 GMT-4')).toBeTruthy();
  });

  /** Presses "Download CSV"; gives the addresses that were asked for, and the name of each file that the browser got. */
  async function download(answer: () => Response) {
    const asked: string[] = [];
    const files: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        asked.push(url);
        return answer();
      }),
    );
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:file', revokeObjectURL: () => {} }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      files.push(this.download);
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChangeFilters value={NO_CHANGE_FILTERS} options={undefined} filters={{ days: '7' }} onChange={() => {}} onReset={() => {}} />
      </QueryClientProvider>,
    );
    const button = screen.getByRole('button', { name: 'Download CSV' });
    await userEvent.click(button);
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
    click.mockRestore();
    return { asked, files };
  }

  it('downloads the days of the person who looks, under the name that the file has', async () => {
    vi.stubEnv('TZ', 'America/New_York');
    const { asked, files } = await download(
      () => new Response('a,b', { headers: { 'content-disposition': 'attachment; filename="madison-changes-2026-10-14.csv"' } }),
    );
    expect(asked).toHaveLength(1);
    const { pathname, searchParams } = new URL(asked[0]!, 'https://m.example');
    expect([pathname, searchParams.get('days'), searchParams.get('timeZone')]).toEqual(['/api/changes/export', '7', 'America/New_York']);
    expect(files).toEqual(['madison-changes-2026-10-14.csv']);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('says why there is no file, and saves none', async () => {
    const { files } = await download(() => Response.json({ error: 'Choose a shorter period.', code: 'range_too_large' }, { status: 400 }));
    expect(vi.mocked(toast.error).mock.calls.map(([message]) => message)).toEqual(['Choose a shorter period.']);
    expect(files).toEqual([]);
  });

  it('opens a change to its old and new values', async () => {
    show([change({ fields: [{ label: 'amount', from: '40', to: '52.5' }] })]);
    expect(screen.queryByText('amount')).toBeNull();
    await userEvent.click(screen.getByText('mia@example.com changed a campaign budget'));

    expect(screen.getByText('amount')).toBeTruthy();
    expect(screen.getByText('40').tagName).toBe('DEL');
    expect(screen.getByText('52.5').tagName).toBe('INS');
    expect(document.querySelector('dd')?.textContent).toBe('40 → 52.5');
  });

  it('shows only the side that exists for a created or removed resource', async () => {
    show([change({ fields: [{ label: 'keyword text', from: null, to: 'youtube' }] })]);
    await userEvent.click(screen.getByRole('button', { name: /^Show what changed/ }));

    expect(screen.getByText('youtube').tagName).toBe('INS');
    expect(document.querySelector('del')).toBeNull();
  });

  it('renders two fields that read alike without a key clash', async () => {
    const reactError = vi.spyOn(console, 'error').mockImplementation(() => {});
    show([
      change({
        fields: [
          { label: 'amount', from: '1', to: '2' },
          { label: 'amount', from: '3', to: '4' },
        ],
      }),
    ]);

    await userEvent.click(screen.getByRole('button', { name: /^Show what changed/ }));
    expect(reactError).not.toHaveBeenCalled();
    reactError.mockRestore();
  });

  it('asks Madison about a change by a reference to it, without folding or unfolding its details', async () => {
    show([
      change({ id: 'c1', fields: [{ label: 'amount', from: '40', to: '52.5' }] }),
      change({ id: 'c2', text: 'Someone changed a campaign' }),
    ]);
    const opened = () => screen.getByRole('button', { name: /^Show what changed/ }).getAttribute('aria-expanded');

    await userEvent.click(screen.getByText('mia@example.com changed a campaign budget'));
    expect(opened()).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'Ask Madison about mia@example.com changed a campaign budget' }));
    expect(opened()).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'Ask Madison about Someone changed a campaign' }));

    const asks = nav.push.mock.calls.map(([href]) => {
      const token = new URL(String(href), 'https://madison.example.com').searchParams.get('ask') ?? '';
      return JSON.parse(sessionStorage.getItem(`madison-ask:${token}`) ?? '{}') as { title: string; text: string };
    });
    expect(asks).toEqual([
      { title: 'mia@example.com changed a campaign budget', text: '@change/c1 ' },
      { title: 'Someone changed a campaign', text: '@change/c2 ' },
    ]);
  });

  it('leaves a change Google reports without values as a plain line', () => {
    show([change({ text: 'Someone changed a campaign' })]);

    expect(screen.queryByRole('button', { name: /^Show what changed/ })).toBeNull();
  });

  it('opens a change imported from an export to what the export says about it, indentation kept', async () => {
    show([
      change({
        text: 'agency@example.com: 1 budget amount increased',
        notes: ['  Budget amount changed from €40.00 to €52.50', 'Budget changed'],
      }),
    ]);
    await userEvent.click(screen.getByText('agency@example.com: 1 budget amount increased'));

    expect(document.querySelector('pre')?.textContent).toBe('  Budget amount changed from €40.00 to €52.50\nBudget changed');
    expect(document.querySelector('dl')).toBeNull();
  });

  it('says where the change was made and marks budget or bidding ones, with no severity', () => {
    show([change({ campaign: 'Search - City Bikes - US', adGroup: 'Rivals - Contoso', movesSpend: true }), change({ id: 'b' })]);
    const [, spend, other] = screen.getAllByRole('row');

    expect(within(spend).getByText('Search - City Bikes - US · Rivals - Contoso')).toBeTruthy();
    expect(within(spend).getByText('Budget or bidding')).toBeTruthy();
    expect(within(other).queryByText('Budget or bidding')).toBeNull();
    expect(screen.queryByText(/warning|info|critical/i)).toBeNull();
  });

  it('flags a change Google made on its own, next to the budget or bidding flag when both apply', () => {
    show([change({ origin: 'platform', actor: null, text: 'Google applied a recommendation', movesSpend: true }), change({ id: 'b' })]);
    const [, google, staff] = screen.getAllByRole('row');

    expect(within(google).getByText('Google')).toBeTruthy();
    expect(within(google).getByText('Budget or bidding')).toBeTruthy();
    expect(within(staff).queryByText('Google')).toBeNull();
  });

  it('names the platform of each change while both are listed, and flags one Meta made on its own as Meta', () => {
    show(
      [change({ platform: 'meta', origin: 'platform', actor: 'Meta', text: 'Meta changed the ad set status' }), change({ id: 'b' })],
      'all',
    );
    const [, meta, google] = screen.getAllByRole('row');

    expect(within(meta).getAllByText('Meta')).toHaveLength(1);
    expect(within(google).getByText('Google')).toBeTruthy();
  });
});
