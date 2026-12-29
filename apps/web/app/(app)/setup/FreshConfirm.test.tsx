// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RulesBeforeDelete, StoppedRules } from '@madison/core/madison/user-rules/contract';

vi.mock('next/navigation', () => ({ usePathname: () => '/setup', useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

import { MADISON_QUERY_KEY } from '../paged-list';
import { FreshConfirm } from './FreshConfirm';

const read = (over: Partial<Extract<RulesBeforeDelete, { state: 'read' }>> = {}): RulesBeforeDelete => ({
  state: 'read',
  on: 4,
  automatic: 2,
  complete: true,
  readOnly: false,
  ...over,
});
const refused = (message: string, status = 503) => Response.json({ error: message }, { status });
/** What each call answers: a value, or a Response of an error. */
let count: () => unknown;
let stop: () => unknown;
let fresh: () => unknown;
const calls: string[] = [];
const bodies: unknown[] = [];
const onDone = vi.fn();

beforeEach(() => {
  calls.length = 0;
  bodies.length = 0;
  onDone.mockReset();
  count = () => read();
  stop = () => ({ stopped: ['Night stop', 'Budget'], failed: [], unsure: null }) satisfies StoppedRules;
  fresh = () => ({ earlierData: { setupWaits: true, choice: 'fresh' } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const isPost = init?.method === 'POST';
      const isStop = String(url).endsWith('/api/rules/stop-automatic');
      calls.push(isStop ? 'stop' : isPost ? 'fresh' : 'count');
      if (isPost && !isStop) bodies.push(JSON.parse(String(init?.body)));
      const answer = await (isStop ? stop : isPost ? fresh : count)();
      return answer instanceof Response ? answer : Response.json(answer);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = (client = new QueryClient()) =>
  render(
    <QueryClientProvider client={client}>
      <FreshConfirm open setupWaits onOpenChange={() => {}} onDone={onDone} />
    </QueryClientProvider>,
  );
const go = () => within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }) as HTMLButtonElement;
const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;
const type = () => fireEvent.change(screen.getByLabelText('Type delete to confirm'), { target: { value: 'delete' } });
const press = async () => {
  await vi.waitFor(() => expect(go().disabled).toBe(false));
  fireEvent.click(go());
};
const said = () => screen.getByRole('dialog').textContent;
const [OFF, KEEP] = ['Turn them off in Zernio too', 'Keep them running'];

describe('the rules in Zernio in the window of a fresh start', () => {
  it.each([[{ state: 'never-connected' } as const], [read({ on: 2, automatic: 0 })]])(
    'asks nothing without such a rule: %j',
    async (found) => {
      count = () => found;
      open();
      type();
      await press();
      await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(calls).toEqual(['count', 'fresh']);
      expect(bodies).toEqual([{ choice: 'fresh', confirm: 'delete' }]);
      expect(said()).not.toMatch(/rules/);
    },
  );

  it('gives the number, and turns them off by default, before the data goes', async () => {
    open();
    type();
    await vi.waitFor(() => expect(radio(OFF).checked).toBe(true));
    expect(said()).toContain('2 rules change your ads without asking. They run in Zernio, also without Madison.');
    await press();
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith({ setupWaits: true, choice: 'fresh' }));
    expect(calls).toEqual(['count', 'stop', 'fresh']);
    expect(bodies).toEqual([{ choice: 'fresh', confirm: 'delete' }]);
  });

  it('keeps them running when the person chooses it, and turns nothing off', async () => {
    open();
    type();
    fireEvent.click(await screen.findByRole('radio', { name: KEEP }));
    await press();
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls).toEqual(['count', 'fresh']);
    expect(bodies).toEqual([{ choice: 'fresh', confirm: 'delete', rules: 'keep' }]);
  });

  it('deletes nothing when only a part is off: it names the rest, and the person tries again or keeps them', async () => {
    stop = () => ({ stopped: ['Night stop'], failed: ['Budget'], unsure: null });
    open();
    type();
    await press();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'Nothing was deleted. Turned off 1 automatic rule. These rules can still change your ads. Try again, or turn them off in Zernio:Budget',
    );
    // One word for one action.
    expect(said()).not.toMatch(/pause/i);
    expect(calls).toEqual(['count', 'stop']);
    expect(radio(OFF).checked).toBe(true);
    await press();
    await vi.waitFor(() => expect(calls).toEqual(['count', 'stop', 'stop']));
    await vi.waitFor(() => expect(radio(KEEP).disabled).toBe(false));
    fireEvent.click(radio(KEEP));
    await press();
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(bodies).toEqual([{ choice: 'fresh', confirm: 'delete', rules: 'keep' }]);
  });

  it('deletes nothing when Madison is not sure, or when the stop gives no answer', async () => {
    stop = () => ({ stopped: ['Night stop', 'Budget'], failed: [], unsure: 'Madison is not sure.' });
    open();
    type();
    await press();
    expect((await screen.findByRole('alert')).textContent).toContain('Madison is not sure.');
    stop = () => refused('Zernio gives no answer now.');
    await press();
    await vi.waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'Nothing was deleted. Madison does not know which rules are off now. Try again, or turn them off in Zernio.',
      ),
    );
    expect(calls).toEqual(['count', 'stop', 'stop']);
    expect(onDone).not.toHaveBeenCalled();
  });

  it.each([
    ['no answer', () => refused('made-up words')],
    ['no key', () => ({ state: 'no-key' })],
    ['only a part', () => read({ on: 1, automatic: 0, complete: false })],
  ])('says that Madison cannot read the rules (%s), and then waits for the choice to keep them', async (_, answer) => {
    count = answer;
    open();
    type();
    await vi.waitFor(() => expect(said()).toMatch(/Madison cannot read (all )?your rules in Zernio\./));
    expect(said()).not.toContain('made-up words');
    expect(screen.queryByRole('radio', { name: OFF })).toBeNull();
    expect(radio(KEEP).checked).toBe(false);
    expect(go().disabled).toBe(true);
    fireEvent.click(radio(KEEP));
    await press();
    await vi.waitFor(() => expect(bodies).toEqual([{ choice: 'fresh', confirm: 'delete', rules: 'keep' }]));
    expect(calls).toEqual(['count', 'fresh']);
  });

  it('reads the rules again when the person asks for it', async () => {
    count = () => refused('no answer');
    open();
    const again = await screen.findByRole('button', { name: 'Try again' });
    // A choice about rules that Madison could not read is no choice about the ones that it reads now.
    fireEvent.click(radio(KEEP));
    count = () => read();
    fireEvent.click(again);
    await vi.waitFor(() => expect(radio(OFF).checked).toBe(true));
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('keeps the question while the page under the window reads its data again', async () => {
    count = () => refused('no answer');
    const client = new QueryClient();
    open(client);
    await screen.findByRole('button', { name: 'Try again' });
    fireEvent.click(radio(KEEP));
    count = () => read();
    await act(() => client.invalidateQueries({ queryKey: MADISON_QUERY_KEY }));
    expect(calls).toEqual(['count']);
    expect(said()).toContain('Madison cannot read your rules in Zernio.');
  });

  it('offers no stop with a key that can only read, and chooses nothing', async () => {
    count = () => read({ readOnly: true });
    open();
    type();
    await vi.waitFor(() => expect(said()).toContain('can only read, so Madison cannot turn them off'));
    expect(screen.queryByRole('radio', { name: OFF })).toBeNull();
    expect(go().disabled).toBe(true);
  });

  it('waits for the rules before it can delete', async () => {
    let answer = (_: unknown) => {};
    count = () => new Promise((resolve) => (answer = resolve));
    open();
    type();
    expect(said()).toContain('Checking your rules in Zernio');
    expect(go().disabled).toBe(true);
    await act(async () => answer(read()));
    await vi.waitFor(() => expect(go().disabled).toBe(false));
  });

  it('does all of it once after a double press', async () => {
    let answer = (_: unknown) => {};
    stop = () => new Promise((resolve) => (answer = resolve));
    open();
    type();
    await vi.waitFor(() => expect(go().disabled).toBe(false));
    const button = go();
    // Two presses in one moment, before React draws the button again.
    act(() => {
      button.click();
      button.click();
    });
    await vi.waitFor(() => expect(calls).toEqual(['count', 'stop']));
    await act(async () => answer({ stopped: ['Night stop', 'Budget'], failed: [], unsure: null }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(calls).toEqual(['count', 'stop', 'fresh']);
  });

  it('deletes nothing after a person who left the page while the rules were turned off', async () => {
    let answer = (_: unknown) => {};
    stop = () => new Promise((resolve) => (answer = resolve));
    const { unmount } = open();
    type();
    await press();
    await vi.waitFor(() => expect(calls).toEqual(['count', 'stop']));
    unmount();
    await act(async () => {
      answer({ stopped: ['Night stop', 'Budget'], failed: [], unsure: null });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(calls).toEqual(['count', 'stop']);
  });

  it('says what is off when the delete is refused after that, and asks again when a rule is on', async () => {
    fresh = () => refused('The set-up does not wait any more.', 409);
    open();
    type();
    await vi.waitFor(() => expect(radio(OFF).checked).toBe(true));
    count = () => read({ automatic: 1, on: 3 });
    await press();
    expect(await screen.findByText('Turned off 2 automatic rules. The set-up does not wait any more.')).toBeTruthy();
    await vi.waitFor(() => expect(said()).toContain('1 rule changes your ads without asking. It runs in Zernio'));
    expect(radio(OFF).checked).toBe(true);
    expect(calls).toEqual(['count', 'stop', 'fresh', 'count']);
  });
});
