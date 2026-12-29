import { listAdSetNames } from '@madison/core/ads';
import { getDb } from '@madison/core/db';
import { activeCompanyConfig } from '../active-workspace';
import { madisonAccountsOf, type MadisonConfig, type MadisonPlatform, RULE_CHECK_KIND } from '../config';
import { listEventScopes } from '../repositories/events.repository';
import { listFindingScopes } from '../repositories/findings.repository';
import { findLatestSnapshot } from '../repositories/snapshots.repository';
import { findOwnRuleIds, findOwnRules, isMissingTable } from '../repositories/own-rules.repository';
import { findRulesSetup } from '../repositories/rules-setup.repository';
import { cloudMode } from '../install-mode';
import { orderKey, readFirstOrders, readSweepOrders, sweepTurn } from '../repositories/sweep-orders';
import { findDailyGap, findFirstGoodSweeps, findLatestSweepsPerKind, findStop, hasJudgedDaily } from '../repositories/sweeps.repository';
import { checkOf, madisonRules, makesNow } from '../rules/definitions';
import { missingDaysOf } from '../missing-days';
import { accountClock, SWEEP_KINDS } from '../schedule';
import { secondCheckStands } from '../second-check';
import { checksToAdd, withReasonsOfNow } from '../setup/left-out-rules';
import { nextRunsNow, waitingSince } from '../setup/next-runs';
import { HOURLY_WAITS_MS, isOnTheWay } from '../setup/stuck-setup';
import { AD_ACCOUNT_NOT_ACTIVE, TOO_MUCH_DATA } from '../stored-errors';
import type { CheckStatus, FeedSweep, JobsStatus, SourceFailure, SweepKind, SweepReviewJob, SweepRow } from '../types';
import { type AccountMessage, CHECKS_STOPPED, firstMessage } from './account-message';
import { describeChecks, describeFailedSources } from './describe-checks';
import { describeScopes, type FeedScopes } from './describe-scopes';
import { readFailedReview } from './failed-review';
import { readJobsStatus, readLastSweepReviews } from './list-jobs';
import { toFeedSweep } from './map-rows';

/**
 * How the first check of a new workspace goes, until one of any kind has ended well: `none` ran yet, it is `running` (or waits for its turn),
 * or it `failed`. `done`: one has ended well.
 */
export type FirstCheck = 'none' | 'running' | 'failed' | 'done';

/**
 * The ad accounts in view that none of Madison's own checks watches, because what they need in Zernio is not there. `missing`: not made.
 * `making`: a run makes it now. `made`: it is there, and no check has read it yet.
 */
export interface Unwatched {
  state: 'missing' | 'making' | 'made';
  platforms: MadisonPlatform[];
  /** The platforms in view whose checks run, and have ended well at some time. */
  checked: MadisonPlatform[];
  /** Why the last try to make it failed, for a person. */
  problem: string | null;
  /** `missing`, and it was made before: it is deleted or turned off in Zernio since. */
  gone?: true;
  /** `made`, and the check that reads it did not come. */
  late?: true;
}

export interface FeedResponse {
  status: {
    campaignsWatched: number | null;
    checks: CheckStatus[];
    failedSources: SourceFailure[];
    firstCheck: FirstCheck;
    /** The person has had results for more than an hour, of these ad accounts or of earlier ones: nothing is their first check. */
    hadResults: boolean;
    /** Null: at least one of Madison's own checks works on each ad account in view, or none has run yet. */
    unwatched: Unwatched | null;
    /**
     * `running`: it runs, or waits for its turn on the cloud's queue, on one of the accounts in view. `lastJob` is Madison's latest review of that kind of sweep, the step
     * after the checks. `nextAt` is null when its schedule is off, and in the past while the sweep waits for its turn.
     */
    kinds: Record<SweepKind, { last: FeedSweep | null; nextAt: string | null; running: boolean; lastJob: SweepReviewJob | null }>;
    jobs: JobsStatus;
  };
  scopes: FeedScopes;
  /**
   * The accounts in view. `timeZone`, `currency` and `customerId` are the first one's (Google when both are), and so is `status`, but for what
   * runs now, for the first check and for `unwatched`: these look at all of them.
   */
  accounts: Array<{
    platform: MadisonPlatform;
    customerId: string;
    currency: string;
    timeZone: string;
    campaignsWatched: number | null;
    /** How the first check of this one goes; `off`: its checks are switched off, so none comes. */
    firstCheck: FirstCheck | 'off';
    /** The kinds of check that run, or wait for their turn, on this one. */
    running: SweepKind[];
    /**
     * Its daily alerts are made, and no daily check has judged one of them yet, or its hourly ones wait for the first check after a stop: with
     * no problem found, that is only so far. `nextAt`: when its daily check comes, in the past while that waits for its turn; null when only
     * the hourly alerts wait.
     */
    dailyWaits?: { nextAt: string | null };
    /** When its last check ended. Only while the next hourly one is more than two hours late: the scheduler can have stopped. */
    lastCheckAt?: string;
    /** How many of its checks did not run on their last run. Absent: none, or its checks are switched off. */
    checksNotRun?: number;
    /** What keeps Madison from its numbers: one at a time. */
    message?: AccountMessage;
    /** Its last hourly or daily check judged no alert, so an empty list of problems says nothing. */
    notJudged?: true;
    /** With `notJudged`, when that was the daily check alone: the time of the next one, which no hourly check stands for. */
    judgedAt?: string;
  }>;
  timeZone: string;
  currency: string;
  customerId: string;
  generatedAt: string;
}

type RulesSetupRow = NonNullable<Awaited<ReturnType<typeof findRulesSetup>>>;

/** A self-hosted Madison whose update did not finish can miss a table: Monitoring opens then with nothing from it. */
const orNoTable = <T>(read: Promise<T>): Promise<T | null> =>
  read.catch((error: unknown) => {
    if (isMissingTable(error)) return null;
    throw error;
  });

const readRulesSetup = (db: ReturnType<typeof getDb>, account: { workspaceId: string; customerId: string }) =>
  orNoTable(findRulesSetup(db, account));

/** Madison made its alerts after the start of this run, so the run could not find them. */
const madeAfter = ({ row, run }: { row: RulesSetupRow | null; run: SweepRow | undefined }) =>
  row?.state === 'ready' && run !== undefined && row.updatedAt > run.startedAt;

const HOUR_MS = 3_600_000;
/** In the cloud the checks of all workspaces take turns, so one can wait this long after its time. Later than this, it does not come. */
const CLOUD_WAITS_MS: Record<SweepKind, number> = { hourly: HOURLY_WAITS_MS, daily: 12 * HOUR_MS, weekly: 12 * HOUR_MS };

/** The next run of this kind after Madison made its alerts did not come. */
const isLate = ({ row, kind, now }: { row: RulesSetupRow; kind: SweepKind; now: Date }) =>
  now.getTime() > new Date(nextRunsNow(row.updatedAt)[kind] ?? row.updatedAt).getTime() + (cloudMode() ? CLOUD_WAITS_MS[kind] : HOUR_MS);

/**
 * Whether what Madison's checks need in Zernio is missing on the whole ad account. One check that works is enough to say that Madison
 * watches it, and one that Zernio has no numbers for says nothing. The rules that people made are not Madison's checks. A weekly check
 * does not count: its good run can be older than the alerts that are gone.
 */
async function unwatchedOf({
  db,
  workspaceId,
  account,
  checks,
  finished,
  row,
  now,
}: {
  db: ReturnType<typeof getDb>;
  workspaceId: string;
  account: MadisonConfig;
  checks: CheckStatus[];
  finished: Partial<Record<SweepKind, SweepRow>>;
  row: RulesSetupRow | null;
  now: Date;
}): Promise<Omit<Unwatched, 'platforms' | 'checked'> | null> {
  if (!account.enabled) return null;
  const own = checks.filter(
    ({ key, kind }) => kind !== 'weekly' && (key === 'status-flip' || account.ruleChecks.some((check) => check === key)),
  );
  const gaps = own.filter(({ state }) => state === 'not-set-up');
  if (gaps.length === 0 || own.some(({ state }) => state === 'ok')) return null;
  if (row && isOnTheWay({ row, now })) return { state: 'making', problem: null };
  // Made after the start of each check that missed it.
  if (row && gaps.every(({ kind }) => madeAfter({ row, run: finished[kind] })))
    return { state: 'made', problem: null, ...(gaps.some(({ kind }) => isLate({ row, kind, now })) ? { late: true } : {}) };
  // A check that was cut short, or whose alert did not run (yet), does not say that nothing is there. Only a try that failed does.
  const isOpen = ({ key, kind, state }: CheckStatus) => state === 'skipped' || finished[kind]?.summary?.skipReasons?.[key] === 'first-run';
  if ((!row || row.state === 'ready') && own.some(isOpen)) return null;
  // The id of an alert stays when the alert is deleted, so it also tells of alerts that a failed try did not make again.
  const ids = row?.state === 'ready' ? null : await orNoTable(findOwnRuleIds(db, { workspaceId, customerId: account.customerId }));
  const hadAlerts = row?.state === 'ready' || Object.keys(ids ?? {}).length > 0;
  return { state: 'missing', problem: row?.problem ?? null, ...(hadAlerts ? { gone: true } : {}) };
}

/**
 * Says of a check that is not set up when its alerts were there before the run that missed them. The stored ids tell it: an id stays when
 * its rule is deleted. Alerts that were made after that run were missing in it because nobody had made them yet. Zernio answers an empty
 * list to a key that cannot see the rules: only another alert that worked in the same run says that it could.
 */
async function withGoneAlerts({
  db,
  account,
  checks,
  finished,
}: {
  db: ReturnType<typeof getDb>;
  account: MadisonConfig;
  checks: CheckStatus[];
  finished: Partial<Record<SweepKind, SweepRow>>;
}): Promise<CheckStatus[]> {
  if (!checks.some(({ state }) => state === 'not-set-up')) return checks;
  const stored = await orNoTable(findOwnRules(db, account));
  if (!stored) return checks;
  const made = new Set(Object.values(stored.ruleChecks));
  // Rules that Madison never made here and adds itself: a check that misses more than these misses one that was made.
  const added = await orNoTable(checksToAdd(db, account));
  const comes = (check: string) => Boolean(added?.comes.has(check) || added?.waits.has(check));
  const rules = madisonRules(account);
  const sees = (kind: SweepKind) =>
    checks.some((other) => other.kind === kind && other.state === 'ok' && rules.some(({ checkKey }) => checkKey === other.key));
  return checks.map((check) => {
    if (check.state !== 'not-set-up') return check;
    const own = rules.filter(({ checkKey }) => checkKey === check.key);
    const run = finished[check.kind];
    const isGone =
      run &&
      sees(check.kind) &&
      stored.updatedAt < run.startedAt &&
      own.some((rule) => made.has(checkOf(rule))) &&
      own.every((rule) => made.has(checkOf(rule)) || comes(checkOf(rule)));
    if (isGone) return { ...check, reason: 'Turned off or deleted in Zernio.', gone: true };
    // Nobody can set it up: the page does not ask for it.
    const isOffered = own.length === 0 || own.some(({ checkKey }) => makesNow(checkKey));
    return isOffered ? check : { ...check, state: 'not-used', reason: 'Madison does not make this alert now.' };
  });
}

/**
 * The checks whose alerts were made after the run that missed them, and that no run has read since: nobody has to set them up. When the
 * next run does not come in time, they are missing again, so that a check that never runs does not look fine for ever.
 */
async function withNewAlerts({
  db,
  account,
  checks,
  finished,
  row,
  now,
}: {
  db: ReturnType<typeof getDb>;
  account: MadisonConfig;
  checks: CheckStatus[];
  finished: Partial<Record<SweepKind, SweepRow>>;
  row: RulesSetupRow | null;
  now: Date;
}): Promise<CheckStatus[]> {
  // No check comes for an ad account that is switched off.
  if (row?.state !== 'ready' || !account.enabled) return checks;
  const stored = await orNoTable(findOwnRules(db, account));
  if (!stored) return checks;
  const made = new Set(Object.values(stored.ruleChecks));
  const rules = madisonRules(account);
  return checks.map((check) => {
    const { key, kind, state, gone } = check;
    if (state !== 'not-set-up' || gone || !madeAfter({ row, run: finished[kind] })) return check;
    const own = rules.filter(({ checkKey }) => checkKey === key && makesNow(checkKey)).map(checkOf);
    const isMade = (own.length > 0 ? own : [key]).every((one) => made.has(one));
    if (!isMade || isLate({ row, kind, now })) return check;
    return { ...check, state: 'not-run', reason: 'This alert is new. The next check reads it.', lastRunAt: null };
  });
}

/**
 * Whether the daily alerts of the ad account wait to be judged for the first time: no daily check has ended, the last one found only new
 * alerts, or it could not judge any and none before it did. Without a daily alert that Madison made, as without the right to make alerts,
 * none waits: only the stored ids tell that, but for an alert that a check found new.
 */
async function waitsForDaily({
  db,
  account,
  checks,
  hasEnded,
}: {
  db: ReturnType<typeof getDb>;
  account: MadisonConfig;
  checks: CheckStatus[];
  /** A daily check has ended, well or not. */
  hasEnded: boolean;
}): Promise<boolean> {
  const daily = checks.filter(({ kind }) => kind === 'daily');
  const has = (wanted: CheckStatus['state']) => daily.some(({ state }) => state === wanted);
  if (has('ok') || !(has('not-run') || has('skipped'))) return false;
  if (has('skipped') && (await hasJudgedDaily(db, account))) return false;
  if (hasEnded && !has('skipped')) return true;
  const made = new Set(Object.values((await orNoTable(findOwnRuleIds(db, account))) ?? {}));
  return madisonRules(account).some((rule) => made.has(checkOf(rule)) && daily.some(({ key }) => key === rule.checkKey));
}

/** For each check of an ad account whose connection was removed. */
const STOPPED_CHECK = { state: 'not-run', reason: CHECKS_STOPPED } as const;

const hasError = (sweep: SweepRow | undefined, error: string): boolean =>
  Object.values(sweep?.summary?.sources ?? {}).some((source) => source.error === error);

/** The last hourly or daily check of the ad account. */
const newestOf = ({ hourly, daily }: Partial<Record<SweepKind, SweepRow>>): SweepRow | undefined =>
  hourly && daily ? (hourly.startedAt > daily.startedAt ? hourly : daily) : (hourly ?? daily);

/** What to tell of the ad account's numbers. `nextAt`: when its next daily check comes, the second try of a day too. */
async function messageOf({
  db,
  account,
  finished,
  stopped,
  lastReview,
  nextAt,
  now,
}: {
  db: ReturnType<typeof getDb>;
  account: MadisonConfig;
  /** The checks are stopped, and this is when the next one looks for the connection. */
  stopped: { nextAt: string | null } | null;
  finished: Partial<Record<SweepKind, SweepRow>>;
  lastReview: SweepReviewJob | null;
  nextAt: string | null;
  now: Date;
}): Promise<AccountMessage | null> {
  if (!account.enabled) return null;
  if (stopped) return { kind: 'stopped', ...stopped };
  const { daily } = finished;
  const noReport = async (): Promise<AccountMessage | null> => {
    // While the daily checks are off, no report is expected.
    if (!nextAt || (daily?.status !== 'parked' && daily?.status !== 'failed')) return null;
    const { lastGood, since } = await findDailyGap(db, account);
    const dayOf = (at: Date) => accountClock({ now: at, timeZone: account.timeZone }).date;
    // One that a person started after the good one of the same day: the report of that day is there.
    if (lastGood && dayOf(lastGood) === dayOf(now)) return null;
    return {
      kind: 'no-report',
      since: (since ?? daily.startedAt).toISOString(),
      nextAt,
      tooMuch: hasError(daily, TOO_MUCH_DATA),
    };
  };
  const missing = missingDaysOf(daily ?? null);
  return firstMessage([
    hasError(newestOf(finished), AD_ACCOUNT_NOT_ACTIVE) ? { kind: 'not-active' } : null,
    await noReport(),
    lastReview && lastReview.status !== 'succeeded' ? await readFailedReview(db, { account, nextAt, now }) : null,
    missing && { kind: 'missing-days', missing },
  ]);
}

/**
 * The alerts of an ad account were not looked at in the last round of a kind. Only the checks of Madison's own alerts say so: the others can
 * run in each round, also when no alert was read. An alert that is new, or not for this ad account, is no fault of a round that ended well.
 * `daily`: whether a daily check still comes. Without one, nothing could end what the last daily check left open.
 */
const unjudgedKind = ({
  checks,
  finished,
  daily,
}: {
  checks: CheckStatus[];
  finished: Partial<Record<SweepKind, SweepRow>>;
  daily: boolean;
}): 'hourly' | 'daily' | undefined =>
  (['hourly', 'daily'] as const).find((kind) => {
    const run = finished[kind];
    // After a stop the alerts wait for the next check of the kind: no check failed (`dailyWaits`).
    if (!run || run.summary?.stopped || (kind === 'daily' && !daily)) return false;
    // The large ad account whose daily numbers are too much has its alerts judged, and a message of its own. An hour has neither.
    if (kind === 'hourly' && run.status === 'parked') return true;
    const alerts = checks.filter((check) => check.kind === kind && check.key in RULE_CHECK_KIND);
    if (alerts.some(({ state }) => state === 'ok')) return false;
    return run.status !== 'ok' || hasError(run, AD_ACCOUNT_NOT_ACTIVE) || alerts.some(({ state }) => state === 'skipped');
  });

async function readAccount({
  db,
  workspaceId,
  account,
  orders,
  firstGood,
  hadResults,
  now,
}: {
  db: ReturnType<typeof getDb>;
  workspaceId: string;
  account: MadisonConfig;
  /** The checks that were ordered, and may wait for their turn. */
  orders: Record<string, unknown>;
  /** The start of the first check of the account that ended well. */
  firstGood: Date | null;
  hadResults: boolean;
  now: Date;
}) {
  const { customerId } = account;
  const [stop, findingScopes, eventScopes, sweepsPerKind, snapshot, jobs, reviews] = await Promise.all([
    findStop(db, { workspaceId, customerId }),
    listFindingScopes(db, { workspaceId, customerId }),
    listEventScopes(db, { workspaceId, customerId }),
    findLatestSweepsPerKind(db, { workspaceId, customerId }),
    findLatestSnapshot(db, { workspaceId, customerId }),
    readJobsStatus(db, { workspaceId, customerId, now }),
    readLastSweepReviews(db, { workspaceId, customerId }),
  ]);
  const scopeRows = [...findingScopes, ...eventScopes];
  const named = new Set(scopeRows.flatMap((row) => (row.adGroupId && row.adGroupName ? [row.adGroupId] : [])));
  const unnamedAdGroupIds = [...new Set(scopeRows.flatMap((row) => (row.adGroupId && !named.has(row.adGroupId) ? [row.adGroupId] : [])))];
  const adSetNames = await listAdSetNames({
    accountId: account.socialAccountId,
    platformAdAccountId: customerId,
    platformAdSetIds: unnamedAdGroupIds,
  });
  const campaignNames = new Map(snapshot?.payload.campaigns.map((campaign) => [campaign.id, campaign.name]));
  const nextRuns = nextRunsNow(now);
  /**
   * A row that still runs when the next hourly check had to close it (`markAbandonedSweeps`): its scheduler was stopped. Not before that. The
   * ad accounts of one self-hosted round have the same start, so a row can be older than its check, and a large ad account takes long.
   */
  const hasDied = (row: SweepRow | undefined): row is SweepRow =>
    row?.status === 'running' && now.getTime() - row.startedAt.getTime() > account.staleRunningSweepMs + HOUR_MS;
  const closed = (row: SweepRow) => ({ ...row, status: 'failed' as const, error: 'abandoned: not closed yet' });
  const kinds = Object.fromEntries(
    SWEEP_KINDS.map((kind) => {
      const last = sweepsPerKind.latest[kind];
      return [
        kind,
        {
          last: last ? toFeedSweep(last) : null,
          // The planned checks leave out an ad account that is switched off. `waitingSince`: one that still waits for its turn.
          // Nor are the checks of one that is stopped: each round only looks whether its connection is back.
          nextAt:
            account.enabled && !stop
              ? (kind !== 'hourly' && waitingSince(kind, { last: last?.startedAt ?? null, firstGood, now })) || nextRuns[kind]
              : null,
          running:
            sweepTurn({ last: hasDied(last) ? closed(last) : last, order: orders[orderKey(kind, customerId)], now }).state === 'busy',
          lastJob: reviews[kind],
        },
      ];
    }),
  ) as FeedResponse['status']['kinds'];
  const busy = Object.values(kinds).some(({ running }) => running);
  // A stop is no check that ended.
  const ended = Object.values(sweepsPerKind.finished).filter((sweep) => !sweep?.summary?.stopped);
  const died = Object.values(sweepsPerKind.latest).some(hasDied);
  // The first good check can end between the two reads.
  const checked = firstGood !== null || ended.some((sweep) => sweep?.status === 'ok');
  const { hourly } = sweepsPerKind.finished;
  const hourlyNow = hourly && (await withReasonsOfNow(db, account, hourly));
  const second = sweepsPerKind.finished.daily?.summary?.second;
  // As the cron sends it (scheduler cloud/dispatch.ts): not on an account that is off, or when the daily checks are.
  const triesAgain = Boolean(second && account.enabled && nextRuns.daily && secondCheckStands(second, { now, timeZone: account.timeZone }));
  const described = describeChecks({
    latestFinished: { ...sweepsPerKind.finished, ...(hourlyNow && { hourly: hourlyNow }) },
    config: account,
    triesAgain,
  });
  const { finished } = sweepsPerKind;
  const found = await withGoneAlerts({ db, account, checks: described, finished });
  const row = found.some(({ state }) => state === 'not-set-up') ? await readRulesSetup(db, { workspaceId, customerId }) : null;
  const unwatched = stop ? null : await unwatchedOf({ db, workspaceId, account, checks: found, finished, row, now });
  const read = await withNewAlerts({ db, account, checks: found, finished, row, now });
  // Of the kinds that ran last before the stop, nothing is checked now either.
  const checks = stop ? read.map((check) => (check.state === 'not-used' ? check : { ...check, ...STOPPED_CHECK })) : read;
  // No daily check comes for an ad account that is switched off, or while the schedule of the daily checks is off.
  const planned = account.enabled && nextRuns.daily !== null && !stop;
  // After a stop the daily check can be the first one: then the hourly alerts wait too.
  const hourlyWaits = Boolean(finished.hourly?.summary?.stopped);
  const { platform } = account;
  const nextDaily = triesAgain && second ? second.hour : kinds.daily.nextAt;
  const waitsDaily = planned && (await waitsForDaily({ db, account, checks, hasEnded: finished.daily !== undefined }));
  const dailyWaits = waitsDaily ? { nextAt: nextDaily } : account.enabled && !stop && hourlyWaits ? { nextAt: null } : undefined;
  const stopped = stop && { nextAt: nextRuns.hourly };
  const message = await messageOf({ db, account, finished, stopped, lastReview: reviews.daily, nextAt: nextDaily, now });
  const unjudged = stop ? undefined : unjudgedKind({ checks, finished, daily: planned });
  const status: FeedResponse['status'] = {
    campaignsWatched: snapshot ? snapshot.payload.campaigns.filter((campaign) => campaign.status === 'ENABLED').length : null,
    checks,
    failedSources: stop ? [] : describeFailedSources(sweepsPerKind.finished),
    firstCheck: checked ? 'done' : busy ? 'running' : ended.length > 0 || died ? 'failed' : 'none',
    hadResults,
    unwatched: unwatched && { ...unwatched, platforms: [platform], checked: [] },
    kinds,
    jobs,
  };
  return {
    status,
    scopeRows,
    campaignNames,
    adSetNames,
    dailyWaits,
    lastCheckAt: account.enabled && !stop ? lateLastCheck({ ...sweepsPerKind, now }) : null,
    message,
    notJudged: account.enabled && (stop !== null || unjudged !== undefined),
    judgedAt: unjudged === 'daily' ? nextDaily : null,
  };
}

/** An hourly check of the cloud can wait for most of its hour, so a shorter time says nothing. */
const LATE_MS = 2 * HOUR_MS;

/** When the last check ended, if the hourly one after it is late. A row that still runs from then is of a scheduler that died. */
function lateLastCheck({
  latest,
  finished,
  now,
}: {
  latest: Partial<Record<SweepKind, SweepRow>>;
  finished: Partial<Record<SweepKind, SweepRow>>;
  now: Date;
}): string | null {
  const last = latest.hourly;
  const next = last && nextRunsNow(last.startedAt).hourly;
  if (!next || now.getTime() - Date.parse(next) <= LATE_MS) return null;
  const ends = Object.values(finished).flatMap((sweep) =>
    sweep.finishedAt && !sweep.summary?.stopped ? [sweep.finishedAt.toISOString()] : [],
  );
  return ends.sort().at(-1) ?? null;
}

/** Two ad accounts that a person chose in the set-up have their first checks in the same hour. */
const FIRST_CHECKS_MS = HOUR_MS;

/** What needs a person first: an ad account with nothing made, then one where it is being made. */
function unwatchedInView(all: ReadonlyArray<{ platform: MadisonPlatform; status: FeedResponse['status'] }>): Unwatched | null {
  const checked = all.flatMap(({ platform, status }) => (status.unwatched || status.firstCheck !== 'done' ? [] : [platform]));
  for (const state of ['missing', 'making', 'made'] as const) {
    const found = all.flatMap(({ status: { unwatched } }) => (unwatched?.state === state ? [unwatched] : []));
    if (found.length > 0)
      return {
        state,
        platforms: found.flatMap(({ platforms }) => platforms),
        checked,
        problem: found.find(({ problem }) => problem !== null)?.problem ?? null,
        ...(found.every(({ gone }) => gone) ? { gone: true } : {}),
        ...(found.some(({ late }) => late) ? { late: true } : {}),
      };
  }
  return null;
}

/**
 * The first account's status, with what runs on any of them, the ones that nothing watches, and the first check of the ads in view. For a person who has had results
 * for longer (`hadResults`), one ad account with results is enough: the first check of one that came later is no news for the whole view.
 * An account that is switched off (`on`) says nothing of the first check while another one is on.
 */
function statusInView(
  accounts: ReadonlyArray<{ platform: MadisonPlatform; on: boolean; status: FeedResponse['status'] }>,
): FeedResponse['status'] {
  const all = accounts.map(({ status }) => status);
  const [first] = all;
  const on = accounts.filter((account) => account.on);
  const looked = on.length > 0 ? on.map(({ status }) => status) : all;
  const order: FirstCheck[] = first.hadResults ? ['done', 'running', 'failed'] : ['running', 'done', 'failed'];
  const runs = (kind: SweepKind) => ({
    ...first.kinds[kind],
    nextAt: looked[0].kinds[kind].nextAt,
    running: all.some(({ kinds }) => kinds[kind].running),
  });
  return {
    ...first,
    firstCheck: order.find((state) => looked.some(({ firstCheck }) => firstCheck === state)) ?? 'none',
    unwatched: unwatchedInView(accounts),
    kinds: { hourly: runs('hourly'), daily: runs('daily'), weekly: runs('weekly') },
  };
}

/** `platform` narrows to one platform's accounts; absent covers every account Madison watches. */
export async function listFeed({
  workspaceId,
  platform,
  now = new Date(),
}: {
  workspaceId: string;
  platform?: MadisonPlatform;
  now?: Date;
}): Promise<FeedResponse> {
  const db = getDb();
  const accounts = madisonAccountsOf(platform);
  // The accounts of config.ts stand for none that a person chose: no check starts for them.
  const isChosen = (id: string) => activeCompanyConfig().accounts?.some(({ customerId }) => customerId === id);
  // The end of the set-up starts no check of one that is switched off.
  const chosen = accounts.flatMap(({ customerId, enabled }) => (enabled && isChosen(customerId) ? [customerId] : []));
  const [ordered, firstGood, afterSetup] = await Promise.all([
    readSweepOrders(db, workspaceId),
    findFirstGoodSweeps(db, { workspaceId }),
    cloudMode() ? {} : readFirstOrders(db, { workspaceId, customerIds: chosen, now }),
  ]);
  const orders = { ...ordered, ...afterSetup };
  const hadResults = [...firstGood.values()].some((at) => now.getTime() - at.getTime() > FIRST_CHECKS_MS);
  const reads = await Promise.all(
    accounts.map((account) =>
      readAccount({ db, workspaceId, account, orders, firstGood: firstGood.get(account.customerId) ?? null, hadResults, now }),
    ),
  );
  const [first] = accounts;
  const notRun = reads.map(({ status }, index) =>
    accounts[index].enabled ? status.checks.filter(({ state }) => state === 'skipped').length : 0,
  );
  return {
    status: statusInView(accounts.map(({ platform: of, enabled: on }, index) => ({ platform: of, on, status: reads[index].status }))),
    scopes: describeScopes({
      rows: reads.flatMap((read) => read.scopeRows),
      campaignNames: new Map(reads.flatMap((read) => [...read.campaignNames])),
      adSetNames: new Map(reads.flatMap((read) => [...read.adSetNames])),
    }),
    accounts: accounts.map((account, index) => ({
      platform: account.platform,
      customerId: account.customerId,
      currency: account.currency,
      timeZone: account.timeZone,
      campaignsWatched: reads[index].status.campaignsWatched,
      firstCheck: account.enabled ? reads[index].status.firstCheck : 'off',
      running: SWEEP_KINDS.filter((kind) => reads[index].status.kinds[kind].running),
      ...(reads[index].dailyWaits ? { dailyWaits: reads[index].dailyWaits } : {}),
      ...(reads[index].lastCheckAt ? { lastCheckAt: reads[index].lastCheckAt } : {}),
      ...(notRun[index] > 0 ? { checksNotRun: notRun[index] } : {}),
      ...(reads[index].message ? { message: reads[index].message } : {}),
      ...(reads[index].notJudged ? { notJudged: true } : {}),
      ...(reads[index].notJudged && reads[index].judgedAt ? { judgedAt: reads[index].judgedAt } : {}),
    })),
    timeZone: first.timeZone,
    currency: first.currency,
    customerId: first.customerId,
    generatedAt: now.toISOString(),
  };
}
