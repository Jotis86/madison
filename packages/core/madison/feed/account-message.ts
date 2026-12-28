import { localMoment } from '../../limits/retry-time';
import { MADISON_PLATFORM_LABELS, type MadisonPlatform } from '../config';
import { dayRange } from '../format';
import { missingDaysText } from '../missing-days';
import type { MissingDays, SweepKind } from '../types';

// Why the checks of an ad account are stopped, in the same words everywhere. Zernio answers the same for a connection that was removed and
// for one that this login may not see any more, so they do not say which.
const NOT_FOUND = 'no longer finds this connection in Zernio';
export const CONNECTION_GONE = `Madison ${NOT_FOUND}`;
export const CHECKS_STOPPED = `Madison stopped the checks, because it ${NOT_FOUND}.`;

/** What a check that is no good one could not read. */
export const unreadOf = (kind: SweepKind): string => (kind === 'weekly' ? 'any data' : 'the campaigns');

/** In History, when the checks of an ad account started again. */
export const changesMissed = (from: string, to: string): string => `Changes made between ${from} and ${to} are not in this list`;

/** What keeps Madison from the numbers of one ad account, for the person who looks. */
export type AccountMessage =
  /** Its connection was removed in Zernio, so nothing is checked. `nextAt`: when Madison looks for the connection again. */
  | { kind: 'stopped'; nextAt: string | null }
  /** Google gives no numbers of an ad account that is not active. The checks go on, so the message goes when the numbers come. */
  | { kind: 'not-active' }
  /** The last daily check read no numbers. `since`: the first check in a row that did. `nextAt`: the next try, null when none is planned. */
  | { kind: 'no-report'; since: string; nextAt: string | null; tooMuch: boolean }
  /** The daily report is there, without the numbers of some older days. */
  | { kind: 'missing-days'; missing: MissingDays };

/** One message for an ad account at a time: the first of these that is true. An ended login goes before the others, and has its own bar. */
const ORDER: ReadonlyArray<AccountMessage['kind']> = ['stopped', 'not-active', 'no-report', 'missing-days'];

export const firstMessage = (messages: ReadonlyArray<AccountMessage | null>): AccountMessage | null =>
  ORDER.flatMap((kind) => messages.filter((message) => message?.kind === kind))[0] ?? null;

const dayOf = (at: Date, timeZone: string | undefined): string => new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);

/** The words of a message. The days and times are the reader's own, unless a zone is named. */
export function messageWords(
  message: AccountMessage,
  {
    platform,
    isBack = false,
    mayConnect = true,
    now = new Date(),
    timeZone,
  }: {
    platform: MadisonPlatform;
    /** With `stopped`: the connection is there again, and the next check starts the others. */
    isBack?: boolean;
    /** Only an owner connects an ad account. Null while the page does not know who looks. */
    mayConnect?: boolean | null;
    now?: Date;
    timeZone?: string;
  },
): { title: string; text: string | null } {
  const name = MADISON_PLATFORM_LABELS[platform];
  const at = (iso: string) => localMoment(new Date(iso), now, timeZone);
  switch (message.kind) {
    case 'stopped':
      if (!isBack)
        return {
          title: `Madison stopped the checks of ${name}, because it ${NOT_FOUND}.`,
          text: mayConnect === null ? null : mayConnect ? 'Connect it again to start the checks.' : 'Ask an owner to connect it again.',
        };
      return {
        title: `${name} is connected again`,
        text: message.nextAt && new Date(message.nextAt) > now ? `The checks start ${at(message.nextAt)}.` : 'The checks start soon.',
      };
    case 'not-active':
      return {
        title: 'Google says that this ad account is not active',
        text: `Madison gets no new numbers until it is active again in ${name}.`,
      };
    case 'no-report': {
      const { since, nextAt, tooMuch } = message;
      const from = dayOf(new Date(since), timeZone);
      const next = !nextAt ? '' : new Date(nextAt) > now ? ` Madison tries again ${at(nextAt)}.` : ' Madison tries again soon.';
      return {
        title: `No daily report of ${name} ${from === dayOf(now, timeZone) ? 'today' : `since ${dayRange(from, from)}`}`,
        text: `${tooMuch ? 'Meta has too much data to send at once.' : `Madison could not read the numbers of ${name}.`}${next}`,
      };
    }
    case 'missing-days':
      return { title: missingDaysText(message.missing), text: null };
  }
}
