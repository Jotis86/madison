import type { MadisonConfig } from '@madison/core/madison/config';
import type { SweepSummary } from '@madison/core/madison/types';
import type { SourceResults } from './sources';

/** What the newest run of an alert says of the login that it asked Meta with. */
export interface LoginRun {
  /** When the run was due: it asked Meta at this time or later. */
  ranAt: string;
  /** The run read what it judges, or Meta had a fault that passes by itself. Else Meta refused the login, with this subcode when it gave one. */
  answer: 'read' | 'passing' | { subcode: number | null };
}

/** Meta wants the person to do something at facebook.com first: "User Checkpointed" and "Unconfirmed User" in its list of errors. */
const FACEBOOK_CHECK: ReadonlySet<number> = new Set([459, 464]);
/** An alert runs each hour. An older run says nothing of now. */
const RUN_COUNTS_MS = 90 * 60_000;
/**
 * How Zernio starts the error of a run that Meta refused for its login. The numbers come before the words of Meta, which are never read. Some
 * faults of Meta that pass by themselves have only words of their own, so they read as a refusal with no known reason.
 */
const REFUSED_LOGIN = /^Meta Ads API error \((\d{3}); code 190(?:, subcode (\d{1,9}))?\): /;

/** The statuses of a fault that passes by itself, also with the code of a refused login: no answer in time, too many calls, a fault at Meta. */
const isPassing = (status: number): boolean => status === 408 || status === 429 || status >= 500;

/** Null when the run says nothing of the login: it did not run, it judged nothing, or it failed for another reason. */
export function loginRunOf({
  ranAt,
  outcome,
  objectsEvaluated = 0,
  error,
}: {
  ranAt: string;
  outcome: string;
  objectsEvaluated?: number;
  error?: string | null;
}): LoginRun | null {
  if (outcome === 'paused') return null;
  if (outcome !== 'failed') return objectsEvaluated > 0 ? { ranAt, answer: 'read' } : null;
  const refused = REFUSED_LOGIN.exec(error ?? '');
  if (!refused) return null;
  const [, status, subcode] = refused;
  if (isPassing(Number(status))) return { ranAt, answer: 'passing' };
  return { ranAt, answer: { subcode: subcode === undefined ? null : Number(subcode) } };
}

const RANK = { read: 2, passing: 1 };
const rankOf = ({ answer }: LoginRun): number => (typeof answer === 'string' ? RANK[answer] : 0);
/** The newest one that counts. Of some at the same time, a refusal first and a good one last: that one can have read a copy that Zernio keeps. */
const newestOf = (runs: readonly LoginRun[], now: Date): LoginRun | undefined =>
  runs
    .filter(({ ranAt }) => now.getTime() - Date.parse(ranAt) <= RUN_COUNTS_MS)
    .sort((a, b) => Date.parse(b.ranAt) - Date.parse(a.ranAt) || rankOf(a) - rankOf(b))[0];

/**
 * What the check stores when the ad platform refused the login on the read of the campaigns. Nothing when another read of the same check
 * shows that the login works: the history of the changes, which asks the ad platform too, or a run of an alert that began after the refusal.
 * Nor when the newest run says that Meta has a fault that passes.
 */
export function endedLoginOf({
  config: { platform, socialAccountId },
  results,
  runs,
  now,
}: {
  config: Pick<MadisonConfig, 'platform' | 'socialAccountId'>;
  results: SourceResults;
  runs: readonly LoginRun[];
  now: Date;
}): SweepSummary['loginEnded'] {
  const { campaigns, 'change-events': changes } = results;
  if (campaigns?.status !== 'failed' || !campaigns.loginEndedAt || changes?.status === 'ok') return undefined;
  if (platform !== 'meta') return { connection: socialAccountId };
  const run = newestOf(runs, now);
  if (run?.answer === 'passing') return undefined;
  if (run?.answer === 'read' && Date.parse(run.ranAt) > campaigns.loginEndedAt.getTime()) return undefined;
  const subcode = run && run.answer !== 'read' ? run.answer.subcode : null;
  if (subcode === null) return { connection: socialAccountId, facebookCheck: 'maybe' };
  return { connection: socialAccountId, ...(FACEBOOK_CHECK.has(subcode) && { facebookCheck: 'needed' as const }) };
}
