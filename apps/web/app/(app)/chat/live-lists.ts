'use client';

import { useEffect, useMemo, useRef } from 'react';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import type { ChatEvent, ChatSession } from '@madison/core/madison';
import { MADISON_QUERY_KEY } from '../paged-list';

/** The start of the query key of each list, after MADISON_QUERY_KEY. */
type List = readonly string[];

const ROUTINES: List[] = [
  ['chat', 'routines'],
  ['chat', 'deleted-routines'],
];
const CHATS: List[] = [['chat', 'sessions']];
const ALERTS: List[] = [['stream'], ['feed']];
/** The pages of the brain, and the menu of the message box, which names its files. */
const BRAIN: List[] = [['brain'], ['brain-file'], ['company-tree'], ['brain-storage'], ['chat', 'catalog']];
const RULES: List[] = [['rules'], ['rule-suggestions'], ['rule-approvals'], ['rule-log']];

/** The lists that each of Madison's own tools changes. A tool that only reads, or only draws a card, is not here. */
const LISTS_OF_TOOL: Record<string, List[]> = {
  mcp__madison__create_routine: ROUTINES,
  mcp__madison__edit_routine: ROUTINES,
  mcp__madison__delete_routine: ROUTINES,
  mcp__madison__edit_alert: ALERTS,
  mcp__madison__delete_alert: ALERTS,
  mcp__madison__launch_chat: CHATS,
  mcp__madison__delete_chat: CHATS,
};
/**
 * What a turn can have changed besides: a rule, or the follow-up that started it. The staged ad changes are not here: their panel reads
 * them at the end of the turn, and each read asks Zernio for every change.
 */
const AFTER_TURN: List[] = [...ROUTINES, ['chat', 'followups'], ...ALERTS, ...RULES];
const LISTS_OF_EVENT: Record<string, List[]> = {
  'turn.completed': [...AFTER_TURN, ...CHATS],
  'session.committed': BRAIN,
};

/**
 * Reads the lists again that are on the page; the others are read when they open. A click that is not saved yet stays: the read waits for it.
 */
function readAgain(client: QueryClient, lists: List[]): void {
  for (const list of lists) {
    const queryKey = [...MADISON_QUERY_KEY, ...list];
    const saving = () => client.isMutating({ mutationKey: queryKey }) > 0;
    const read = () => void client.invalidateQueries({ queryKey });
    if (!saving()) {
      read();
      continue;
    }
    const stop = client.getMutationCache().subscribe(() => {
      if (saving()) return;
      stop();
      read();
    });
  }
}

/** Takes the events of the open chat: those of its history, which change nothing any more, and those that come while it is open. */
export interface ChatListener {
  history: (events: ChatEvent[]) => void;
  live: (event: ChatEvent) => void;
}

function listener(client: QueryClient): ChatListener {
  /** The calls that change a list, by their id: a result names only that. */
  const calls = new Map<string, List[]>();
  const note = ({ type, payload }: ChatEvent) => {
    if (type !== 'assistant.message' || !Array.isArray(payload.content)) return;
    for (const { type: kind, id, name } of payload.content as Array<Record<string, unknown>>)
      if (kind === 'tool_use' && Object.hasOwn(LISTS_OF_TOOL, String(name))) calls.set(String(id), LISTS_OF_TOOL[String(name)]);
  };
  return {
    history: (events) => events.forEach(note),
    live: (event) => {
      note(event);
      const lists = event.type === 'tool.result' ? calls.get(String(event.payload.toolUseId)) : LISTS_OF_EVENT[event.type];
      if (lists) readAgain(client, lists);
    },
  };
}

type Row = Pick<ChatSession, 'id' | 'status' | 'lastSeq'>;
const atRest = ({ status, lastSeq }: Row) => (status === 'idle' || status === 'closed') && lastSeq > 0;

/**
 * What Madison makes, changes or deletes in a chat shows at once in the lists of the app. `listed`: the list of chats, which shows the end of
 * a turn that this page did not follow, such as one of a routine or of another tab.
 */
export function useLiveLists(listed: Row[] | null): ChatListener {
  const client = useQueryClient();
  const before = useRef<Row[] | null>(null);
  useEffect(() => {
    const last = before.current;
    before.current = listed;
    if (!last || !listed) return;
    const known = new Set(last.filter(atRest).map(({ id, lastSeq }) => `${id} ${lastSeq}`));
    if (listed.some((row) => atRest(row) && !known.has(`${row.id} ${row.lastSeq}`))) readAgain(client, AFTER_TURN);
  }, [client, listed]);
  return useMemo(() => listener(client), [client]);
}
