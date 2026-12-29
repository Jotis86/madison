// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChatModelMenu } from '@madison/core/madison/providers/chat-models';

import { ModelButton, type ModelButtonProps } from './ModelButton';

afterEach(cleanup);

const MENU: ChatModelMenu = {
  groups: [
    { provider: 'claude', models: ['claude-opus-5-5', 'claude-sonnet-5-5'] },
    { provider: 'gemini', models: ['gemini-3.8-flash'] },
  ],
  current: { provider: 'claude', model: 'claude-opus-5-5' },
  chosen: false,
  defaults: {},
  connectable: ['codex'],
};

function show(props: Partial<ModelButtonProps> = {}) {
  const asked = { onChoose: vi.fn(), onNeedModel: vi.fn(), onConnect: vi.fn(), onRetry: vi.fn() };
  function Held() {
    const [open, setOpen] = useState(false);
    return (
      <ModelButton menu={MENU} failed={false} answered={null} inChat={false} open={open} onOpenChange={setOpen} {...asked} {...props} />
    );
  }
  render(<Held />);
  return { ...asked, user: userEvent.setup() };
}
const button = () => screen.getByRole('button');
const rows = () => screen.getAllByRole('menuitemcheckbox').map((row) => [row.textContent, row.getAttribute('aria-checked')]);

describe('the model button', () => {
  it('names the model, and changes it with two presses', async () => {
    const { user, onChoose } = show();
    expect(button().getAttribute('aria-label')).toBe('Model: Opus 5.5');
    await user.click(button());
    expect(rows()).toEqual([
      ['Opus 5.5', 'true'],
      ['Sonnet 5.5', 'false'],
      ['Gemini 3.8 Flash', 'false'],
    ]);
    expect(within(screen.getByRole('group', { name: 'Gemini' })).getAllByRole('menuitemcheckbox')).toHaveLength(1);
    expect(screen.queryByText('In a new chat')).toBeNull();
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Gemini 3.8 Flash' }));
    expect(onChoose).toHaveBeenCalledExactlyOnceWith({ provider: 'gemini', model: 'gemini-3.8-flash' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('changes nothing for the model in use', async () => {
    const { user, onChoose } = show();
    await user.click(button());
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Opus 5.5' }));
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('says before the press that a model of another provider starts a new chat', async () => {
    const { user } = show({ inChat: true });
    await user.click(button());
    const all = screen.getByRole('menu').textContent ?? '';
    expect(all.indexOf('Sonnet 5.5')).toBeLessThan(all.indexOf('In a new chat'));
    expect(all.indexOf('In a new chat')).toBeLessThan(all.indexOf('Gemini 3.8 Flash'));
  });

  it('has only the provider of a chat that no new one can come after', async () => {
    const { user } = show({ inChat: true, keepsProvider: true });
    await user.click(button());
    expect(rows().map(([name]) => name)).toEqual(['Opus 5.5', 'Sonnet 5.5']);
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('names the default by its model as soon as Madison knows it, and by its provider before that', async () => {
    const menu = {
      ...MENU,
      groups: [{ provider: 'claude' as const, models: [null, 'claude-opus-5-5', 'claude-sonnet-5-5'] }],
      current: { provider: 'claude' as const, model: null },
    };
    const { user } = show({ menu });
    expect(button().getAttribute('aria-label')).toBe('Model: Claude');
    await user.click(button());
    expect(rows()).toEqual([
      ['Default', 'true'],
      ['Opus 5.5', 'false'],
      ['Sonnet 5.5', 'false'],
    ]);
    cleanup();
    const inChat = show({ menu, inChat: true, answered: 'claude-sonnet-5-5-20261001' });
    expect(button().getAttribute('aria-label')).toBe('Model: Sonnet 5.5');
    await inChat.user.click(button());
    expect(rows()).toEqual([
      ['Default (Sonnet 5.5)', 'true'],
      ['Opus 5.5', 'false'],
      ['Sonnet 5.5', 'false'],
    ]);
    cleanup();
    // A new chat, before any answer.
    const known = show({ menu: { ...menu, defaults: { claude: 'claude-opus-5-5' } } });
    expect(button().getAttribute('aria-label')).toBe('Model: Opus 5.5');
    await known.user.click(button());
    expect(rows()[0]).toEqual(['Default (Opus 5.5)', 'true']);
  });

  it('connects another provider only where the person can', async () => {
    const owner = show();
    await owner.user.click(button());
    await owner.user.click(screen.getByRole('menuitem', { name: 'Connect another provider' }));
    expect(owner.onConnect).toHaveBeenCalledOnce();
    cleanup();
    const member = show({ menu: { ...MENU, connectable: [] } });
    await member.user.click(button());
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('asks for a model when no provider is connected', async () => {
    const { user, onNeedModel } = show({ menu: { ...MENU, groups: [], current: null } });
    expect(button().textContent).toBe('Choose a model');
    await user.click(button());
    expect(onNeedModel).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('is there while the menu loads, and offers another try when it did not load', async () => {
    const { user, onRetry } = show({ menu: undefined, failed: true, inChat: true, answered: 'claude-opus-5-5' });
    expect(button().getAttribute('aria-label')).toBe('Model: Opus 5.5');
    await user.click(button());
    await user.click(screen.getByRole('menuitem', { name: /Try again/ }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('of a member who uses the model of the workspace: its name, and nothing to press', () => {
    const current = { provider: 'gemini', model: null } as const;
    const groups = [{ provider: 'gemini' as const, models: [null] }];
    show({ menu: { ...MENU, groups, current, defaults: { gemini: 'gemini-3.8-flash' }, connectable: [], locked: true } });
    expect(screen.getByRole('group', { name: 'Model: Gemini 3.8 Flash' }).textContent).toBe('Gemini 3.8 Flash');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
