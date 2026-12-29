'use client';

import type { ChatModelChoice, ChatModelGroup, ChatModelMenu } from '@madison/core/madison/providers/chat-models';
import { modelName } from '@madison/core/madison/providers/chat-models';
import { PROVIDER_LABELS } from '@madison/core/madison/providers/providers';

import { PromptInputButton } from '@/components/ai-elements/prompt-input';
import { ProviderLogo } from '@/components/shell/AgentLogo';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ChevronDown, Plus } from '@/components/ui/icons';

export interface ModelButtonProps {
  menu: ChatModelMenu | undefined;
  /** The menu could not be read. */
  failed: boolean;
  /** The model that answered last in this chat, as the service named it. */
  answered: string | null;
  /** The chat is there already: a model of another provider starts a new one. */
  inChat: boolean;
  /** Only the provider that the chat has: no new chat can start from here. */
  keepsProvider?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChoose: (choice: ChatModelChoice) => void;
  /** No provider is connected: the press asks for a model. */
  onNeedModel: () => void;
  onConnect: () => void;
  onRetry: () => void;
}

/** The model of the chat, always in the row of the message box, and the menu to change it. */
export function ModelButton({
  menu,
  failed,
  answered,
  inChat,
  keepsProvider = false,
  open,
  onOpenChange,
  onChoose,
  onNeedModel,
  onConnect,
  onRetry,
}: ModelButtonProps) {
  const current = menu?.current ?? null;
  // Which model the provider's default is, only the service knows: from its start, or from the first answer of the chat.
  const defaultOf = (provider: ChatModelGroup['provider']) =>
    (inChat && provider === current?.provider && current.model === null ? answered : null) ?? menu?.defaults[provider] ?? null;
  const byDefault = current ? defaultOf(current.provider) : null;
  const shown = current ? (current.model ?? byDefault) : menu ? null : answered;
  const name = shown ? modelName(shown) : current ? PROVIDER_LABELS[current.provider] : menu ? 'Choose a model' : 'Model';
  const label = shown || current ? `Model: ${name}` : name;
  // The person uses the workspace's model: its name, and nothing to open.
  const fixed = menu?.locked === true && current !== null;
  const face = (
    <>
      {current ? <ProviderLogo provider={current.provider} /> : null}
      <span className="max-w-44 truncate @max-[46rem]:max-w-32 @max-[40rem]:max-w-28">{name}</span>
      {fixed ? null : <ChevronDown aria-hidden className="size-3 opacity-60" />}
    </>
  );
  if (fixed)
    return (
      <span
        role="group"
        aria-label={label}
        className="flex h-8 items-center gap-1.5 px-2.5 text-sm look-v2:h-(--size-control-sm) look-v2:px-2"
      >
        {face}
      </span>
    );
  // `size`: the button takes one child, as `face` is, for an icon alone, and then has no room for the name.
  if (menu && menu.groups.length === 0)
    return (
      <PromptInputButton size="sm" aria-label={label} onClick={onNeedModel}>
        {face}
      </PromptInputButton>
    );

  const own = menu?.groups.filter(({ provider }) => !inChat || provider === current?.provider) ?? [];
  const others = inChat && !keepsProvider ? (menu?.groups.filter(({ provider }) => provider !== current?.provider) ?? []) : [];
  const group = ({ provider, models }: ChatModelGroup) => {
    const usual = defaultOf(provider);
    return (
      <DropdownMenuGroup key={provider} aria-label={PROVIDER_LABELS[provider]}>
        <DropdownMenuLabel className="flex items-center gap-2">
          <ProviderLogo provider={provider} />
          {PROVIDER_LABELS[provider]}
        </DropdownMenuLabel>
        {models.map((model) => {
          const checked = provider === current?.provider && model === current.model;
          return (
            <DropdownMenuCheckboxItem
              key={model ?? ''}
              checked={checked}
              onSelect={() => {
                if (!checked) onChoose({ provider, model });
              }}
            >
              {model ? modelName(model) : usual ? `Default (${modelName(usual)})` : 'Default'}
            </DropdownMenuCheckboxItem>
          );
        })}
      </DropdownMenuGroup>
    );
  };
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <PromptInputButton size="sm" aria-label={label}>
          {face}
        </PromptInputButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        collisionPadding={8}
        className="max-h-(--radix-dropdown-menu-content-available-height) min-w-56 overflow-y-auto"
      >
        {menu ? null : failed ? (
          <DropdownMenuItem onSelect={onRetry}>The models did not load. Try again</DropdownMenuItem>
        ) : (
          <DropdownMenuItem disabled>Loading…</DropdownMenuItem>
        )}
        {own.map(group)}
        {others.length > 0 ? (
          <>
            {own.length > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel>In a new chat</DropdownMenuLabel>
            {others.map(group)}
          </>
        ) : null}
        {menu && menu.connectable.length > 0 && !keepsProvider ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onConnect}>
              <Plus aria-hidden />
              Connect another provider
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
