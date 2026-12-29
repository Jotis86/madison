'use client';

import { type FormEvent, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type { ModelProvider } from '@madison/core/madison/providers/providers';
import { CLOUD_PROVIDERS, type CloudProvider } from '@madison/core/madison/setup/cloud-keys-contract';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { DrawerBody, DrawerFooter, DrawerShell } from '@/components/ui/drawer-shell';
import { Skeleton } from '@/components/ui/skeleton';
import { WaitProblem } from '@/components/ui/wait-status';
import { useWait } from '@/hooks/use-wait';

import { ClaudeSignInRow } from '../claude-login/ClaudeSignIn';
import { SETUP_KEY, useSetup } from '../setup/use-setup';
import { DeviceSignIn } from './DeviceSignIn';
import { MODEL_KEY, type ModelStatus, useModelStatus } from './model-api';
import { ModelKeyFields, ProviderTiles, takeModelKey, useModelKey } from './ModelKeyFields';
import { OpenRouterLogin } from './OpenRouterLogin';
import { ProviderKeyField } from './ProviderKeyField';
import { SubscriptionWay } from './SubscriptionWay';

interface Fields<Provider extends ModelProvider = ModelProvider> {
  providers: readonly Provider[];
  provider: Provider;
  onProvider: (provider: Provider) => void;
  /** Something was saved: the page reads again which providers are connected. */
  onSaved: () => Promise<void>;
}

/** A hosted workspace: the key of the provider, and nothing else. */
function HostedFields({ providers, provider, onProvider, onSaved }: Fields<CloudProvider>) {
  const { waiting, problem, run } = useWait();
  const { save } = useModelKey({ enabled: true, only: provider });
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const key = takeModelKey(event.currentTarget);
    void run(async () => {
      await save(key);
      await onSaved();
    }, 'The key is not saved. Try again.');
  };
  return (
    <>
      <DrawerBody>
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        <form id="connect-form" onSubmit={onSubmit}>
          <ModelKeyFields provider={provider} providers={providers} onProvider={onProvider} disabled={waiting} />
        </form>
      </DrawerBody>
      <DrawerFooter>
        <Button type="submit" form="connect-form" loading={waiting}>
          {waiting ? 'Saving…' : 'Save'}
        </Button>
      </DrawerFooter>
    </>
  );
}

/** A self-hosted Madison: the key or the sign-in of the provider. What the workspace runs on stays. */
function OwnFields({ providers, provider, onProvider, onSaved }: Fields) {
  const queryClient = useQueryClient();
  const { data: model, isLoadingError, refetch } = useModelStatus();
  const { data: setup } = useSetup();
  const show = (next: ModelStatus) => {
    queryClient.setQueryData(MODEL_KEY, next);
    void onSaved();
  };
  const loading = <Skeleton className="h-24 w-full" aria-label="Loading the provider" />;
  return (
    <DrawerBody>
      <div className="space-y-5">
        <ProviderTiles provider={provider} providers={providers} onProvider={onProvider} />
        {provider === 'claude' ? (
          setup?.claude ? (
            <ClaudeSignInRow
              login={setup.claude}
              follow={setup.claude.state === 'needed'}
              onSignedIn={async () => {
                await queryClient.invalidateQueries({ queryKey: SETUP_KEY });
                await onSaved();
              }}
            />
          ) : (
            loading
          )
        ) : isLoadingError ? (
          <WaitProblem onRetry={() => void refetch()}>The provider cannot be read now.</WaitProblem>
        ) : !model ? (
          loading
        ) : provider === 'gemini' ? (
          <ProviderKeyField name="gemini" status={model.keys.gemini} inSettings={false} onChange={show} />
        ) : provider === 'openrouter' ? (
          model.openRouter ? (
            <OpenRouterLogin status={model.openRouter} inSettings={false} onChange={show} />
          ) : null
        ) : (
          <>
            <ProviderKeyField name="openai" status={model.keys.openai} inSettings={false} onChange={show} />
            <SubscriptionWay label="Use your ChatGPT subscription">
              <DeviceSignIn model={model} onChange={show} />
            </SubscriptionWay>
          </>
        )}
      </div>
    </DrawerBody>
  );
}

function Content({ cloud, providers, onSaved, onClose }: ConnectProps) {
  const [picked, setPicked] = useState(providers[0]);
  const provider = picked ?? providers[0];
  // A provider that is connected is not in the list any more, also when that happened on another page.
  const connected = provider === undefined || !providers.includes(provider);
  useEffect(() => {
    if (connected) onClose();
  }, [connected, onClose]);
  if (connected) return null;
  const fields = { onProvider: setPicked, onSaved };
  if (!cloud) return <OwnFields {...fields} providers={providers} provider={provider} />;
  // A hosted workspace has no OpenRouter.
  const hosted = CLOUD_PROVIDERS.filter((id) => providers.includes(id));
  const shown = hosted.find((id) => id === provider);
  return shown ? <HostedFields {...fields} providers={hosted} provider={shown} /> : null;
}

interface ConnectProps {
  cloud: boolean;
  /** The ones that are not connected yet. */
  providers: readonly ModelProvider[];
  onSaved: () => Promise<void>;
  onClose: () => void;
}

/** The side panel that connects one more provider for the chats. The model of the workspace stays: Settings changes that one. */
export function ConnectProvider({ open, ...props }: ConnectProps & { open: boolean }) {
  return (
    <DrawerShell
      open={open}
      onOpenChange={(next) => {
        if (!next) props.onClose();
      }}
      title="Connect a provider"
    >
      {open ? <Content {...props} /> : null}
    </DrawerShell>
  );
}
