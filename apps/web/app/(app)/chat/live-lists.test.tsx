// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { AGENT_ACTION_WRITES } from '@madison/core/madison/agent-actions/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('conversation=65f0000000000000000000ab') }));

import { BrainFile } from '../brain/BrainFile';
import { useBrainStorage } from '../brain/StorageView';
import { usePagedList } from '../paged-list';
import { APPROVALS_KEY } from '../rules/RuleApprovals';
import { LOG_KEY } from '../rules/RuleLog';
import { RULES_KEY, SUGGESTIONS_KEY } from '../rules/rules-api';
import { FEED_KEY } from '../stopped-accounts';
import { ChatContextBar } from './FollowUps';
import { useLiveLists } from './live-lists';
import { useCatalog } from './use-catalog-menu';
import { useChatSession } from './use-chat-session';
import { useConversations } from './use-conversations';
import { useDeletedRoutines, useRoutines } from './use-routines';

const OPEN = '65f0000000000000000000ab';
const OTHER = '65f0000000000000000000cd';
const ROUTINE = { id: '6'.repeat(24), name: 'Weekly report', prompt: 'Say how the ads did.', scope: null, schedule: null, enabled: true };

class FakeStream extends EventTarget {
  static last: FakeStream;
  onopen: (() => void) | null = null;
  close = vi.fn();
  constructor() {
    super();
    FakeStream.last = this;
  }
}

/** Each read of a list, by its name here. */
const asked: string[] = [];
const NAMES: Array<[RegExp, string]> = [
  [/\/chat\/routines\/deleted$/, 'deleted routines'],
  [/\/chat\/routines$/, 'routines'],
  [/\/followups$/, 'follow-ups'],
  [/\/chat\/sessions(\?|$)/, 'chats'],
  [/\/chat\/catalog/, 'menu'],
  [/\/stream\?/, 'alerts'],
  [/\/brain\/storage/, 'brain storage'],
  [/\/brain\/(file|text)/, 'brain file'],
];
const event = (seq: number, type: string, payload: object) => ({ seq, sessionId: OPEN, ts: '2026-12-28T10:00:00.000Z', type, payload });
const call = (seq: number, name: string) =>
  event(seq, 'assistant.message', { messageId: `m${seq}`, content: [{ type: 'tool_use', id: `call-${name}`, name, input: {} }] });
const result = (seq: number, name: string) => event(seq, 'tool.result', { toolUseId: `call-${name}`, content: 'ok', isError: false });
const row = (id: string, status: string, lastSeq: number) => ({ id, title: 'A chat', status, lastSeq, routineId: null, routineName: null });

let history: object[];
let chats: object[];
/** The answer to a write of a routine, when a test holds it back. */
let write: Promise<Response>;
const answer = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
beforeEach(() => {
  asked.length = 0;
  history = [];
  chats = [row(OPEN, 'idle', 1)];
  write = Promise.resolve(Response.json({ routine: ROUTINE }));
  answer.mockImplementation(async (url, init) => {
    if (init?.method && init.method !== 'GET') return write;
    if (url.includes(`/sessions/${OPEN}?`)) return Response.json({ session: { status: 'idle', model: null }, events: history });
    const name = NAMES.find(([pattern]) => pattern.test(url))?.[1] ?? url;
    asked.push(name);
    if (name === 'chats') return Response.json({ items: chats, total: chats.length });
    return Response.json({ items: name === 'routines' ? [ROUTINE] : [], total: 0, importing: [], text: '' });
  });
  vi.stubGlobal('EventSource', FakeStream);
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => answer(String(input), init));
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const list = (name: string) => async () => {
  asked.push(name);
  return [];
};
let routines: ReturnType<typeof useRoutines>;
/** Every list that a chat can change, by the hooks and the keys of the app, as if all were on one page with the chat. */
function Page({ closed = false }: { closed?: boolean }) {
  const chat = useConversations();
  useChatSession(OPEN, useLiveLists(chat.listed));
  return closed ? null : <Lists />;
}
function Lists() {
  routines = useRoutines();
  useDeletedRoutines();
  useCatalog();
  useBrainStorage({ enabled: true });
  usePagedList({ list: 'stream', filters: {}, limit: 10, enabled: true });
  useQuery({ queryKey: [...FEED_KEY, 'all'], queryFn: list('feed') });
  useQuery({ queryKey: RULES_KEY, queryFn: list('rules') });
  useQuery({ queryKey: SUGGESTIONS_KEY, queryFn: list('suggestions') });
  useQuery({ queryKey: APPROVALS_KEY, queryFn: list('approvals') });
  useQuery({ queryKey: LOG_KEY, queryFn: list('rule log') });
  return (
    <>
      <p>{routines.routines.map(({ enabled }) => (enabled ? 'on' : 'paused')).join()}</p>
      <BrainFile from="file" path="company.md" />
      <ChatContextBar sessionId={OPEN} routineName={null} adding={false} onCloseAdding={() => {}} onError={() => {}} />
    </>
  );
}

const wait = (ms = 50) => act(() => vi.advanceTimersByTimeAsync(ms));
const view = (client: QueryClient, closed = false) => (
  <QueryClientProvider client={client}>
    <Page closed={closed} />
  </QueryClientProvider>
);
/** The page with the chat open and live, and every list read once. */
async function open({ closed = false } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = render(view(client, closed));
  await wait();
  act(() => FakeStream.last.onopen?.());
  await wait();
  const read = asked.splice(0);
  return { page, client, read };
}
/** What the page reads again after these events of the stream. */
async function after(...events: Array<{ type: string }>): Promise<string[]> {
  asked.length = 0;
  for (const one of events) act(() => void FakeStream.last.dispatchEvent(new MessageEvent(one.type, { data: JSON.stringify(one) })));
  await wait();
  return [...asked].sort();
}

const ROUTINE_LISTS = ['deleted routines', 'routines'];
const ALERT_LISTS = ['alerts', 'feed'];
const BRAIN_LISTS = ['brain file', 'brain storage', 'menu'];
const RULE_LISTS = ['approvals', 'rule log', 'rules', 'suggestions'];
const CHANGES: Record<string, string[]> = {
  create_routine: ROUTINE_LISTS,
  edit_routine: ROUTINE_LISTS,
  delete_routine: ROUTINE_LISTS,
  edit_alert: ALERT_LISTS,
  delete_alert: ALERT_LISTS,
  launch_chat: ['chats'],
  delete_chat: ['chats'],
};
const AFTER_A_TURN = [...ALERT_LISTS, ...ROUTINE_LISTS, ...RULE_LISTS, 'follow-ups'].sort();

describe('the open lists beside a chat', () => {
  it.each(AGENT_ACTION_WRITES)('are read again once %s has its answer, and not at the call', async (tool) => {
    const { read } = await open();
    expect(read).toEqual(expect.arrayContaining([...AFTER_A_TURN, ...BRAIN_LISTS, 'chats']));
    const name = `mcp__madison__${tool}`;
    expect(await after(call(1, name))).toEqual([]);
    expect(await after(result(2, name))).toEqual(CHANGES[tool]);
  });

  it('are read again at the end of the turn, also of one that failed or was stopped', async () => {
    await open();
    for (const [n, status] of ['success', 'error', 'interrupted'].entries())
      expect(await after(event(n + 1, 'turn.completed', { status }))).toEqual([...AFTER_A_TURN, 'chats'].sort());
  });

  it('of the brain are read again once a person published its files, and not for a draft of Madison', async () => {
    await open();
    expect(await after(event(1, 'session.staged', { files: [] }), event(2, 'session.discarded', { files: [] }))).toEqual([]);
    expect(await after(event(3, 'session.committed', { files: ['company.md'], pushed: true }))).toEqual(BRAIN_LISTS);
  });

  it('are not read again for a tool that reads, a card or the words of an answer', async () => {
    await open();
    const own = ['list_routines', 'read_records', 'propose_rule', 'publish_report'].map((name) => `mcp__madison__${name}`);
    const quiet = [...own, 'mcp__zernio__call_tool', 'Read'];
    const events = quiet.flatMap((name, n) => [call(2 * n + 1, name), result(2 * n + 2, name)]);
    const words = event(90, 'assistant.message', { messageId: 'w', content: [{ type: 'text', text: 'create_routine' }] });
    expect(await after(...events, words)).toEqual([]);
  });

  it('are not read again for the history of a chat, but for the answer to a call that the history has', async () => {
    const name = 'mcp__madison__create_routine';
    history = [
      call(1, 'mcp__madison__delete_alert'),
      result(2, 'mcp__madison__delete_alert'),
      event(3, 'turn.completed', {}),
      call(4, name),
    ];
    const { read } = await open();
    expect(read.sort()).toEqual([...new Set(read)].sort());
    expect(await after(result(5, name))).toEqual(ROUTINE_LISTS);
  });

  it('are read again for what came while the connection was lost', async () => {
    await open();
    await after(call(1, 'mcp__madison__launch_chat'));
    const lost = FakeStream.last;
    act(() => void lost.dispatchEvent(new Event('error')));
    await wait(1_100);
    expect(FakeStream.last).not.toBe(lost);
    act(() => FakeStream.last.onopen?.());
    expect(await after(result(2, 'mcp__madison__launch_chat'))).toEqual(['chats']);
  });

  it('that are closed are asked nothing, and read when they open', async () => {
    const { page, client } = await open();
    page.rerender(view(client, true));
    const name = 'mcp__madison__create_routine';
    expect(await after(call(1, name), result(2, name), event(3, 'session.committed', { files: [], pushed: true }))).toEqual([]);
    page.rerender(view(client));
    await wait();
    // The lists of rules have no time in which they count as new here, so they are read at each opening.
    expect(asked).toEqual(expect.arrayContaining([...ROUTINE_LISTS, ...BRAIN_LISTS]));
    expect(asked).not.toContain('alerts');
  });

  it('keep a click that is not saved yet, and are read once it is', async () => {
    const { page } = await open();
    let save = (_: Response) => {};
    write = new Promise((resolve) => (save = resolve));
    act(() => routines.setEnabled(routines.routines[0]!, false));
    await wait();
    expect(page.container.textContent).toContain('paused');
    const name = 'mcp__madison__edit_routine';
    expect(await after(call(1, name), result(2, name))).toEqual(['deleted routines']);
    expect(page.container.textContent).toContain('paused');
    save(Response.json({ routine: ROUTINE }));
    await wait();
    expect(asked.filter((one) => one === 'routines').length).toBeGreaterThan(0);
  });
});

describe('a turn that this page does not follow', () => {
  it('has the open lists read again once the list of chats shows its end, and only then', async () => {
    await open();
    /** The next look at the list of chats: before the first look of the other lists by themselves, at 60 seconds. */
    const look = async (ms: number, ...rows: object[]) => {
      chats = rows;
      asked.length = 0;
      await wait(ms);
      return [...asked].sort();
    };
    const waits = row('65f0000000000000000000ef', 'waiting', 5);
    expect(await look(30_100, row(OPEN, 'idle', 1), row(OTHER, 'running', 3), waits)).toEqual(['chats']);
    expect(await look(5_100, row(OPEN, 'idle', 1), row(OTHER, 'idle', 9), waits)).toEqual([...AFTER_A_TURN, 'chats'].sort());
  });
});
