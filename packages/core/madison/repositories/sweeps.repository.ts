import { and, desc, eq, gt, gte, inArray, isNotNull, lt, max, min, ne, sql } from 'drizzle-orm';
import { inCustomers, type CustomerScope } from './customer-scope';
import { type FacebookCheck, madisonSweeps } from '../../db/schema/madison-sweeps';
import type { MadisonDb, MissingDays, SweepKind, SweepReport, SweepRow, SweepStatus, SweepSummary, SweepTrigger } from '../types';

/**
 * Takes the sweep lock: inserts the running row of a sweep and returns its id, or null when a sweep of the same kind on the
 * same account is already running. The unique index `madison_sweeps_running_idx` decides, so two callers at the same time
 * never both get an id.
 */
export async function insertRunningSweep(
  db: MadisonDb,
  {
    workspaceId,
    kind,
    trigger,
    customerId,
    startedAt,
  }: {
    workspaceId: string;
    kind: SweepKind;
    trigger: SweepTrigger;
    customerId: string;
    startedAt: Date;
  },
): Promise<string | null> {
  const values = { workspaceId, kind, trigger, customerId, startedAt, status: 'running' as const };
  try {
    const [row] = await db
      .insert(madisonSweeps)
      .values(values)
      .onConflictDoNothing({
        target: [madisonSweeps.workspaceId, madisonSweeps.customerId, madisonSweeps.kind],
        where: sql`${madisonSweeps.status} = 'running'`,
      })
      .returning({ id: madisonSweeps.id });
    return row?.id ?? null;
  } catch (error) {
    if (!isMissingLockIndex(error)) throw error;
    // A database that a person migrates by hand may not have migration 0014 yet: the old lock, a read and then an insert,
    // keeps the sweeps running until it does.
    if (await findRunningSweep(db, { workspaceId, kind, customerId })) return null;
    const [row] = await db.insert(madisonSweeps).values(values).returning({ id: madisonSweeps.id });
    return row.id;
  }
}

/** Postgres's answer to an ON CONFLICT whose unique index does not exist; Drizzle keeps it in the error's cause. */
const NO_MATCHING_CONSTRAINT = '42P10';

function isMissingLockIndex(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ((current as { code?: unknown }).code === NO_MATCHING_CONSTRAINT) return true;
  }
  return false;
}

export async function findRunningSweep(
  db: MadisonDb,
  { workspaceId, kind, customerId }: { workspaceId: string; kind: SweepKind; customerId: CustomerScope },
): Promise<SweepRow | null> {
  const [row] = await db
    .select()
    .from(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        inCustomers(madisonSweeps.customerId, customerId),
        eq(madisonSweeps.kind, kind),
        eq(madisonSweeps.status, 'running'),
      ),
    )
    .orderBy(desc(madisonSweeps.startedAt))
    .limit(1);
  return row ?? null;
}

/** A sweep still `running` past the worker's wall clock died without finishing; it is closed as failed so the kind can run again. */
export async function markAbandonedSweeps(
  db: MadisonDb,
  { workspaceId, customerId, olderThan, now }: { workspaceId: string; customerId: CustomerScope; olderThan: Date; now: Date },
): Promise<Array<Pick<SweepRow, 'id' | 'kind' | 'error'>>> {
  return db
    .update(madisonSweeps)
    .set({ status: 'failed', finishedAt: now, error: 'abandoned: still running past the worker wall clock' })
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        inCustomers(madisonSweeps.customerId, customerId),
        eq(madisonSweeps.status, 'running'),
        lt(madisonSweeps.startedAt, olderThan),
      ),
    )
    .returning({ id: madisonSweeps.id, kind: madisonSweeps.kind, error: madisonSweeps.error });
}

export async function finishSweep(
  db: MadisonDb,
  {
    workspaceId,
    sweepId,
    status,
    finishedAt,
    summary,
    report,
    error,
  }: {
    workspaceId: string;
    sweepId: string;
    status: Exclude<SweepStatus, 'running'>;
    finishedAt: Date;
    summary: SweepSummary | null;
    report: SweepReport | null;
    error: string | null;
  },
): Promise<void> {
  await db
    .update(madisonSweeps)
    .set({ status, finishedAt, summary, report, error })
    .where(and(eq(madisonSweeps.workspaceId, workspaceId), eq(madisonSweeps.id, sweepId)));
}

/** Finished runs that built a report since `since` (all of them when null), newest first. */
export async function listReportSweeps(
  db: MadisonDb,
  { workspaceId, customerId, since, limit }: { workspaceId: string; customerId: CustomerScope; since: Date | null; limit: number },
): Promise<Array<Pick<SweepRow, 'id' | 'customerId' | 'startedAt' | 'finishedAt' | 'report'> & { missing: MissingDays | null }>> {
  return db
    .select({
      id: madisonSweeps.id,
      customerId: madisonSweeps.customerId,
      startedAt: madisonSweeps.startedAt,
      finishedAt: madisonSweeps.finishedAt,
      report: madisonSweeps.report,
      // Of the whole summary, which can be long, only these days.
      missing: sql<MissingDays | null>`${madisonSweeps.summary} -> 'sources' -> 'campaign-economics' -> 'missing'`,
    })
    .from(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        inCustomers(madisonSweeps.customerId, customerId),
        eq(madisonSweeps.status, 'ok'),
        isNotNull(madisonSweeps.report),
        ...(since ? [gte(madisonSweeps.startedAt, since)] : []),
      ),
    )
    .orderBy(desc(madisonSweeps.startedAt), desc(madisonSweeps.id))
    .limit(limit);
}

/** When the newest sweep of any kind that ended well finished, for each ad account that has one. */
export async function findLastGoodSweeps(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: CustomerScope },
): Promise<Map<string, Date>> {
  const rows = await db
    .select({ customerId: madisonSweeps.customerId, finishedAt: max(madisonSweeps.finishedAt) })
    .from(madisonSweeps)
    .where(
      and(eq(madisonSweeps.workspaceId, workspaceId), inCustomers(madisonSweeps.customerId, customerId), eq(madisonSweeps.status, 'ok')),
    )
    .groupBy(madisonSweeps.customerId);
  return new Map(rows.flatMap((row) => (row.finishedAt ? [[row.customerId, row.finishedAt] as const] : [])));
}

/** When the first sweep of any kind that ended well started, for each ad account of the workspace that has one, also one that was replaced. */
export async function findFirstGoodSweeps(db: MadisonDb, { workspaceId }: { workspaceId: string }): Promise<Map<string, Date>> {
  const rows = await db
    .select({ customerId: madisonSweeps.customerId, startedAt: min(madisonSweeps.startedAt) })
    .from(madisonSweeps)
    .where(and(eq(madisonSweeps.workspaceId, workspaceId), eq(madisonSweeps.status, 'ok')))
    .groupBy(madisonSweeps.customerId);
  return new Map(rows.flatMap((row) => (row.startedAt ? [[row.customerId, row.startedAt] as const] : [])));
}

/** When the last daily check that ended well started, and the first one after it that did not. */
export async function findDailyGap(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: string },
): Promise<{ lastGood: Date | null; since: Date | null }> {
  const daily = and(eq(madisonSweeps.workspaceId, workspaceId), eq(madisonSweeps.customerId, customerId), eq(madisonSweeps.kind, 'daily'));
  const [good] = await db
    .select({ at: max(madisonSweeps.startedAt) })
    .from(madisonSweeps)
    .where(and(daily, eq(madisonSweeps.status, 'ok')));
  const lastGood = good?.at ?? null;
  const [missed] = await db
    .select({ at: min(madisonSweeps.startedAt) })
    .from(madisonSweeps)
    .where(and(daily, inArray(madisonSweeps.status, ['parked', 'failed']), ...(lastGood ? [gt(madisonSweeps.startedAt, lastGood)] : [])));
  return { lastGood, since: missed?.at ?? null };
}

/** What the last check of the ad account that did not fail says of its connection. */
async function noteOfConnection(
  db: MadisonDb,
  { workspaceId, customerId, note }: { workspaceId: string; customerId: string; note: 'stopped' | 'unlisted' },
): Promise<{ since: string } | null> {
  const [row] = await db
    .select({ summary: madisonSweeps.summary })
    .from(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        eq(madisonSweeps.customerId, customerId),
        inArray(madisonSweeps.status, ['ok', 'parked', 'skipped']),
      ),
    )
    .orderBy(desc(madisonSweeps.startedAt))
    .limit(1);
  return row?.summary?.[note] ?? null;
}

type AccountKey = { workspaceId: string; customerId: string };
/** Whether the checks of the ad account are stopped; null when they run. */
export const findStop = (db: MadisonDb, { workspaceId, customerId }: AccountKey) =>
  noteOfConnection(db, { workspaceId, customerId, note: 'stopped' });
/** Since when each check of the ad account finds that its connection is gone, before they stop. */
export const findUnlisted = (db: MadisonDb, { workspaceId, customerId }: AccountKey) =>
  noteOfConnection(db, { workspaceId, customerId, note: 'unlisted' });

/**
 * What the newest hourly check that says something of the login found: the ad platform refused it, or it gave the check the campaigns or the
 * changes, which ends what an older one stored (null). A check that failed for another reason says nothing.
 */
export async function findLoginEnded(
  db: MadisonDb,
  { workspaceId, customerId }: AccountKey,
): Promise<{ at: Date; connection: string; facebookCheck?: FacebookCheck } | null> {
  const [row] = await db
    .select({ at: madisonSweeps.startedAt, ended: sql<SweepSummary['loginEnded'] | null>`${madisonSweeps.summary}->'loginEnded'` })
    .from(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        eq(madisonSweeps.customerId, customerId),
        eq(madisonSweeps.kind, 'hourly'),
        sql`(${madisonSweeps.summary}->'loginEnded' is not null or 'ok' in (${madisonSweeps.summary}->'sources'->'campaigns'->>'status', ${madisonSweeps.summary}->'sources'->'change-events'->>'status'))`,
      ),
    )
    .orderBy(desc(madisonSweeps.startedAt))
    .limit(1);
  return row?.ended ? { at: row.at, ...row.ended } : null;
}

/** When the last check before `before` that read the changes of the ad account started: what came after it is not stored. */
export async function findChangesReadAt(
  db: MadisonDb,
  { workspaceId, customerId, before }: AccountKey & { before: Date },
): Promise<Date | null> {
  const [row] = await db
    .select({ at: madisonSweeps.startedAt })
    .from(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        eq(madisonSweeps.customerId, customerId),
        eq(madisonSweeps.kind, 'hourly'),
        lt(madisonSweeps.startedAt, before),
        sql`${madisonSweeps.summary}->'sources'->'change-events'->>'status' = 'ok'`,
      ),
    )
    .orderBy(desc(madisonSweeps.startedAt))
    .limit(1);
  return row?.at ?? null;
}

/** How many days one query of the campaign results could have at the last daily check, where all of them were too much; else null. */
export async function findPartDays(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: string },
): Promise<number | null> {
  const [row] = await db
    .select({ summary: madisonSweeps.summary })
    .from(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        eq(madisonSweeps.customerId, customerId),
        eq(madisonSweeps.kind, 'daily'),
        ne(madisonSweeps.status, 'running'),
      ),
    )
    .orderBy(desc(madisonSweeps.startedAt))
    .limit(1);
  return row?.summary?.sources['campaign-economics']?.partDays ?? null;
}

/** What the last good daily check of the ad account says of its reads: the scorecards of both reports come from it. */
export async function findLastDailyReads(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: string },
): Promise<Pick<SweepRow, 'summary' | 'report'> | null> {
  const [row] = await db
    .select({ summary: madisonSweeps.summary, report: madisonSweeps.report })
    .from(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        eq(madisonSweeps.customerId, customerId),
        eq(madisonSweeps.kind, 'daily'),
        eq(madisonSweeps.status, 'ok'),
      ),
    )
    .orderBy(desc(madisonSweeps.startedAt))
    .limit(1);
  return row ?? null;
}

/** Whether an hourly check of the ad account, among those still kept, said that Zernio had no hourly numbers for it. */
export async function hadNoHourlyNumbers(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: string },
): Promise<boolean> {
  const [row] = await db
    .select({ id: madisonSweeps.id })
    .from(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        eq(madisonSweeps.customerId, customerId),
        eq(madisonSweeps.kind, 'hourly'),
        sql`jsonb_path_exists(${madisonSweeps.summary}, '$.skipReasons.* ? (@ == "not-available")')`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Whether a daily check of the ad account, among those still kept, judged one of its alerts. */
export async function hasJudgedDaily(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: string },
): Promise<boolean> {
  const [row] = await db
    .select({ id: madisonSweeps.id })
    .from(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        eq(madisonSweeps.customerId, customerId),
        eq(madisonSweeps.kind, 'daily'),
        sql`jsonb_path_exists(${madisonSweeps.summary}, '$.checks.* ? (@ == "ran")')`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * What the start of the first daily check of an ad account asks. `firstGood`: when its first hourly check that ended well began.
 * `endedWell`: the last hourly check that ended did so. `daily`: a daily check ran or runs.
 */
export async function findFirstSweeps(
  db: MadisonDb,
  { workspaceId, customerId }: AccountKey,
): Promise<{ firstGood: Date | null; endedWell: boolean; daily: boolean }> {
  const of = (kind: SweepKind) =>
    and(eq(madisonSweeps.workspaceId, workspaceId), eq(madisonSweeps.customerId, customerId), eq(madisonSweeps.kind, kind));
  const [good] = await db
    .select({ startedAt: madisonSweeps.startedAt })
    .from(madisonSweeps)
    .where(and(of('hourly'), eq(madisonSweeps.status, 'ok')))
    .orderBy(madisonSweeps.startedAt)
    .limit(1);
  if (!good) return { firstGood: null, endedWell: false, daily: false };
  const [last] = await db
    .select({ status: madisonSweeps.status })
    .from(madisonSweeps)
    .where(and(of('hourly'), ne(madisonSweeps.status, 'running')))
    .orderBy(desc(madisonSweeps.startedAt))
    .limit(1);
  const [daily] = await db.select({ id: madisonSweeps.id }).from(madisonSweeps).where(of('daily')).limit(1);
  return { firstGood: good.startedAt, endedWell: last?.status === 'ok', daily: daily !== undefined };
}

/** Whether an hourly check of the ad account ended well before `before`. */
export async function hadGoodHourly(db: MadisonDb, { workspaceId, customerId, before }: AccountKey & { before: Date }): Promise<boolean> {
  const [row] = await db
    .select({ id: madisonSweeps.id })
    .from(madisonSweeps)
    .where(
      and(
        eq(madisonSweeps.workspaceId, workspaceId),
        eq(madisonSweeps.customerId, customerId),
        eq(madisonSweeps.kind, 'hourly'),
        eq(madisonSweeps.status, 'ok'),
        lt(madisonSweeps.startedAt, before),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * What the look for a missed daily check asks. `ran`: a daily check started at or after `since`, whatever became of it. `ever`: there is one of
 * any time. `known`: a check of any kind started before `planned`.
 */
export async function findDailySince(
  db: MadisonDb,
  { workspaceId, customerId, since, planned }: AccountKey & { since: Date; planned: Date },
): Promise<{ ran: boolean; ever: boolean; known: boolean }> {
  const account = and(eq(madisonSweeps.workspaceId, workspaceId), eq(madisonSweeps.customerId, customerId));
  const [daily] = await db
    .select({ at: max(madisonSweeps.startedAt) })
    .from(madisonSweeps)
    .where(and(account, eq(madisonSweeps.kind, 'daily')));
  const [before] = await db
    .select({ id: madisonSweeps.id })
    .from(madisonSweeps)
    .where(and(account, lt(madisonSweeps.startedAt, planned)))
    .limit(1);
  const last = daily?.at ?? null;
  return { ran: last !== null && last >= since, ever: last !== null, known: before !== undefined };
}

/** Per kind, the newest sweep (it may still be running) and the newest one that finished. */
export async function findLatestSweepsPerKind(
  db: MadisonDb,
  { workspaceId, customerId }: { workspaceId: string; customerId: CustomerScope },
): Promise<{
  latest: Partial<Record<SweepKind, SweepRow>>;
  finished: Partial<Record<SweepKind, SweepRow>>;
}> {
  const rows = await db
    .select()
    .from(madisonSweeps)
    .where(and(eq(madisonSweeps.workspaceId, workspaceId), inCustomers(madisonSweeps.customerId, customerId)))
    .orderBy(desc(madisonSweeps.startedAt))
    .limit(200);
  const latest: Partial<Record<SweepKind, SweepRow>> = {};
  const finished: Partial<Record<SweepKind, SweepRow>> = {};
  for (const row of rows) {
    latest[row.kind] ??= row;
    if (row.status !== 'running') finished[row.kind] ??= row;
  }
  return { latest, finished };
}

export async function findSweep(
  db: MadisonDb,
  { workspaceId, sweepId, customerId }: { workspaceId: string; sweepId: string; customerId: CustomerScope },
): Promise<SweepRow | null> {
  const [row] = await db
    .select()
    .from(madisonSweeps)
    .where(
      and(eq(madisonSweeps.workspaceId, workspaceId), eq(madisonSweeps.id, sweepId), inCustomers(madisonSweeps.customerId, customerId)),
    )
    .limit(1);
  return row ?? null;
}
