import { getDb } from '@madison/core/db';
import { compareProblems, isTriageProblem } from '../decide-triage';
import { JOB_LOOKUPS } from '../jobs/lookups';
import { missingDaysOf } from '../missing-days';
import { sumFigures, toReportCampaignRow } from '../report-figures';
import { listNotes } from '../repositories/campaign-notes.repository';
import { countFeedItemFeedback, findLatestFeedItem } from '../repositories/feed-items.repository';
import { listLiveProblems } from '../repositories/findings.repository';
import { listScorecardsForDate } from '../repositories/scorecards.repository';
import { findLastDailyReads, findSweep } from '../repositories/sweeps.repository';
import { shiftDate } from '../schedule';
import type { MadisonPlatform } from '../config';
import type { MadisonWatchlistEntry } from '../../db/schema/madison-feed-items';
import type {
  CheckKey,
  MissingDays,
  ReviewedChangeOrigin,
  FindingRow,
  RuleSkipReason,
  SweepRow,
  FeedbackStats,
  ReportCampaignRow,
  ReportFigures,
} from '../types';
import { canNumbersGrow } from './ad-numbers';
import { findAccountJob } from './job-account';
import {
  daysAgo,
  jobAccount,
  jobNotes,
  readChanges,
  readJobFindings,
  type Change,
  type JobAccount,
  type JobFinding,
  type JobNote,
  type OpenAlert,
} from './read-hourly-triage-input';

const PROBLEMS_SHOWN = 10;
const CHANGES_PER_ORIGIN = 10;
const CHANGES_READ_PER_ORIGIN = 100;
const CAMPAIGNS_SHOWN = 40;
const DAILY_CHANGES_DAYS = 2;
const WEEKLY_CHANGES_DAYS = 7;
const IMPORTANT_RESOURCES = new Set(['CAMPAIGN_BUDGET', 'CONVERSION_ACTION']);

interface SignalCount {
  checkKey: FindingRow['checkKey'];
  severity: FindingRow['severity'];
  count: number;
}

export interface ReportSnapshotInput {
  kind: 'daily' | 'weekly';
  /** The last day of the week the figures cover. */
  date: string;
  account: JobAccount;
  figures: ReportFigures | null;
  /** Madison read that whole week, and no campaign ran in it. False with no figures: she has no numbers of it. */
  nothingRan: boolean;
  /** The days before that week that the ad platform did not send; null when all were read. */
  missingDays: MissingDays | null;
  /** The alerts of a daily check that were not judged yet, because they are new. Empty in a weekly report. */
  notJudgedYet: CheckKey[];
  /** A Google ad account in its first hours: Zernio can still read it, so numbers and days can be missing. */
  numbersMayGrow: boolean;
  /** The campaigns that delivered in that week, biggest spender first. */
  campaigns: ReportCampaignRow[];
  /** The most urgent live problems; the rest are in `signalCounts` and one query away. */
  findings: JobFinding[];
  signalCounts: SignalCount[];
  /** Only what moves spend, the budgets, the conversion goals and campaigns created or removed. */
  changes: Record<ReviewedChangeOrigin, Change[]>;
  previous: { date: string; headline: string; watchlist: MadisonWatchlistEntry[] } | null;
  notes: JobNote[];
  openAlerts: OpenAlert[];
  feedbackStats: FeedbackStats;
  lookups: typeof JOB_LOOKUPS;
}

const isImportantChange = (change: Change) =>
  change.movesSpend ||
  (change.resourceType !== null && IMPORTANT_RESOURCES.has(change.resourceType)) ||
  (change.resourceType === 'CAMPAIGN' && change.operation !== 'UPDATE');

/** Whether that daily check read the week ending on `date` of every campaign, so that a campaign with no numbers did not run. */
const readWholeWeek = (
  sweep: Pick<SweepRow, 'summary' | 'report'> | null,
  { platform, date }: { platform: MadisonPlatform; date: string },
) => {
  const { 'campaign-economics': economics, 'impression-share-week': shares } = sweep?.summary?.sources ?? {};
  const isOfWeek = sweep?.report?.kind === 'daily' && sweep.report.date === date;
  // The scorecards of Google wait for both.
  const isWhole = economics?.status === 'ok' && economics.leftOut === 0 && !economics.unseen;
  return isOfWeek && isWhole && (platform === 'meta' || shares?.status === 'ok');
};

/** A new alert has its first run soon. A read that failed is something else. */
const notJudgedYetOf = (sweep: Pick<SweepRow, 'summary'> | null): CheckKey[] =>
  (Object.entries(sweep?.summary?.skipReasons ?? {}) as Array<[CheckKey, RuleSkipReason]>).flatMap(([check, reason]) =>
    reason === 'first-run' ? [check] : [],
  );

function countSignals(rows: FindingRow[]): SignalCount[] {
  const counts = new Map<string, SignalCount>();
  for (const { checkKey, severity } of rows) {
    const key = `${checkKey}:${severity}`;
    counts.set(key, { checkKey, severity, count: (counts.get(key)?.count ?? 0) + 1 });
  }
  return [...counts.values()];
}

/**
 * What a `daily-review` or `weekly-review` job reads: the snapshot of the week ending on `date` (the account's figures and one row per
 * delivering campaign), the most urgent problems, the changes that matter and Madison's own last report. Everything else is a lookup away.
 * All of the account the job belongs to; a `customerId` the job does not belong to finds nothing. Null when the job does not exist.
 * On Meta the conversions are leads (the account's `leadActions`), the CPA the cost per lead, and there is no impression share.
 */
export async function readReportSnapshotInput({
  kind,
  jobId,
  date,
  customerId: asked,
  now = new Date(),
}: {
  kind: 'daily' | 'weekly';
  jobId: string;
  date: string;
  customerId?: string;
  now?: Date;
}): Promise<ReportSnapshotInput | null> {
  const db = getDb();
  const found = await findAccountJob(db, { jobId, customerId: asked });
  if (!found) return null;
  const { job, account } = found;
  const customerId = account.customerId;
  // The job's own workspace: every read below stays in it.
  const { workspaceId } = job;
  const scoredDate = kind === 'daily' ? shiftDate(date, -account.conversionLagDays) : date;
  const since = daysAgo(now, kind === 'daily' ? DAILY_CHANGES_DAYS : WEEKLY_CHANGES_DAYS);
  const [scorecards, live, previous, notes, feedbackStats, staff, platform, dailySweep, canGrow] = await Promise.all([
    listScorecardsForDate(db, { workspaceId, customerId, date: scoredDate }),
    listLiveProblems(db, { workspaceId, customerId }),
    findLatestFeedItem(db, { workspaceId, customerId, kind: kind === 'daily' ? 'brief' : 'weekly' }),
    listNotes(db, { workspaceId, customerId }),
    countFeedItemFeedback(db, { workspaceId, customerId }),
    readChanges(db, { workspaceId, customerId, origin: 'staff', since, limit: CHANGES_READ_PER_ORIGIN }),
    readChanges(db, { workspaceId, customerId, origin: 'platform', since, limit: CHANGES_READ_PER_ORIGIN }),
    kind === 'weekly'
      ? findLastDailyReads(db, { workspaceId, customerId })
      : job.sweepId
        ? findSweep(db, { workspaceId, sweepId: job.sweepId, customerId })
        : null,
    canNumbersGrow(db, { workspaceId, customerId, platform: account.platform, now }),
  ]);
  const problems = live.filter((row) => isTriageProblem(row, account)).sort(compareProblems);
  const shown = problems.slice(0, PROBLEMS_SHOWN);
  const { findings, openAlerts } = await readJobFindings(db, {
    workspaceId,
    sweepId: job.sweepId,
    customerId,
    rows: shown,
    whyOf: () => null,
  });
  const figures = sumFigures({ rows: scorecards, to: scoredDate });
  return {
    kind,
    date: scoredDate,
    account: jobAccount(now, account),
    figures,
    nothingRan: !figures && !canGrow && readWholeWeek(dailySweep, { platform: account.platform, date: scoredDate }),
    missingDays: missingDaysOf(dailySweep),
    notJudgedYet: kind === 'daily' ? notJudgedYetOf(dailySweep) : [],
    numbersMayGrow: canGrow,
    campaigns: scorecards
      .map(toReportCampaignRow)
      .sort((a, b) => b.spend - a.spend)
      .slice(0, CAMPAIGNS_SHOWN),
    findings,
    signalCounts: countSignals(live.filter((row) => !shown.some((problem) => problem.id === row.id))),
    changes: {
      staff: staff.filter(isImportantChange).slice(0, CHANGES_PER_ORIGIN),
      platform: platform.filter(isImportantChange).slice(0, CHANGES_PER_ORIGIN),
    },
    previous: previous ? { date: previous.period, headline: previous.title, watchlist: previous.writeup?.watchlist ?? [] } : null,
    notes: jobNotes(notes),
    openAlerts,
    feedbackStats,
    lookups: JOB_LOOKUPS,
  };
}
