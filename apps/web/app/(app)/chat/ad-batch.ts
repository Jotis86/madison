'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { toast } from '@/components/ui/sonner';
import { batchOrder, type StagedAdChange } from './ad-change-tree';
import { AdAccountBusy, ChatApiError, ConfirmNotSent, type PushedChange } from './chat-api';
import type { Decision, RowState } from './staged-change-view';

/**
 * The batches of changes that a person confirms or discards, by chat. They belong to the open page and not to the panel: a batch goes on when
 * the person looks at another tab or chat. With the page it ends, and what was not sent stays staged.
 */

/** Sends one decision; the demo passes a fake, so nothing it shows reaches an ad network. */
export type DecideChange = (input: { changeId: string; decision: Decision; seen?: string }) => Promise<'in_progress' | void>;

export interface Batch {
  decision: Decision;
  order: StagedAdChange[];
  states: ReadonlyMap<string, RowState>;
  finished: boolean;
}

const batches = new Map<string, { batch: Batch; stop: () => void }>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useAdBatch = (chat: string): Batch | null =>
  useSyncExternalStore(
    subscribe,
    () => batches.get(chat)?.batch ?? null,
    () => null,
  );

export const isSending = (batch: Batch | null) => batch !== null && [...batch.states.values()].some(({ kind }) => kind === 'running');

/** Ends a batch whose rest only waits: that rest stays staged. */
export const stopBatch = (chat: string) => batches.get(chat)?.stop();

/** A change that waits for the one before it in its ad account is asked for again after this. */
const ASK_AGAIN_MS = 10_000;

/** The end of a batch waits so long for the list. */
const LIST_WAIT_MS = 10_000;

const accountOf = ({ platform, adAccountId }: StagedAdChange) => `${platform}:${adAccountId}`;

/** Whether the answer leaves open if the change was sent: a lost connection, or an error of a server between. */
const mayBeSent = (failure: unknown) => !(failure instanceof ChatApiError) || (failure.status >= 500 && failure.status !== 503);

/**
 * Decides the changes one after another, parents first, with the one-change call (there is no batch call), and keeps going past a refusal so
 * one stale change never blocks the rest. A create that has to wait for its ad account lets the changes of the others go first.
 */
export async function runBatch({
  chat,
  decision,
  changes,
  decide,
  onRefused,
  onDecided,
}: {
  chat: string;
  decision: Decision;
  changes: StagedAdChange[];
  decide: DecideChange;
  /** An approve that was refused. */
  onRefused: (changeId: string) => void;
  /** After each answer: reads the list again, which says how a change ended that was not told as done. */
  onDecided: () => unknown;
}): Promise<void> {
  let order = batchOrder(changes);
  const states = new Map<string, RowState>(order.map((change) => [change.id, { kind: 'waiting', decision }]));
  let isStopped = false;
  let wake = () => {};
  const stop = () => {
    isStopped = true;
    wake();
  };
  const show = (finished: boolean) => {
    batches.set(chat, { batch: { decision, order, states: new Map(states), finished }, stop });
    tell();
  };
  const left = [...order];
  let listed: Promise<unknown> = Promise.resolve();
  /** By ad account, when to ask again. */
  const busy = new Map<string, number>();
  while (left.length > 0 && !isStopped) {
    const at = left.findIndex((change) => states.get(change.id)?.kind !== 'held' || (busy.get(accountOf(change)) ?? 0) <= Date.now());
    if (at < 0) {
      const next = Math.min(...busy.values());
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.max(0, next - Date.now()));
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      for (const [account, time] of busy) if (time <= Date.now()) busy.delete(account);
      continue;
    }
    const change = left[at]!;
    const account = accountOf(change);
    states.set(change.id, { kind: 'running', decision });
    show(false);
    try {
      const said = await decide({ changeId: change.id, decision, ...(decision === 'approve' ? { seen: change.version } : {}) });
      states.set(change.id, { kind: said === 'in_progress' ? 'started' : 'done', decision });
    } catch (failure) {
      if (failure instanceof AdAccountBusy) {
        busy.set(account, Date.now() + ASK_AGAIN_MS);
        // The next creates of this ad account wait too.
        for (const one of left)
          if (one === change || (one.creates && accountOf(one) === account)) states.set(one.id, { kind: 'held', decision });
        show(false);
        continue;
      }
      const message = failure instanceof Error ? failure.message : String(failure);
      states.set(change.id, {
        kind: 'failed',
        decision,
        message,
        mayBeSent: mayBeSent(failure),
        notSent: failure instanceof ConfirmNotSent,
      });
      if (decision === 'approve') onRefused(change.id);
    }
    left.splice(at, 1);
    listed = Promise.resolve(onDecided()).catch(() => {});
  }
  // The notice goes by the list, so it waits for it, and not for ever.
  await Promise.race([listed, new Promise((resolve) => setTimeout(resolve, LIST_WAIT_MS))]);
  // What was not sent stands as it did before the batch.
  for (const { id } of left) states.delete(id);
  order = order.filter(({ id }) => states.has(id));
  show(true);
}

/** How the confirmed changes of a chat stand by its list, by change. */
export type Standing = ReadonlyMap<string, PushedChange['outcome']>;

type End = 'done' | 'failed' | 'unknown' | 'refused' | 'not_sent';

/** Null while the change is not decided, or still in progress. */
function endOf(state: RowState | undefined, outcome: PushedChange['outcome'] | undefined): End | null {
  if (state?.kind === 'done') return 'done';
  if (state?.kind !== 'started' && state?.kind !== 'failed') return null;
  if (outcome === 'in_progress') return null;
  // Refused, and nobody read how the change stands since.
  if (outcome === 'unknown' && state.kind === 'failed' && !state.mayBeSent) return 'refused';
  if (outcome) return outcome === 'pushed' ? 'done' : outcome;
  if (state.kind === 'started') return null;
  if (state.mayBeSent) return 'unknown';
  return state.notSent ? 'not_sent' : 'refused';
}

const PROBLEMS: Record<Exclude<End, 'done'>, { one: string; some: string }> = {
  failed: { one: 'The change failed.', some: 'changes failed.' },
  refused: { one: 'The change was not confirmed.', some: 'changes not confirmed.' },
  not_sent: { one: 'The change was not sent.', some: 'changes not sent.' },
  unknown: { one: 'The result of the change is unknown.', some: 'changes have an unknown result.' },
};

/**
 * The one line that a batch ends with, with counts only: each row holds its own reason. Null until every change has ended, so nothing says
 * that a change is on the ad network before Zernio does.
 */
export function batchNotice({ batch, standing }: { batch: Batch; standing: Standing }): { tone: 'success' | 'error'; text: string } | null {
  const { decision, order, states, finished } = batch;
  if (!finished || order.length === 0) return null;
  const ends = order.map(({ id }) => endOf(states.get(id), standing.get(id)));
  if (ends.includes(null)) return null;
  const problems = ends.filter((end) => end !== 'done');
  const all = `${order.length} ${order.length === 1 ? 'change' : 'changes'}`;
  if (problems.length === 0)
    return { tone: 'success', text: `${all} ${decision === 'approve' ? 'confirmed on the ad network' : 'discarded'}.` };
  const [first] = problems;
  const words =
    decision === 'reject'
      ? { one: 'The change was not discarded.', some: 'changes not discarded.' }
      : problems.every((end) => end === first)
        ? PROBLEMS[first!]
        : { one: '', some: 'changes have a problem.' };
  return { tone: 'error', text: order.length === 1 ? words.one : `${problems.length} of ${all.replace(/ changes?$/, '')} ${words.some}` };
}

const told = new WeakSet<Batch>();

/** Tells the end of the batch of this chat, once. */
export function useBatchNotice({ chat, standing }: { chat: string; standing: Standing }): void {
  const batch = useAdBatch(chat);
  const notice = batch && batchNotice({ batch, standing });
  const tone = notice?.tone ?? null;
  const text = notice?.text ?? null;
  useEffect(() => {
    if (!batch || !text || told.has(batch)) return;
    told.add(batch);
    if (tone === 'success') toast.success(text, { duration: 8000 });
    else toast.error(text);
  }, [batch, tone, text]);
  // The rows of an ended batch keep their reasons while the person looks at this chat.
  useEffect(
    () => () => {
      const last = batches.get(chat)?.batch;
      if (last?.finished && (told.has(last) || last.order.length === 0)) batches.delete(chat);
    },
    [chat],
  );
}
