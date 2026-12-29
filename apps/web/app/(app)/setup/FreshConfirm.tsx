'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import type { EarlierData as EarlierDataState } from '@madison/core/madison';
import { asksAboutRules, type RulesBeforeDelete } from '@madison/core/madison/user-rules/contract';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorMark } from '@/components/ui/marks';
import { WaitStatus } from '@/components/ui/wait-status';

import { clearSetupSkip } from '@/libs/setup/setup-skip';

import { getJson, postJson } from '../paged-list';
import { canStillBeOn, rulesWord, useStop, WhatIsLeft } from '../rules/StopAutomatic';

export const EARLIER_DATA_API = '/api/setup/earlier-data';
/** The word that the person types to confirm. The server checks it too. */
const CONFIRM_WORD = 'delete';

/** What happens to the rules in Zernio that change ads without asking. `off` is first, and chosen, where Madison can do it. */
const WISHES = { off: 'Turn them off in Zernio too', keep: 'Keep them running' } as const;
type Wish = keyof typeof WISHES;
const NOT_WAITING = 'The set-up in your terminal does not wait any more, so nothing was deleted.';
const NO_ANSWER = 'Madison does not know which rules are off now. Try again, or turn them off in Zernio.';

/** What Madison says of the rules, or null while there is nothing to say. `found` null: Madison got no answer. */
function rulesText(found: RulesBeforeDelete | null): { text: string; problem: boolean } {
  if (found?.state !== 'read' || (found.automatic === 0 && !found.complete))
    return {
      text: `Madison cannot read ${found?.state === 'read' ? 'all ' : ''}your rules in Zernio. Rules that are on go on there, also the ones that change your ads without asking.`,
      problem: true,
    };
  const one = found.automatic === 1;
  return {
    text: [
      `${one ? '1 rule changes' : `${found.automatic} rules change`} your ads without asking. ${one ? 'It runs' : 'They run'} in Zernio, also without Madison.`,
      found.complete ? null : 'There can be more: Madison cannot read all your rules.',
      found.readOnly ? 'Madison’s key can only read, so Madison cannot turn them off.' : null,
    ]
      .filter(Boolean)
      .join(' '),
    problem: found.readOnly,
  };
}

/**
 * "Start fresh" asks in a modal: what goes, what happens to the rules in Zernio that change ads without asking (only when there are such
 * rules, or Madison cannot read them), the typed word, Cancel and Delete. Escape, Cancel and the X close it and delete nothing; focus
 * stays in it while it is open (the kit's dialog). The rules are turned off first: when one can still be on, nothing is deleted. The
 * server checks the word too, and reads the rules again.
 */
export function FreshConfirm({
  open,
  setupWaits,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  /** Only setup deletes. When it stops waiting under the open window, nothing more can start here. */
  setupWaits: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: (state: EarlierDataState | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [wish, setWish] = useState<Wish | null>(null);
  /** How many rules this window turned off. */
  const [turnedOff, setTurnedOff] = useState(0);
  const rules = useQuery({
    enabled: open,
    // Outside MADISON_QUERY_KEY: a refresh of Monitoring under the window must not change the question.
    queryKey: ['madison-rules-before-delete'],
    queryFn: () => getJson<RulesBeforeDelete>(EARLIER_DATA_API),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    // The question does not change under the hand of the person.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const { stop, left, forget } = useStop();
  /** A second press comes before the button is drawn as busy. */
  const runs = useRef(false);
  /** A person who left the page gets no delete after it. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const reading = rules.isFetching;
  const found = rules.error ? null : (rules.data ?? null);
  const settled = stop.isSuccess && !left;
  const asks = !reading && !settled && (found === null || asksAboutRules(found));
  const canTurnOff = found?.state === 'read' && found.automatic > 0 && !found.readOnly;
  const chosen: Wish | null = canTurnOff ? (wish ?? 'off') : wish === 'keep' ? 'keep' : null;

  async function startFresh() {
    if (asks && chosen === 'off') {
      // `left` says what went wrong.
      const answer = await stop.mutateAsync().catch(() => null);
      if (answer) setTurnedOff((count) => count + answer.stopped.length);
      if (!answer || canStillBeOn(answer) || !here.current) return;
    }
    try {
      const { earlierData } = await postJson<{ earlierData: EarlierDataState | null }>(EARLIER_DATA_API, {
        choice: 'fresh',
        confirm: CONFIRM_WORD,
        ...(asks && chosen === 'keep' ? { rules: 'keep' } : {}),
      });
      // The next sign-in is an empty Madison: its set-up shows again, also in this browser session.
      clearSetupSkip();
      onDone(earlierData);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Nothing was deleted. Try again.');
      // A rule can be on again.
      stop.reset();
      forget();
      readAgain();
    }
  }

  /** A new answer is a new question: a choice that was made about the one before does not count. */
  function readAgain() {
    setWish(null);
    void rules.refetch();
  }

  async function confirm() {
    if (runs.current) return;
    runs.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await startFresh();
    } finally {
      runs.current = false;
      setBusy(false);
    }
  }

  const question = asks && setupWaits ? rulesText(found) : null;
  const ends = setupWaits ? problem : NOT_WAITING;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setProblem(null);
          setWish(null);
          setTurnedOff(0);
          stop.reset();
          forget();
        }
        onOpenChange(next);
      }}
      title="Delete the earlier data?"
      description={
        // The kit's header centres it on a phone. All that is under it here starts at the left.
        <span className="block text-left">
          This deletes for good the database (the chats, reports and findings, and the keys saved in Madison) and the files of the chats.
          Your company folder and the settings file (.env) stay.
        </span>
      }
      typeToConfirm={CONFIRM_WORD}
      confirmLabel="Delete"
      confirmDisabled={!setupWaits || reading || (asks && chosen === null)}
      loading={busy}
      extra={
        <div className="space-y-3 text-sm empty:hidden">
          {ends ? (
            <Callout tone="danger">{`${turnedOff > 0 && !left ? `Turned off ${rulesWord(turnedOff)}. ` : ''}${ends}`}</Callout>
          ) : null}
          {reading ? <WaitStatus text="Checking your rules in Zernio…" /> : null}
          {left ? (
            <div role="alert" className="text-foreground">
              <ErrorMark />
              {'Nothing was deleted. '}
              {/* The words of an error can be about "it", which reads as the delete here. */}
              <WhatIsLeft {...left} turnsOff error={left.error && NO_ANSWER} />
            </div>
          ) : null}
          {question ? (
            <fieldset className="space-y-2">
              <legend className="mb-2 text-foreground">
                {question.problem ? <ErrorMark /> : null}
                {left ? 'What happens to your rules in Zernio?' : question.text}
              </legend>
              {(canTurnOff ? (['off', 'keep'] as const) : (['keep'] as const)).map((id) => (
                <label key={id} className="flex items-center gap-2 text-foreground">
                  <input
                    type="radio"
                    name="rules-in-zernio"
                    value={id}
                    checked={chosen === id}
                    disabled={busy}
                    onChange={() => setWish(id)}
                    className="size-4 accent-primary"
                  />
                  {WISHES[id]}
                </label>
              ))}
              {found?.state === 'read' && found.automatic > 0 ? null : (
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={readAgain}>
                  Try again
                </Button>
              )}
            </fieldset>
          ) : null}
          {stop.isPending ? <WaitStatus text="Turning off your rules in Zernio…" /> : null}
        </div>
      }
      onConfirm={confirm}
    />
  );
}
