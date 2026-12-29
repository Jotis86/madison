'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type { EarlierData as EarlierDataState, SetupAnswer } from '@madison/core/madison';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Card } from '@/components/ui/card';

import { postJson } from '../paged-list';
import { EARLIER_DATA_API, FreshConfirm } from './FreshConfirm';
import { SetupStep } from './SetupStep';
import { SETUP_KEY, useSetup } from './use-setup';

/** The command that starts fresh when setup does not wait any more. It asks the same confirm, in the terminal. */
const FRESH_COMMAND = 'scripts/setup --fresh';

/**
 * The data of an earlier Madison that setup found and kept, on the first page and over the app: keep it (the default: nothing to
 * do) or start fresh. Only `scripts/setup`, which waits in the terminal, deletes it; when it does not wait any more, the page says
 * so and shows the command. `guided`: on the first-run page, where a kept choice stays as a done row.
 */
export function EarlierData({ earlierData, guided = false }: { earlierData: NonNullable<SetupAnswer['earlierData']>; guided?: boolean }) {
  const queryClient = useQueryClient();
  const [asksFresh, setAsksFresh] = useState(false);
  const [keeping, setKeeping] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { choice, setupWaits } = earlierData;

  const show = (state: EarlierDataState | null) =>
    queryClient.setQueryData<SetupAnswer>(SETUP_KEY, (old) => (old ? { ...old, earlierData: state } : old));

  async function keep() {
    setKeeping(true);
    setProblem(null);
    try {
      show((await postJson<{ earlierData: EarlierDataState | null }>(EARLIER_DATA_API, { choice: 'keep' })).earlierData);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Try again.');
    } finally {
      setKeeping(false);
    }
  }

  if (choice === 'keep') {
    return guided ? <SetupStep title="Earlier data" state="done" line="Kept: the chats and reports of your earlier Madison." /> : null;
  }

  if (choice === 'fresh') {
    return (
      <Card padding="md" role="group" aria-label="Earlier data">
        <h2 className="type-section-title">Starting fresh</h2>
        <p role="status" className="mt-1 text-sm text-muted-foreground">
          The set-up in your terminal deletes the earlier data now, and starts Madison again, empty. In a minute or two, reload this page
          and log in again.
        </p>
        <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </Card>
    );
  }

  return (
    <Card padding="md" role="group" aria-label="Earlier data">
      <div className="space-y-3">
        <div>
          <h2 className="type-section-title">Data of your earlier Madison</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Madison found the data of an earlier Madison on this computer, and kept it: its chats, reports and rules are here.
          </p>
        </div>
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        {!setupWaits ? (
          <div className="space-y-2 text-sm">
            <p className="text-foreground">
              It stays. To start fresh instead, run this in a terminal, in the folder of Madison. It says what it deletes and asks you to
              confirm:
            </p>
            <code className="block w-fit max-w-full overflow-x-auto rounded-sm bg-muted px-2 py-1 font-mono text-xs">{FRESH_COMMAND}</code>
            <Button type="button" size="sm" variant="outline" disabled={keeping} onClick={() => void keep()}>
              {keeping ? 'Saving…' : 'OK, keep it'}
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={keeping} onClick={() => void keep()}>
              {keeping ? 'Saving…' : 'Keep it'}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={keeping} onClick={() => setAsksFresh(true)}>
              Start fresh
            </Button>
          </div>
        )}
        {/* An open window stays when setup stops waiting: it can have the names of the rules that are still on. */}
        <FreshConfirm
          open={asksFresh}
          setupWaits={setupWaits}
          onOpenChange={setAsksFresh}
          onDone={(state) => {
            setAsksFresh(false);
            show(state);
          }}
        />
      </div>
    </Card>
  );
}

/** Over the open app (a Madison that was set up before): the same card, until the person chose to keep it. */
export function EarlierDataOverApp() {
  const { data: setup } = useSetup();
  if (!setup?.earlierData || setup.earlierData.choice === 'keep') return null;
  return (
    <div className="mb-3">
      <EarlierData earlierData={setup.earlierData} />
    </div>
  );
}
