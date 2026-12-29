'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { ChatModelChoice, ChatModelMenu } from '@madison/core/madison/providers/chat-models';

import { MADISON_QUERY_KEY } from '../paged-list';
import { chooseChatModel, readChatModels } from './chat-api';

/** The menus of every chat and of a new one: a key that was saved can change them all. */
const CHAT_MODELS_KEY = [...MADISON_QUERY_KEY, 'chat-models'];
const keyOf = (sessionId: string | null) => [...CHAT_MODELS_KEY, sessionId ?? 'new'];

/** How often the page asks while a provider is being connected: a sign-in can end on another page. */
const CONNECT_LOOK_MS = 3_000;

export interface ChatModels {
  menu: ChatModelMenu | undefined;
  /** The menu could not be read, and there is no earlier one. */
  failed: boolean;
  /** Reads the menu of this chat again, and that of a new one. */
  refresh: () => Promise<void>;
  /** Shows the choice at once and saves it: for this chat, or (`forNewChat`) for this person's next new chats. A refusal is thrown. */
  choose: (choice: ChatModelChoice, options?: { forNewChat?: boolean }) => Promise<void>;
  /** A choice of this page that is on its way: a message waits for it, so it goes to the new model. */
  settled: () => Promise<void>;
  /** The choice that a first message gives its chat; undefined when the chat follows the workspace. */
  forNewChat: () => Promise<ChatModelChoice | undefined>;
  /** The chat that a first message made starts with what the new chat showed. */
  adopt: (sessionId: string) => void;
}

/** What the model button shows for this chat (null: a new one). `changedAt`: goes up when any page changed the model of the chat. */
export function useChatModels(
  sessionId: string | null,
  { changedAt = 0, connecting = false }: { changedAt?: number; connecting?: boolean } = {},
): ChatModels {
  const queryClient = useQueryClient();
  /** The choices of this page that are on their way. */
  const going = useRef<Promise<unknown>>(Promise.resolve());
  const { data: menu, isLoadingError } = useQuery({
    queryKey: keyOf(sessionId),
    // A read beside a save could come back with the choice of before it.
    queryFn: async () => {
      await going.current;
      return readChatModels(sessionId);
    },
    retry: 1,
    refetchInterval: connecting ? CONNECT_LOOK_MS : false,
  });
  const refresh = useCallback(() => queryClient.invalidateQueries({ queryKey: CHAT_MODELS_KEY }), [queryClient]);
  const seen = useRef({ sessionId, changedAt });
  useEffect(() => {
    const before = seen.current;
    seen.current = { sessionId, changedAt };
    // The first answer of a chat that opens is of now.
    if (before.sessionId === sessionId && before.changedAt !== changedAt) void refresh();
  }, [sessionId, changedAt, refresh]);

  const choose = async (choice: ChatModelChoice, { forNewChat = false } = {}) => {
    const target = forNewChat ? null : sessionId;
    const key = keyOf(target);
    // An answer that is on its way is of before this choice.
    void queryClient.cancelQueries({ queryKey: key });
    queryClient.setQueryData<ChatModelMenu>(key, (old) => old && { ...old, current: choice, chosen: true });
    // One after the other: the last press is the one that stays.
    const saving = going.current.then(() => chooseChatModel(target, choice));
    const over = saving.catch(() => undefined);
    going.current = over;
    try {
      const saved = await saving;
      if (going.current === over) queryClient.setQueryData(key, saved);
      if (target) {
        // The next new chat starts with it too. At once: a quick first message does not wait for the read.
        queryClient.setQueryData<ChatModelMenu>(keyOf(null), (old) => old && { ...old, current: choice, chosen: true });
        void queryClient.invalidateQueries({ queryKey: keyOf(null) });
      }
    } catch (error) {
      void refresh();
      throw error;
    }
  };
  return {
    menu,
    failed: isLoadingError,
    refresh,
    choose,
    settled: async () => void (await going.current),
    forNewChat: async () => {
      await going.current;
      // A message that is quicker than the button waits for its answer: the chat would start on another model than the button then shows.
      const shown = await queryClient
        .ensureQueryData({ queryKey: keyOf(null), queryFn: () => readChatModels(null) })
        .catch(() => undefined);
      return shown?.chosen && shown.current ? shown.current : undefined;
    },
    adopt: (created) => {
      const shown = queryClient.getQueryData<ChatModelMenu>(keyOf(null));
      if (shown) queryClient.setQueryData(keyOf(created), shown);
    },
  };
}
