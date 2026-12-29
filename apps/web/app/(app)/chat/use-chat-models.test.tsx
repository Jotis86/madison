// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatModelChoice, ChatModelMenu } from '@madison/core/madison/providers/chat-models';

const h = vi.hoisted(() => ({ read: vi.fn(), choose: vi.fn() }));
vi.mock('./chat-api', () => ({ readChatModels: h.read, chooseChatModel: h.choose }));

import { useChatModels } from './use-chat-models';

const OPUS: ChatModelChoice = { provider: 'claude', model: 'claude-opus-5-5' };
const SONNET: ChatModelChoice = { provider: 'claude', model: 'claude-sonnet-5-5' };
const FLASH: ChatModelChoice = { provider: 'gemini', model: 'gemini-3.8-flash' };
const menu = (current: ChatModelChoice | null, chosen = false): ChatModelMenu => ({
  groups: [],
  current,
  chosen,
  defaults: {},
  connectable: [],
});

const open = (sessionId: string | null, changedAt = 0) => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(({ id, at }: { id: string | null; at: number }) => useChatModels(id, { changedAt: at }), {
    wrapper,
    initialProps: { id: sessionId, at: changedAt },
  });
};

beforeEach(() => {
  h.read.mockReset().mockResolvedValue(menu(OPUS));
  h.choose.mockReset().mockImplementation(async (_id: string | null, choice: ChatModelChoice) => menu(choice, true));
});
afterEach(cleanup);

describe('useChatModels', () => {
  it('shows a choice at once, saves it for this chat, and a message waits for it', async () => {
    let save = () => {};
    h.choose.mockImplementation((_id, choice) => new Promise((done) => (save = () => done(menu(choice, true)))));
    const { result } = open('chat');
    await waitFor(() => expect(result.current.menu?.current).toEqual(OPUS));
    act(() => void result.current.choose(SONNET));
    await waitFor(() => expect(result.current.menu).toMatchObject({ current: SONNET, chosen: true }));
    expect(h.choose).toHaveBeenCalledExactlyOnceWith('chat', SONNET);
    const waited = vi.fn();
    const settled = result.current.settled().then(waited);
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(waited).not.toHaveBeenCalled();
    save();
    await act(() => settled);
    expect(waited).toHaveBeenCalledOnce();
  });

  it('never shows the choice of before while a new chat opens with another one', async () => {
    const stored = { current: menu(OPUS) };
    let save = () => {};
    h.read.mockImplementation(async () => stored.current);
    h.choose.mockImplementation((_id, choice) => new Promise((done) => (save = () => done((stored.current = menu(choice, true))))));
    const { result, rerender } = open(null);
    await waitFor(() => expect(result.current.menu?.current).toEqual(OPUS));
    rerender({ id: 'chat', at: 0 });
    await waitFor(() => expect(result.current.menu).toBeDefined());
    const shown: unknown[] = [];
    act(() => void result.current.choose(FLASH, { forNewChat: true }));
    rerender({ id: null, at: 0 });
    for (let turn = 0; turn < 3; turn += 1) {
      await act(() => new Promise((done) => setTimeout(done, 10)));
      shown.push(result.current.menu?.current);
    }
    save();
    await act(() => result.current.settled());
    await act(() => new Promise((done) => setTimeout(done, 20)));
    shown.push(result.current.menu?.current);
    expect(shown).toEqual([FLASH, FLASH, FLASH, FLASH]);
  });

  it('gives a quick first message of a new chat the choice that an open chat just got', async () => {
    const { result, rerender } = open(null);
    await waitFor(() => expect(result.current.menu?.current).toEqual(OPUS));
    rerender({ id: 'chat', at: 0 });
    await waitFor(() => expect(result.current.menu).toBeDefined());
    // The next read of the menu is slow.
    h.read.mockImplementation(() => new Promise(() => {}));
    await act(() => result.current.choose(SONNET));
    rerender({ id: null, at: 0 });
    expect(await result.current.forNewChat()).toEqual(SONNET);
  });

  it('takes a refused choice back, and gives the refusal', async () => {
    const { result } = open('chat');
    await waitFor(() => expect(result.current.menu?.current).toEqual(OPUS));
    h.choose.mockRejectedValueOnce(new Error('Not now'));
    await act(() => expect(result.current.choose(SONNET)).rejects.toThrow('Not now'));
    await waitFor(() => expect(result.current.menu).toMatchObject({ current: OPUS, chosen: false }));
  });

  it('gives a new chat the choice of the person, also one of a moment ago, and nothing when it follows the workspace', async () => {
    const { result, rerender } = open('chat');
    await waitFor(() => expect(result.current.menu).toBeDefined());
    expect(await result.current.forNewChat()).toBeUndefined();
    act(() => void result.current.choose(FLASH, { forNewChat: true }));
    expect(await result.current.forNewChat()).toEqual(FLASH);
    expect(h.choose).toHaveBeenCalledExactlyOnceWith(null, FLASH);
    expect(result.current.menu?.current, 'the open chat keeps its model').toEqual(OPUS);
    h.read.mockResolvedValue(menu(FLASH, true));
    rerender({ id: null, at: 0 });
    await waitFor(() => expect(result.current.menu?.current).toEqual(FLASH));
    act(() => result.current.adopt('made'));
    h.read.mockReturnValue(new Promise(() => {}));
    rerender({ id: 'made', at: 0 });
    expect(result.current.menu?.current).toEqual(FLASH);
  });

  it('reads the menu again when another page changed the model of the chat', async () => {
    const { result, rerender } = open('chat', 3);
    await waitFor(() => expect(result.current.menu?.current).toEqual(OPUS));
    h.read.mockResolvedValue(menu(SONNET, true));
    rerender({ id: 'chat', at: 9 });
    await waitFor(() => expect(result.current.menu?.current).toEqual(SONNET));
  });
});
