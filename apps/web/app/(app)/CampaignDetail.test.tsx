// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CampaignDetail as CampaignDetailData, Problem } from '@madison/core/madison';
import { CampaignDetail, CampaignDetailPanel } from './CampaignDetail';
import { AdsDashboardProvider, PlatformProvider, type PlatformView } from './platform';

beforeEach(() => vi.stubEnv('TZ', 'Europe/Madrid'));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const problem = (overrides: Partial<Problem> = {}): Problem => ({
  platform: 'google',
  currency: 'EUR',
  id: 'f1',
  key: 'spend-pace:1',
  checkKey: 'spend-pace',
  lifecycle: 'condition',
  title: 'Spend pace',
  scope: { campaignId: 'c1' },
  severity: 'warn',
  state: 'open',
  firstSeenAt: '2026-10-12T08:00:00.000Z',
  lastSeenAt: '2026-10-13T08:00:00.000Z',
  occurrences: 3,
  snoozedUntil: null,
  resolvedAt: null,
  ackedBy: null,
  evidence: {} as Problem['evidence'],
  baseline: null,
  headline: 'Bike bags is spending much faster than usual',
  detail: '',
  review: null,
  ...overrides,
});
const detail = (overrides: Partial<CampaignDetailData> = {}): CampaignDetailData => ({
  campaignId: 'c1',
  campaignName: 'Bike bags',
  notes: { staffNote: null, staffNoteBy: null, staffNoteAt: null, madisonNote: null, madisonNoteAt: null },
  signals: [],
  feedItems: [],
  ...overrides,
});

function show({
  data,
  saving = false,
  adsDashboardUrl = null,
}: {
  data: CampaignDetailData;
  saving?: boolean;
  adsDashboardUrl?: string | null;
}) {
  const onSaveNote = vi.fn();
  const onOpenSignals = vi.fn();
  render(
    <AdsDashboardProvider value={adsDashboardUrl}>
      <CampaignDetail
        detail={data}
        checks={[{ key: 'spend-pace', label: 'Spend pace', kind: 'hourly', state: 'ok', reason: null, lastRunAt: null }]}
        saving={saving}
        onSaveNote={onSaveNote}
        onOpenSignals={onOpenSignals}
      />
    </AdsDashboardProvider>,
  );
  return { onSaveNote, onOpenSignals };
}

describe('CampaignDetail', () => {
  it("links to the company's ads dashboard, when its settings name one", () => {
    show({ data: detail(), adsDashboardUrl: 'https://ads.example.com/' });
    expect(screen.getByRole('link', { name: 'Numbers in the ads dashboard' }).getAttribute('href')).toBe('https://ads.example.com/');
  });

  it('offers the note and says Madison has nothing yet', () => {
    show({ data: detail() });

    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Madison has not written about this campaign yet.')).toBeTruthy();
    expect(screen.getByText('Nothing open on this campaign.')).toBeTruthy();
    expect(screen.getByText('Nothing from Madison about this campaign yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save note' })).toHaveProperty('disabled', true);
  });

  it('saves the note typed, trimmed, and clears it when emptied', async () => {
    const { onSaveNote } = show({
      data: detail({
        notes: {
          staffNote: 'Old',
          staffNoteBy: 'mia@example.com',
          staffNoteAt: '2026-10-13T08:10:00.000Z',
          madisonNote: 'Watch the CPA',
          madisonNoteAt: '2026-10-13T06:00:00.000Z',
        },
      }),
    });
    const box = screen.getByPlaceholderText('What the team should know about this campaign');

    expect(screen.getByText(/Saved by mia@example.com, Tue 13 Oct/)).toBeTruthy();
    expect(screen.getByText('Watch the CPA')).toBeTruthy();
    await userEvent.clear(box);
    await userEvent.type(box, '  Seasonal push ');
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(onSaveNote).toHaveBeenCalledWith('Seasonal push');

    await userEvent.clear(box);
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(onSaveNote).toHaveBeenLastCalledWith(null);
  });

  it('locks the note while it saves', () => {
    show({ data: detail(), saving: true });

    expect(screen.getByRole('button', { name: 'Save note' })).toHaveProperty('disabled', true);
  });

  it('lists the open signals and opens them in the feed', async () => {
    const { onOpenSignals } = show({
      data: detail({
        signals: [problem(), problem({ id: 'f2', headline: 'Bike bags delivered nothing for 3 hours', checkKey: 'zero-delivery' })],
      }),
    });
    await userEvent.click(screen.getByText('Bike bags is spending much faster than usual'));

    expect(onOpenSignals).toHaveBeenCalledOnce();
    expect(screen.getByText('Spend pace · zero-delivery')).toBeTruthy();
  });

  it('names a campaign only known from its signals by its id', () => {
    show({ data: detail({ campaignName: null }) });

    expect(screen.getByText('Campaign c1')).toBeTruthy();
  });
});

describe('CampaignDetailPanel', () => {
  /** Opens a campaign and saves a note; gives the method and the address of each request, as the browser sends them. */
  async function requests(campaignId: string, platform: PlatformView): Promise<string[]> {
    const sent: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const { origin, pathname, search } = new URL(url, 'https://m.example');
        expect(origin).toBe('https://m.example');
        sent.push(`${init?.method ?? 'GET'} ${pathname}${search}`);
        return Response.json(init?.method === 'PATCH' ? { notes: detail().notes } : detail({ campaignId }));
      }),
    );
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PlatformProvider value={platform}>
          <CampaignDetailPanel campaignId={campaignId} checks={[]} onOpenSignals={() => {}} />
        </PlatformProvider>
      </QueryClientProvider>,
    );
    await userEvent.type(await screen.findByRole('textbox'), 'Paused on purpose');
    await userEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(sent.some((one) => one.startsWith('PATCH'))).toBe(true));
    unmount();
    return sent.slice(0, 2);
  }

  it('reads a campaign and saves its note at the address of its id, on Google and on Meta', async () => {
    expect(await requests('21034567890', 'google')).toEqual([
      'GET /api/campaigns/21034567890?platform=google',
      'PATCH /api/campaigns/21034567890/note',
    ]);
    expect(await requests('1202', 'meta')).toEqual(['GET /api/campaigns/1202?platform=meta', 'PATCH /api/campaigns/1202/note']);
    expect((await requests('21034567890', 'all'))[0]).toBe('GET /api/campaigns/21034567890');
  });

  it.each(['../feed', '1/../../brain/export', '1?platform=meta', '1#x', 'a b%2Fc'])(
    'keeps an odd id one part of the address: %s',
    async (id) => {
      expect(await requests(id, 'google')).toEqual([
        `GET /api/campaigns/${encodeURIComponent(id)}?platform=google`,
        `PATCH /api/campaigns/${encodeURIComponent(id)}/note`,
      ]);
    },
  );
});
