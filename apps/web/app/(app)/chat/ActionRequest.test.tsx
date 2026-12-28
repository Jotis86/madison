// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RequestCard } from './RequestCard';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CARDS = [
  {
    tool: 'edit_alert',
    of: (id: string) => ({ alertId: id, action: 'clear' }),
    at: (id: string) => `/api/alerts/${id}`,
    says: /could not load this alert/,
  },
  {
    tool: 'delete_alert',
    of: (id: string) => ({ alertId: id }),
    at: (id: string) => `/api/alerts/${id}`,
    says: /could not load this alert/,
  },
  {
    tool: 'delete_chat',
    of: (id: string) => ({ sessionId: id }),
    at: (id: string) => `/api/chat/sessions/${id}?limit=1`,
    says: /could not load this chat/,
  },
];

/** The addresses that a card reads, as the browser sends them. */
async function readsOf({ tool, of, says }: (typeof CARDS)[number], id: string): Promise<string[]> {
  const read: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (address: string) => {
      const { pathname, search } = new URL(address, 'https://m.example');
      read.push(pathname + search);
      return Response.json({ error: 'No' }, { status: 404 });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RequestCard
        askedBy="mia@example.com"
        request={{ requestId: 'r1', kind: 'permission', toolUseId: 'toolu_1', toolName: `mcp__madison__${tool}`, input: of(id) }}
        outcome={null}
        pending={false}
        onRespond={() => {}}
      />
    </QueryClientProvider>,
  );
  await screen.findByText(says);
  cleanup();
  return read;
}

it.each(CARDS)('reads what $tool names at the address of its id, and keeps an odd id one part of the address', async (card) => {
  const id = '65f0000000000000000000ef';
  expect(await readsOf(card, id)).toEqual([card.at(id)]);
  for (const odd of ['../brain/export', 'x?limit=9', 'x#y', 'a/b'])
    expect(await readsOf(card, odd)).toEqual([card.at(encodeURIComponent(odd))]);
});
