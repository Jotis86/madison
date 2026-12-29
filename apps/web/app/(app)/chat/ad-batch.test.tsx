// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmProvider } from '@/components/ui/confirm-dialog';
import { type Batch, batchNotice } from './ad-batch';
import type { PushedChange } from './chat-api';
import { DEMO_AD_CHANGES } from './demo-ad-changes';
import { StagedChangesSidebar } from './StagedChangesSidebar';
import type { RowState } from './staged-change-view';

const h = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/ui/sonner', () => ({ toast: h.toast }));
vi.mock('@/components/ui/resize-handle', () => ({ ResizeHandle: () => null }));
vi.mock('@/hooks/use-viewer-time-zone', () => ({ useViewerTimeZone: () => 'UTC' }));

const ad = (id: string, more: object = {}) => ({ ...DEMO_AD_CHANGES.adSetCreate, id, targetName: `Ad ${id}`, version: 'v1', ...more });
const notices = () => [...h.toast.success.mock.calls, ...h.toast.error.mock.calls].map(([text]) => text as string);

/** Madison's routes, as they answer for ads that Zernio writes one after the other. */
let staged: ReturnType<typeof ad>[] = [];
let confirmed: PushedChange[] = [];
let sent: string[] = [];
/** The answer to a confirm. */
let answers: (id: string) => Response | Promise<Response> = () => Response.json({ ok: true });
const outcome = (id: string, how: PushedChange['outcome'], reason: string | null = null) => {
  const change = ad(id);
  confirmed = [
    {
      id: `r-${id}`,
      changeId: id,
      at: '2026-12-22T09:30:00.000Z',
      by: 'mia@example.com',
      outcome: how,
      reason,
      currency: null,
      valuesLeftOut: 0,
      change,
    },
    ...confirmed.filter(({ changeId }) => changeId !== id),
  ];
  staged = staged.filter((one) => one.id !== id);
};
const busy = () => Response.json({ error: 'Not confirmed. Another ad is still being created.', code: 'ad_account_busy' }, { status: 409 });
const running = (id: string) => {
  outcome(id, 'in_progress');
  return Response.json({ inProgress: true }, { status: 202 });
};

const sidebar = (sessionId: string) => (
  <QueryClientProvider client={new QueryClient()}>
    <ConfirmProvider>
      <StagedChangesSidebar
        sessionId={sessionId}
        staged={[]}
        lastDecision={null}
        busy={false}
        deciding={false}
        decisionError={null}
        width={{ width: 320 } as never}
        onDecide={() => {}}
        plan={null}
        reports={[]}
        onOpenReport={() => {}}
      />
    </ConfirmProvider>
  </QueryClientProvider>
);
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function confirmAll(count: number) {
  const name = `Confirm ${count === 1 ? '1 change' : `${count} changes`}`;
  await wait(50);
  fireEvent.click(screen.getByRole('button', { name }));
  await wait(50);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
  await wait(50);
}
const signs = () => screen.getAllByRole('status').map((one) => one.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  [staged, confirmed, sent] = [[], [], []];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.includes('/pushed-changes')) {
        const isPushed = ({ outcome: how }: PushedChange) => how === 'pushed';
        return Response.json({ changes: confirmed.filter(isPushed), open: confirmed.filter((one) => !isPushed(one)), more: false });
      }
      if (url.includes('/sessions/')) return Response.json({ changes: staged, canDecide: true });
      const id = url.split('/').at(-1)!;
      sent.push(id);
      return answers(id);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('a confirm of ads that take their time', () => {
  it('says nothing while one is in progress, also after ten minutes, and tells it done when Zernio says so', async () => {
    staged = [ad('a1')];
    answers = running;
    render(sidebar('long'));
    await confirmAll(1);
    expect(signs()).toEqual(['In progress']);
    await wait(10 * 60_000);
    expect(signs()).toEqual(['In progress']);
    expect(notices()).toEqual([]);
    outcome('a1', 'pushed');
    await wait(5_100);
    expect(notices()).toEqual(['1 change confirmed on the ad network.']);
    await wait(60_000);
    expect(notices()).toHaveLength(1);
  });

  it('sends the second one for the same ad account when the first has ended, and another account does not wait', async () => {
    staged = [ad('b1', { createdAt: '2026-01-01' }), ad('b2', { createdAt: '2026-01-02' }), ad('b3', { createdAt: '2026-01-03' })];
    staged[2] = { ...staged[2]!, adAccountId: 'another' };
    let first = true;
    answers = (id) => {
      if (id !== 'b2') return running(id);
      return first ? busy() : running(id);
    };
    render(sidebar('two'));
    await confirmAll(3);
    expect(sent).toEqual(['b1', 'b2', 'b3']);
    expect(signs().toSorted()).toEqual(['In progress', 'In progress', 'Waits for the ad before it']);
    await wait(60_000);
    expect(sent.filter((id) => id === 'b2').length).toBeGreaterThan(3);
    expect(new Set(sent.slice(3))).toEqual(new Set(['b2']));
    first = false;
    outcome('b1', 'pushed');
    await wait(10_100);
    expect(signs()).toEqual(['In progress', 'In progress']);
    outcome('b3', 'pushed');
    outcome('b2', 'failed', 'It failed. Nothing was created.');
    await wait(5_100);
    expect(notices()).toEqual(['1 of 3 changes failed.']);
    expect(screen.getByText('It failed. Nothing was created.')).toBeTruthy();
  });

  it('tells a job that failed at once as failed, by the list', async () => {
    staged = [ad('f1')];
    answers = (id) => {
      outcome(id, 'failed', 'It failed. Nothing was created.');
      return Response.json({ error: 'It failed.', code: 'internal_error' }, { status: 502 });
    };
    render(sidebar('at-once'));
    await confirmAll(1);
    await wait(1_000);
    expect(notices()).toEqual(['The change failed.']);
  });

  it('tells a confirm whose time was over as not sent, and the change stays staged', async () => {
    staged = [ad('g1')];
    const error = 'Not confirmed. Zernio was too slow, so nothing was sent. Try again in a minute.';
    answers = () => Response.json({ error, code: 'temporarily_unavailable' }, { status: 503 });
    render(sidebar('too-late'));
    await confirmAll(1);
    await wait(1_000);
    expect(notices()).toEqual(['The change was not sent.']);
    expect(screen.getByText(error)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Confirmed ad changes' })).toBeNull();
  });

  it('tells another 503 as not confirmed: it does not say that nothing was sent', async () => {
    staged = [ad('g1')];
    answers = () => Response.json({ error: 'Zernio is not there.', code: 'internal_error' }, { status: 503 });
    render(sidebar('other-503'));
    await confirmAll(1);
    await wait(1_000);
    expect(notices()).toEqual(['The change was not confirmed.']);
  });

  it('goes on while the person looks at another chat, and Stop leaves the rest staged and selected', async () => {
    staged = [ad('d1', { createdAt: '2026-01-01' }), ad('d2', { createdAt: '2026-01-02' })];
    answers = (id) => (id === 'd1' ? running(id) : busy());
    const { unmount } = render(sidebar('away'));
    await confirmAll(2);
    unmount();
    const before = sent.length;
    await wait(10_100);
    expect(sent.length).toBe(before + 1);
    render(sidebar('away'));
    await wait(50);
    expect(signs()).toEqual(['In progress', 'Waits for the ad before it']);
    expect(screen.getByRole('button', { name: 'Waiting to send 2 of 2…' })).toBeTruthy();
    // A request is on its way.
    let answer!: (response: Response) => void;
    answers = () => new Promise((resolve) => (answer = resolve));
    await wait(10_100);
    expect(screen.getByRole('button', { name: 'Confirming 2 of 2…' })).toBeTruthy();
    answer(busy());
    await wait(50);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await wait(50);
    expect(signs()).toEqual(['In progress', 'Staged']);
    expect(screen.getByRole('button', { name: 'Confirm 1 change' }).hasAttribute('disabled')).toBe(false);
    const stopped = sent.length;
    await wait(60_000);
    expect(sent.length).toBe(stopped);
    expect(notices()).toEqual([]);
  });

  it('shows after a reload what is staged, selected and with no word that it was sent', async () => {
    outcome('e1', 'in_progress');
    staged = [ad('e2')];
    render(sidebar('reloaded'));
    await wait(50);
    expect(signs()).toEqual(['In progress', 'Staged']);
    expect(screen.getByText('1 of 1 change selected')).toBeTruthy();
    await wait(5 * 60_000);
    expect(sent).toEqual([]);
  });
});

describe('the notice at the end of a batch', () => {
  const notice = (states: RowState[], outcomes: (PushedChange['outcome'] | null)[] = [], finished = true) => {
    const order = states.map((_, at) => ad(String(at)));
    const batch: Batch = {
      decision: states[0]?.decision ?? 'approve',
      order,
      states: new Map(states.map((state, at) => [String(at), state])),
      finished,
    };
    const standing = new Map(outcomes.flatMap((how, at) => (how ? [[String(at), how] as const] : [])));
    return batchNotice({ batch, standing })?.text ?? null;
  };
  const done = { kind: 'done', decision: 'approve' } as const;
  const started = { kind: 'started', decision: 'approve' } as const;
  const refused = { kind: 'failed', decision: 'approve', message: 'x', mayBeSent: false } as const;
  const lost = { ...refused, mayBeSent: true };
  const late = { ...refused, notSent: true };

  it.each([
    ['all done', [done, done], [], '2 changes confirmed on the ad network.'],
    ['one still runs', [done, started], [null, 'in_progress'], null],
    ['one that ran failed', [done, started], [null, 'failed'], '1 of 2 changes failed.'],
    ['the only one failed', [refused], ['failed'], 'The change failed.'],
    ['one was refused, and nobody read how it stands', [done, refused], [null, 'unknown'], '1 of 2 changes not confirmed.'],
    ['one was refused', [done, refused], [], '1 of 2 changes not confirmed.'],
    ['one was not sent', [done, late], [], '1 of 2 changes not sent.'],
    ['one was not sent, and an older confirm of it has no result', [late], ['unknown'], 'The change was not confirmed.'],
    ['no answer', [lost], [], 'The result of the change is unknown.'],
    ['no answer, and Zernio has it in progress', [lost], ['in_progress'], null],
    ['no answer, and Zernio is done', [lost], ['pushed'], '1 change confirmed on the ad network.'],
    ['different problems', [done, refused, lost], [], '2 of 3 changes have a problem.'],
    ['a discard', [{ ...done, decision: 'reject' }], [], '1 change discarded.'],
    ['a discard that did not work', [{ ...refused, decision: 'reject' }], [], 'The change was not discarded.'],
  ] as [string, RowState[], (PushedChange['outcome'] | null)[], string | null][])('%s', (_name, states, outcomes, text) => {
    expect(notice(states, outcomes)).toBe(text);
    if (text) expect(text.length).toBeLessThan(50);
  });
  it('says nothing before the end', () => {
    expect(notice([done, { kind: 'running', decision: 'approve' }], [], false)).toBeNull();
  });
});
