import type { MadisonPlatform } from '@madison/core/madison/config';
import { type AdAccountChoice, BUSY_WAIT_S, isUsable, type MissingAdAccounts } from '@madison/core/madison/setup/connect-contract';

import { DoInZernioFirst, listAdAccounts, ListsAreBusy, RefusedForGood, ZernioIsBusy } from './connect-api';
import { COMES_MS, type NewLogin } from './new-login';

/** The ad accounts of a login come in parts: the look goes on until none came for this long. */
const SETTLES_MS = 30 * 1000;
/** After a read that failed. */
const FAILED_PAUSE_MS = 10 * 1000;
/** So many reads that fail one after the other are the end. */
const MOST_FAILURES = 3;
/** The shortest and the longest pause between two reads. */
const PAUSE_MS = 3 * 1000;
const SLOW_PAUSE_MS = 10 * 1000;
const LONGEST_PAUSE_MS = 30 * 1000;

/**
 * The pause after an answer. A read is two requests to Zernio or more, whose smallest limit is 60 in a minute for the whole workspace, and
 * other work of the workspace asks too: so it slows down soon. `quietMs`: how long nothing new came.
 */
const pauseOf = (quietMs: number): number => (quietMs < 12_000 ? PAUSE_MS : SLOW_PAUSE_MS);

/** How long no read has an answer: a limit is met, which is no failed read. 0 for an error that says nothing of it. */
function busyMsOf(error: unknown): number {
  if (error instanceof ZernioIsBusy) return error.waitSeconds * 1000;
  return error instanceof ListsAreBusy ? BUSY_WAIT_S * 1000 : 0;
}

/** Two connections can reach one ad account: the row keeps its own one while that works. */
const isBetter = (now: AdAccountChoice, before: AdAccountChoice): boolean =>
  now.connectionId === before.connectionId || before.loginEnded === true || (!before.inUse && !isUsable(before));

/** The rows that a person sees stay where they are, with what is new about them, and the new ones come after them. */
function withNew(known: AdAccountChoice[], read: AdAccountChoice[]): AdAccountChoice[] {
  const now = new Map(read.map((account) => [account.customerId, account]));
  const seen = new Set(known.map(({ customerId }) => customerId));
  const fresh = (before: AdAccountChoice): AdAccountChoice => {
    const account = now.get(before.customerId);
    return account && isBetter(account, before) ? account : before;
  };
  return [...known.map(fresh), ...read.filter(({ customerId }) => !seen.has(customerId))];
}

/**
 * Reads the ad accounts of a platform for the picker: once, or after a `login` that just ended until its ad accounts are there. One read at a
 * time, and none any more once `isOn` says no. After the first whole list only the connections of the login are read, so that a workspace with
 * many connections has no more requests than one with a single login. `show` gets each list with something to show, and an empty one only at the end. It throws why
 * the list could not be read, when there is no list to show.
 */
export async function followAdAccounts({
  platform,
  login,
  isOn,
  show,
}: {
  platform: MadisonPlatform;
  login: NewLogin | null;
  isOn: () => boolean;
  show: (accounts: AdAccountChoice[], missing: MissingAdAccounts) => void;
}): Promise<void> {
  const end = login ? login.endedAt + COMES_MS : 0;
  const own = login?.connectionIds ?? [];
  let known: AdAccountChoice[] = [];
  let missing: MissingAdAccounts = null;
  /** What the list of all connections did not have, and how many such lists were read. */
  let missingOfAll: MissingAdAccounts = null;
  let wholeReads = 0;
  let readsOwn = false;
  /** An ad account of the login is there that the person can choose, whichever connection its row has. */
  let hasCome = false;
  let lastNew = Date.now();
  let failures = 0;
  const goesOn = (): boolean => login !== null && Date.now() < end && (!hasCome || Date.now() - lastNew < SETTLES_MS);
  for (;;) {
    const asked = Date.now();
    let pause: number;
    let busyMs = 0;
    try {
      const answer = await listAdAccounts(platform, readsOwn ? own : []);
      if (!isOn()) return;
      failures = 0;
      if (!readsOwn) {
        missingOfAll = answer.missing ?? null;
        wholeReads++;
      }
      missing = answer.missing ?? missingOfAll;
      hasCome ||= answer.adAccounts.some(
        (account) => isUsable(account) && (own.length === 0 || readsOwn || own.includes(account.connectionId)),
      );
      const isPart: boolean = !readsOwn && missingOfAll === 'some';
      readsOwn = own.length > 0 && (!isPart || wholeReads >= MOST_FAILURES);
      const next = withNew(known, answer.adAccounts);
      if (next.length > known.length || next.filter(isUsable).length > known.filter(isUsable).length) lastNew = Date.now();
      known = next;
      busyMs = (answer.waitSeconds ?? 0) * 1000;
      // A wait that is longer than the time that is left: the end is now.
      const more = goesOn() && Date.now() + busyMs < end;
      // While Madison looks again by itself, it does not ask the person to do it.
      if (known.length > 0 || !more) show(known, more && missing === 'some' ? null : missing);
      if (!more) return;
      // Each connection is a request more. A read of all of them, whose number is not known here, is not made often.
      pause = readsOwn ? Math.max(pauseOf(Date.now() - lastNew), own.length * PAUSE_MS) : SLOW_PAUSE_MS;
    } catch (error) {
      if (!isOn()) return;
      busyMs = busyMsOf(error);
      if (busyMs === 0) failures++;
      const isOver =
        failures >= MOST_FAILURES ||
        error instanceof DoInZernioFirst ||
        error instanceof RefusedForGood ||
        (busyMs > 0 && Date.now() + busyMs >= end);
      if (isOver || Date.now() >= end) {
        if (known.length === 0) throw error;
        return show(known, isOver ? 'some' : missing);
      }
      pause = FAILED_PAUSE_MS;
    }
    // A list that takes long, as one of many connections, is read less often.
    const slower = Math.min(2 * (Date.now() - asked), LONGEST_PAUSE_MS);
    const wait = Math.max(PAUSE_MS, busyMs, Math.min(Math.max(pause, slower), end - Date.now()));
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (!isOn()) return;
  }
}
