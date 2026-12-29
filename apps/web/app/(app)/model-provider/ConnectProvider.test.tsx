// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModelProvider } from '@madison/core/madison/providers/providers';

const h = vi.hoisted(() => ({ saveCloudKey: vi.fn(), saveCloudModel: vi.fn(), saveProviderKey: vi.fn(), status: undefined as unknown }));
vi.mock('../settings/cloud-keys-api', () => ({
  CLOUD_KEYS_KEY: ['keys'],
  useCloudKeys: () => ({ data: { canChange: true, model: { provider: 'claude', model: null }, keys: {} } }),
  saveCloudKey: h.saveCloudKey,
  saveCloudModel: h.saveCloudModel,
}));
vi.mock('../setup/use-setup', () => ({ SETUP_KEY: ['setup'], useSetup: () => ({ data: undefined }) }));
vi.mock('./model-api', async (original) => ({
  ...(await original<typeof import('./model-api')>()),
  useModelStatus: () => ({ data: h.status }),
  saveProviderKey: h.saveProviderKey,
}));

import { ConnectProvider } from './ConnectProvider';

const KEY = 'AIzaFake'.padEnd(39, 'x');
const onClose = vi.fn();
const show = (cloud: boolean, providers: ModelProvider[], onSaved = vi.fn(async () => {})) => {
  const client = new QueryClient();
  const panel = (left: ModelProvider[]) => (
    <QueryClientProvider client={client}>
      <ConnectProvider open cloud={cloud} providers={left} onSaved={onSaved} onClose={onClose} />
    </QueryClientProvider>
  );
  const { rerender } = render(panel(providers));
  return { user: userEvent.setup(), onSaved, connected: (left: ModelProvider[]) => rerender(panel(left)) };
};

beforeEach(() => {
  vi.clearAllMocks();
  h.saveCloudKey.mockResolvedValue({ keys: {}, checked: true });
  const status = { source: 'none', last4: null, canStore: true };
  h.status = { choice: { provider: 'claude', model: null, endpointUrl: null }, keys: { openai: status, gemini: status, endpoint: status } };
  h.saveProviderKey.mockResolvedValue({ model: h.status, checked: true });
});
afterEach(cleanup);

describe('ConnectProvider', () => {
  it('saves the key of a hosted workspace, and leaves its model', async () => {
    const { user, onSaved, connected } = show(true, ['codex', 'gemini']);
    expect(screen.getAllByRole('radio').map((one) => (one as HTMLInputElement).value)).toEqual(['codex', 'gemini']);
    await user.click(screen.getByRole('radio', { name: 'Gemini' }));
    await user.type(screen.getByLabelText('Gemini API key', { selector: 'input' }), KEY);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(h.saveCloudKey).toHaveBeenCalledExactlyOnceWith('gemini', KEY);
    expect(h.saveCloudModel).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    connected(['codex']);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('saves the key of a self-hosted Madison without choosing the provider', async () => {
    const { user, onSaved } = show(false, ['gemini']);
    await user.type(screen.getByLabelText('Gemini API key', { selector: 'input' }), KEY);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(h.saveProviderKey).toHaveBeenCalledExactlyOnceWith('gemini', KEY);
  });
});
