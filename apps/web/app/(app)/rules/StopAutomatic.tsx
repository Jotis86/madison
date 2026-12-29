'use client';

import type { StoppedRules } from '@madison/core/madison/user-rules/contract';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/sonner';
import { ErrorMark } from '@/components/ui/marks';
import { withUnseenShown } from '@/libs/unseen-signs';
import { MADISON_QUERY_KEY } from '../paged-list';
import { RULES_ON_KEY } from '../settings/cloud-keys-api';
import { stopAutomaticRules } from './rules-api';

/** The key of a stop, from each page that has one. */
const STOP_KEY = [...MADISON_QUERY_KEY, 'stop-automatic-rules'];
/** Whether a stop runs. A disconnect in that time would end it, and hide the names of the rules that are still on. */
export const useStopsRules = () => useIsMutating({ mutationKey: STOP_KEY }) > 0;

export const rulesWord = (count: number) => (count === 1 ? '1 automatic rule' : `${count} automatic rules`);

export const canStillBeOn = ({ failed, unsure }: StoppedRules) => failed.length > 0 || unsure !== null;

type Left = StoppedRules & { error?: string };

/**
 * The answer of a stop after which rules can still be on. A long list of names scrolls, so that the buttons under it stay on the screen.
 * `error`: a new try got no answer. Then only that is true now, with the names of the rules that can still be on. `turnsOff`: under a
 * choice that says "Turn them off", in place of "pause".
 */
export const WhatIsLeft = ({ stopped, failed, unsure, error, turnsOff = false }: Left & { turnsOff?: boolean }) => (
  <>
    {(error
      ? [error, failed.length > 0 ? `These rules${unsure ? ', and maybe others,' : ''} can still change your ads:` : null]
      : [
          stopped.length > 0 ? `${turnsOff ? 'Turned off' : 'Paused'} ${rulesWord(stopped.length)}.` : null,
          unsure,
          failed.length > 0
            ? `These rules can still change your ads. Try again, or ${turnsOff ? 'turn them off' : 'pause them'} in Zernio:`
            : `Try again, or ${turnsOff ? 'turn your rules off' : 'pause your rules'} in Zernio.`,
        ]
    )
      .filter(Boolean)
      .join(' ')}
    {failed.length > 0 ? (
      <span className="mt-2 block max-h-48 overflow-y-auto text-foreground [overflow-wrap:anywhere]">
        {failed.map((name, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- two rules can have the same name
          <span key={index} className="block">
            {withUnseenShown(name)}
          </span>
        ))}
      </span>
    ) : null}
  </>
);

/** A stop, and what is left after its last try: null when no rule can be on. It stays on the screen until a new try has its answer. */
export function useStop({ onStopped, refresh }: { onStopped?: (stopped: string[]) => void; refresh?: () => Promise<unknown> } = {}) {
  const client = useQueryClient();
  const [left, setLeft] = useState<Left | null>(null);
  const stop = useMutation({
    mutationKey: STOP_KEY,
    mutationFn: stopAutomaticRules,
    onSuccess: (answer) => {
      const more = canStillBeOn(answer);
      setLeft(more ? answer : null);
      if (!more) onStopped?.(answer.stopped);
    },
    onError: ({ message }) => setLeft((last) => ({ stopped: [], failed: [], unsure: null, ...last, error: message })),
    // Not waited for: a slow list or count must not hold back an error or the next try.
    onSettled: () => {
      void refresh?.();
      void client.invalidateQueries({ queryKey: RULES_ON_KEY });
    },
  });
  return { stop, left, forget: () => setLeft(null) };
}

/**
 * The one switch that pauses every rule that changes ads without asking. `needed`: there is one, or there can be one that Madison could not
 * read. An open question stays without it: the list is read again after a stop, and rules can still be on.
 */
export function StopAutomatic({ needed, refresh }: { needed: boolean; refresh: () => Promise<unknown> }) {
  const [asking, setAsking] = useState(false);
  const { stop, left, forget } = useStop({
    refresh,
    onStopped: (stopped) => {
      setAsking(false);
      toast.success(stopped.length === 0 ? 'Madison found no automatic rule that was on' : `Paused ${rulesWord(stopped.length)}`);
    },
  });
  return (
    <>
      {needed || asking ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            forget();
            setAsking(true);
          }}
        >
          Stop all automatic rules
        </Button>
      ) : null}
      <ConfirmDialog
        open={asking}
        onOpenChange={(open) => {
          if (!open && !stop.isPending) setAsking(false);
        }}
        title={left ? 'Automatic rules can still be on' : 'Stop all automatic rules?'}
        description={
          <>
            {left ? (
              <span role="alert" className="block text-foreground">
                <ErrorMark />
                <WhatIsLeft {...left} />
              </span>
            ) : (
              'Pauses every rule that changes ads without asking. Post automations and rules that ask first or only alert stay on.'
            )}
          </>
        }
        confirmLabel={left ? 'Try again' : 'Stop them all'}
        cancelLabel={left ? 'Close' : 'Cancel'}
        loading={stop.isPending}
        onConfirm={() => stop.mutate()}
      />
    </>
  );
}
