// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ModelProviderPanel } from './ModelProviderPanel';

const API = '/api/setup/model';
const none = { source: 'none', last4: null, canStore: true };
const stored = { ...none, source: 'stored', last4: 'wxyz' };
const GLM = 'z-ai/glm-5.4';
type Test = { model: string; state: string; reason: string | null; runs: string | null };
const testOf = (state: string, over: Partial<Test> = {}): Test => ({ model: GLM, state, reason: null, runs: null, ...over });

const statusOf = ({
  provider = 'openrouter',
  running = 'claude',
  key = stored,
  test = null,
  ...over
}: { provider?: string; running?: string; key?: object; test?: Test | null } & Record<string, unknown> = {}) => ({
  choice: { provider, model: provider === 'openrouter' ? GLM : null, endpointUrl: null },
  stored: true,
  canStore: true,
  keys: { openai: none, gemini: none, endpoint: none },
  openRouter: { key, sendsNoKey: null, test },
  agent: {
    chosen: provider,
    chosenFrom: 'app',
    running,
    available: ['claude', 'codex', 'gemini', 'openrouter'],
    model: null,
    modelFrom: null,
    keysInSettings: { openai: false, gemini: false, endpoint: false, openrouter: false },
    canSwitch: true,
    starting: null,
    startFailed: null,
  },
  codexLogin: 'none',
  lastCall: {},
  setup: 'docker',
  ...over,
});

let status: object;
const asked: { url: string; method: string; body: unknown }[] = [];
const assign = vi.fn();
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ModelProviderPanel />
    </QueryClientProvider>,
  );

beforeEach(() => {
  // What jsdom does not have, and an open list asks for.
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  asked.length = 0;
  assign.mockReset();
  vi.stubGlobal('location', { ...window.location, pathname: '/setup', search: '?step=brain', assign });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method && init.method !== 'GET')
        asked.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(String(init.body)) : null });
      if (String(url).endsWith('/sign-in')) return Response.json({ url: 'https://openrouter.ai/auth?x=1' });
      return Response.json({ model: status, checked: true });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('OpenRouter in the panel of the model', () => {
  it('has a tile only where this Madison offers it', async () => {
    status = { ...statusOf({ provider: 'claude' }), openRouter: undefined };
    show();
    await screen.findByRole('radio', { name: 'Claude' });
    expect(screen.queryByRole('radio', { name: 'OpenRouter' })).toBeNull();
    cleanup();
    status = statusOf({ provider: 'claude' });
    show();
    fireEvent.click(await screen.findByRole('radio', { name: 'OpenRouter' }));
    await waitFor(() =>
      expect(asked).toEqual([{ url: API, method: 'PUT', body: { provider: 'openrouter', model: null, endpointUrl: null } }]),
    );
  });

  it('offers the sign-in first, and a key on request', async () => {
    status = statusOf({ key: none });
    show();
    const signIn = await screen.findByRole('button', { name: 'Sign in with OpenRouter' });
    expect(screen.queryByLabelText('OpenRouter API key', { selector: 'input' })).toBeNull();
    // Without a key nothing failed yet: no line says that OpenRouter does not run.
    expect(screen.queryByText(/does not run/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Use an OpenRouter API key' }));
    expect(screen.getByLabelText('OpenRouter API key', { selector: 'input' })).toBeTruthy();
    fireEvent.click(signIn);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://openrouter.ai/auth?x=1'));
    expect(asked).toEqual([{ url: `${API}/openrouter/sign-in`, method: 'POST', body: { page: '/setup?step=brain' } }]);
  });

  it('says what the test does, and what runs until then', async () => {
    status = statusOf({ test: testOf('running') });
    show();
    expect(await screen.findByText('Testing GLM 5.4… Claude runs until then.')).toBeTruthy();
    cleanup();
    status = statusOf({ running: 'openrouter', test: testOf('passed', { runs: GLM }) });
    show();
    expect(await screen.findByText('Ready')).toBeTruthy();
  });

  it('lets a model that did not pass read only, or leads to another one', async () => {
    status = statusOf({ test: testOf('failed') });
    show();
    expect(await screen.findByText(/cannot change ads: it did not pass the test/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use it to read only' }));
    await waitFor(() => expect(asked).toEqual([{ url: `${API}/openrouter`, method: 'POST', body: { action: 'read-only', model: GLM } }]));
    fireEvent.click(screen.getByRole('button', { name: 'Choose another model' }));
    const list = within(await screen.findByRole('listbox'));
    fireEvent.click(list.getByRole('option', { name: 'Kimi K3.2 Flash' }));
    await waitFor(() =>
      expect(asked.at(-1)).toEqual({
        url: API,
        method: 'PUT',
        body: { provider: 'openrouter', model: 'moonshotai/kimi-k3.2-flash', endpointUrl: null },
      }),
    );
  });

  it.each([
    ['credit', /refused the call for its credit/, 'Add credit', 'https://openrouter.ai/settings/credits'],
    ['limit', /reached its limit/, 'Open the key', 'https://openrouter.ai/settings/keys'],
    ['place', /refused this request/, 'Open OpenRouter', 'https://openrouter.ai/settings'],
  ])('a test that stopped for %s leads to the page of OpenRouter, and runs again after it', async (reason, words, label, href) => {
    status = statusOf({ test: testOf('stopped', { reason }) });
    show();
    expect(await screen.findByText(words)).toBeTruthy();
    const link = screen.getByRole('link', { name: label });
    expect(link.getAttribute('href')).toBe(href);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(asked).toEqual([]);
    fireEvent.click(link);
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(asked).toEqual([{ url: `${API}/openrouter`, method: 'POST', body: { action: 'test', model: GLM } }]));
  });

  it('asks to sign in again when OpenRouter refused the key', async () => {
    status = statusOf({ test: testOf('stopped', { reason: 'key' }) });
    show();
    expect(await screen.findByRole('button', { name: 'Sign in again' })).toBeTruthy();
    expect(screen.getByText(/OpenRouter refused your key/)).toBeTruthy();
  });

  it('takes another model by its id, and refuses the ones that Madison cannot work with', async () => {
    status = statusOf({ running: 'openrouter', test: testOf('passed', { runs: GLM }) });
    show();
    fireEvent.click(await screen.findByRole('combobox', { name: 'Model' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Other model…' }));
    const field = screen.getByLabelText('Model id');
    const send = (id: string) => {
      fireEvent.change(field, { target: { value: id } });
      fireEvent.submit(field.closest('form')!);
    };
    send('deepseek/deepseek-v4:free');
    expect(await screen.findByText(/cannot work with :free models/)).toBeTruthy();
    expect(asked).toEqual([]);
    send('deepseek/deepseek-v4');
    await waitFor(() =>
      expect(asked).toEqual([
        { url: API, method: 'PUT', body: { provider: 'openrouter', model: 'deepseek/deepseek-v4', endpointUrl: null } },
      ]),
    );
  });
});
