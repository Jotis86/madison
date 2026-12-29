'use client';

import { useState } from 'react';

import { ProviderLogo } from '@/components/shell/AgentLogo';
import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { useWait } from '@/hooks/use-wait';
import { useBackFromZernio } from '@/libs/auth/start-zernio-login';

import { type ModelStatus, startOpenRouterSignIn } from './model-api';
import { ProviderKeyField } from './ProviderKeyField';

/**
 * The two ways to a key of OpenRouter: the sign-in at OpenRouter, which makes one, or a key that the person pastes. With a key that works
 * only its field shows. `refused`: OpenRouter does not take the key in use.
 */
export function OpenRouterLogin({
  status: { key },
  inSettings,
  refused = false,
  titled = true,
  onChange,
}: {
  status: NonNullable<ModelStatus['openRouter']>;
  inSettings: boolean;
  refused?: boolean;
  /** Off where the row around it names the key and says its state. */
  titled?: boolean;
  onChange: (model: ModelStatus) => void;
}) {
  const { waiting, problem, run } = useWait();
  // The button stays busy until the browser leaves this page. It can come back from the cache of the browser.
  const [leaving, setLeaving] = useState(false);
  useBackFromZernio(() => setLeaving(false));
  const signIn = () =>
    void run(async () => {
      const url = await startOpenRouterSignIn(`${window.location.pathname}${window.location.search}`);
      setLeaving(true);
      window.location.assign(url);
    }, 'The sign-in did not start. Try again.');
  const signsIn = !inSettings && key.canStore && (key.source !== 'stored' || refused);
  return (
    <div className="flex flex-wrap items-center gap-2 [&>[role=group]]:basis-full">
      {problem ? (
        <Callout tone="danger" className="basis-full">
          {problem}
        </Callout>
      ) : null}
      {signsIn ? (
        <Button type="button" size="sm" loading={waiting || leaving} onClick={signIn}>
          <ProviderLogo provider="openrouter" className="text-current" />
          {refused ? 'Sign in again' : 'Sign in with OpenRouter'}
        </Button>
      ) : null}
      <ProviderKeyField
        name="openrouter"
        status={key}
        inSettings={inSettings}
        otherLogin={signsIn}
        marked={!refused}
        titled={titled}
        onChange={onChange}
      />
    </div>
  );
}
