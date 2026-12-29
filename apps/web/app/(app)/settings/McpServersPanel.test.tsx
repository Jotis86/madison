// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { ConfirmProvider } from '@/components/ui/confirm-dialog';

import type { McpServerView } from './mcp-servers-api';
import { McpServersPanel } from './McpServersPanel';

const KEY = 'made-up-key-of-a-server';
const server = (more: Partial<McpServerView> = {}): McpServerView => ({
  id: '652f1c2e9b1e8a0012345678',
  name: 'numbers',
  host: 'numbers.example.com',
  enabled: true,
  hasKey: true,
  ownNetwork: false,
  tools: [
    { name: 'search', description: 'Finds a number', inputs: [{ name: 'q', text: 'The words to find' }], seen: 'seen-search', rule: 'ask' },
    { name: 'add', description: 'Adds a number', inputs: [], seen: 'seen-add', rule: 'ask' },
  ],
  checkedAt: '2026-12-29T10:00:00.000Z',
  problem: null,
  ...more,
});

const calls: { method: string; url: string; body?: unknown }[] = [];
let answer: (call: { method: string; url: string; body?: unknown }) => Response;
const refused = (message: string) => Response.json({ error: message, code: 'invalid_field_value' }, { status: 422 });
function serve(servers: McpServerView[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const call = { method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : undefined };
      if (call.method === 'GET') return Response.json({ servers });
      calls.push(call);
      return answer(call);
    }),
  );
}
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConfirmProvider>
        <McpServersPanel />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
const user = userEvent.setup({ pointerEventsCheck: 0 });
const press = async (name: string | RegExp) => user.click(await screen.findByRole('button', { name }));

beforeEach(() => {
  calls.length = 0;
  answer = () => Response.json({ server: server(), heard: true });
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the MCP servers panel', () => {
  it('adds a server, and then shows its tools, each on Ask', async () => {
    serve([]);
    show();
    await press('Add server');
    await user.type(await screen.findByLabelText('Name'), 'numbers');
    await user.type(screen.getByLabelText('Address'), 'https://numbers.example.com/mcp');
    await user.type(screen.getByLabelText('Key (optional)'), KEY);
    await press('Add header');
    await user.type(screen.getByLabelText('Header'), 'X-Team');
    await user.type(screen.getByLabelText('Value'), 'red');
    await press('Connect');
    expect(await screen.findByText('Finds a number')).toBeTruthy();
    expect(calls).toEqual([
      {
        method: 'POST',
        url: '/api/mcp-servers',
        body: { name: 'numbers', url: 'https://numbers.example.com/mcp', ownNetwork: false, key: KEY, headers: { 'X-Team': 'red' } },
      },
    ]);
    expect(screen.getByRole('combobox', { name: 'Rule of search' }).textContent).toBe('Ask');
    // A key that is kept shows as a check mark, and nothing of it is on the page.
    expect(within(screen.getByRole('region', { name: 'Key' })).getByLabelText('Saved')).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it('says why a server is not added, and keeps what was typed', async () => {
    serve([]);
    answer = () => refused('Madison cannot reach this address.');
    show();
    await press('Add server');
    await user.type(await screen.findByLabelText('Name'), 'numbers');
    await user.type(screen.getByLabelText('Address'), 'https://numbers.example.com/mcp');
    await press('Connect');
    expect((await screen.findByRole('alert')).textContent).toContain('Madison cannot reach this address.');
    expect(screen.getByLabelText<HTMLInputElement>('Address').value).toBe('https://numbers.example.com/mcp');
  });

  it('asks before a tool runs without a card, and not before a stricter rule', async () => {
    serve([server()]);
    answer = ({ body }) => {
      const { rules } = body as { rules: Record<string, 'ask' | 'allow' | 'off'> };
      return Response.json({
        server: server({ tools: server().tools.map((tool) => ({ ...tool, rule: rules[tool.name] ?? tool.rule })) }),
        heard: true,
      });
    };
    show();
    await press(/^numbers/);
    const pick = async (tool: string, rule: string) => {
      screen.getByRole('combobox', { name: `Rule of ${tool}` }).focus();
      await user.keyboard('{Enter}');
      await user.click(await screen.findByRole('option', { name: rule }));
    };
    await screen.findByText('Finds a number');
    await pick('add', 'Off');
    await waitFor(() => expect(calls).toHaveLength(1));
    await pick('search', 'Allow');
    expect(await screen.findByText('Allow search without a card?')).toBeTruthy();
    // The whole text of the tool, which the list cuts.
    const question = within(screen.getByRole('dialog', { name: 'Allow search without a card?' }));
    for (const text of ['Finds a number', 'q', 'The words to find']) expect(question.getByText(text)).toBeTruthy();
    expect(calls).toHaveLength(1);
    await press('Allow');
    await waitFor(() =>
      expect(calls.map(({ body }) => body)).toEqual([
        { rules: { add: 'off' }, seen: { add: 'seen-add' } },
        { rules: { search: 'allow' }, seen: { search: 'seen-search' } },
      ]),
    );
  });

  it('turns a server off, shows its problem, replaces its key and removes it', async () => {
    serve([server({ problem: 'The server did not answer in time. Try again.' })]);
    answer = ({ method }) =>
      method === 'DELETE' ? Response.json({ heard: true }) : Response.json({ server: server({ enabled: false }), heard: true });
    show();
    expect(await screen.findByText('The server did not answer in time. Try again.')).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: 'Use numbers' }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Use numbers' }).getAttribute('aria-checked')).toBe('false'));
    await press(/^numbers/);
    await press('Replace');
    await user.type(screen.getByLabelText('Key (optional)'), KEY);
    await press('Save');
    await press('Replace');
    await press('Cancel');
    await press('Remove server');
    await press('Remove');
    await waitFor(() => expect(screen.queryByText('numbers.example.com')).toBeNull());
    expect(calls.map(({ method, url, body }) => [method, url.replace('/api/mcp-servers/652f1c2e9b1e8a0012345678', ''), body])).toEqual([
      ['PATCH', '', { enabled: false }],
      ['PUT', '/key', { key: KEY, headers: {} }],
      ['DELETE', '', undefined],
    ]);
  });

  it('says that the agent did not hear of an Off or a Remove, until it does', async () => {
    let heard = false;
    serve([server()]);
    answer = ({ method, url }) =>
      Response.json(method === 'DELETE' || url.endsWith('/tell') ? { heard } : { server: server({ enabled: false }), heard });
    show();
    const notice = /agent did not hear of it/;
    await user.click(await screen.findByRole('switch', { name: 'Use numbers' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(notice);
    await press('Try again');
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/mcp-servers/tell' }));
    expect(screen.getByText(notice)).toBeTruthy();
    // The open drawer says it in place of the panel behind it, and the panel says it again when the server is gone.
    await press(/^numbers/);
    expect(await screen.findAllByText(notice)).toHaveLength(1);
    await press('Remove server');
    await press('Remove');
    await waitFor(() => expect(screen.queryByText('numbers.example.com')).toBeNull());
    expect(await screen.findByText(notice)).toBeTruthy();
    heard = true;
    await press('Try again');
    await waitFor(() => expect(screen.queryByText(notice)).toBeNull());
  });
});
