import { and, desc, eq, gte, inArray, or, type SQL, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { madisonAuthUsers } from '../../db/schema/madison-auth';
import { madisonAudit } from '../../db/schema/madison-tenancy';
import { type MadisonStagedAdChange, parseConfirmedAdChange } from '../services/agent-client';
import type { MadisonQueries } from '../types';
import { fieldsOf, nameOfTarget } from './pushed-changes';

/**
 * The ad changes that a person confirmed, as they stand by the audit log. A confirm is a row `ad_change.decided`. A long write has a second row
 * once it ended (`ad_change.ended`), and a person can take a failed one out of the list (`ad_change.dismissed`). The newest row of a change says
 * how it stands, and a success stays one whatever comes after it.
 */

/** The app's database or the scheduler's, with the one query more that these lists need. */
export type ConfirmedChangesDb = MadisonQueries & Pick<NodePgDatabase, 'selectDistinctOn'>;

const { action, createdAt, detail } = madisonAudit;
const fieldOf = (name: string) => sql<string | null>`${detail} ->> ${sql.raw(`'${name}'`)}`;
const changeId = sql<string>`${detail} ->> 'changeId'`;

// The rows of the other actions have other details, and Postgres may read this before the action.
const status = sql`case when ${detail} ->> 'status' ~ '^[0-9]{3}$' then (${detail} ->> 'status')::int else 0 end`;
// The status says it only for a row with no outcome: a discard, or one from before. A 502 of then can be a failure or no answer.
const outcome = sql<string>`coalesce(${detail} ->> 'outcome', case when (${status}) between 200 and 299 then 'pushed'
  when (${status}) in (500, 502, 504) then 'unknown' else 'failed' end)`;
const isDecided = eq(action, 'ad_change.decided');
const isApprove = sql`${detail} ->> 'decision' = 'approve'`;
/** A refusal before the confirm, or one that left the change staged, has no reason in its row. */
const counts = sql`(${outcome} <> 'failed' or ${detail} ->> 'reason' is not null)`;
const isConfirm = and(isDecided, isApprove, counts);

/**
 * Zernio ends a job that did not end by itself after an hour. One that is still in progress so long after its confirm has nobody to ask, as after a
 * change of the Zernio login: nobody can say how it ended, and a person can dismiss it. It is still asked for, and an answer counts.
 */
const NO_ANSWER_AFTER = sql.raw(`interval '3 hours'`);
const noAnswerAt = sql`${createdAt} + ${NO_ANSWER_AFTER}`;
const isOverdue = sql`(${outcome} = 'in_progress' and ${noAnswerAt} < (now() at time zone 'utc'))`;

const state = sql<string>`case ${action} when 'ad_change.dismissed' then 'dismissed' when 'ad_change.ended' then ${detail} ->> 'outcome'
  else case when not ${isApprove} then 'discarded' when ${isOverdue} then 'unknown' else ${outcome} end end`;
/**
 * The end of a confirm counts at the time of that confirm: one that is read late hides no newer confirm and no Dismiss. The cast is the type of
 * the id: Postgres reads the row by its key only then.
 */
const countsFrom = sql`coalesce(case when ${action} = 'ad_change.ended' then
  (select confirm_row.created_at from ${madisonAudit} confirm_row where confirm_row.id = (${detail} ->> 'confirmId')::char(24)) end, ${createdAt})`;
// A decision that Zernio took says more than one with no clear answer: a discard that worked shows that the change was not confirmed.
const isDone = sql`(${state}) in ('pushed', 'discarded')`;

interface Scope {
  workspaceId: string;
  sessionId?: string;
  /** Reads by the index on the workspace and the time. */
  since?: Date;
  /** How a change stands without its Dismiss, which only takes it out of the list. */
  dismissedToo?: boolean;
}

/** One row for each confirmed change: its confirm, and the row that says how it stands. */
function standing(db: Pick<ConfirmedChangesDb, 'selectDistinctOn'>, { workspaceId, sessionId, since, dismissedToo = false }: Scope) {
  const inScope = (which: SQL | undefined) =>
    and(
      eq(madisonAudit.workspaceId, workspaceId),
      since && gte(createdAt, since),
      sessionId === undefined ? undefined : sql`${detail} ->> 'chatId' = ${sessionId}`,
      which,
    );
  const confirm = db
    .selectDistinctOn([changeId], {
      id: madisonAudit.id,
      changeId: changeId.as('change_id'),
      chatId: fieldOf('chatId').as('chat_id'),
      outcome: outcome.as('confirm_outcome'),
      jobId: fieldOf('jobId').as('job_id'),
      change: sql<unknown>`${detail} -> 'change'`.as('change'),
      adAccountId: sql<string | null>`${detail} -> 'change' ->> 'adAccountId'`.as('ad_account_id'),
      actorUserId: madisonAudit.actorUserId,
      createdAt: madisonAudit.createdAt,
    })
    .from(madisonAudit)
    .where(inScope(isConfirm))
    .orderBy(changeId, desc(sql`(${outcome}) = 'pushed'`), desc(createdAt), desc(madisonAudit.id))
    .as('confirm');
  const last = db
    .selectDistinctOn([changeId], {
      changeId: changeId.as('last_change_id'),
      action: action,
      state: state.as('state'),
      reason: fieldOf('reason').as('reason'),
      at: sql<Date>`case when ${isDecided} and ${isOverdue} then ${noAnswerAt} else ${createdAt} end`.mapWith(createdAt).as('stands_since'),
    })
    .from(madisonAudit)
    .where(
      inScope(
        or(
          inArray(action, dismissedToo ? ['ad_change.ended'] : ['ad_change.ended', 'ad_change.dismissed']),
          isConfirm,
          // A discard with no clear answer says nothing about a confirm before it.
          and(isDecided, sql`${detail} ->> 'decision' = 'reject'`, sql`(${outcome}) = 'pushed'`),
        ),
      ),
    )
    .orderBy(changeId, desc(isDone), desc(countsFrom), desc(sql`${action} = 'ad_change.ended'`), desc(createdAt), desc(madisonAudit.id))
    .as('last');
  return { confirm, last };
}

export interface ConfirmedChangeRow {
  id: string;
  changeId: string;
  /** When a person confirmed it. */
  at: Date;
  /** The address of the person, or the internal id of the owner of an install (`whoIs`); null when the account is gone. */
  by: string | null;
  /** `pushed`: Zernio says that it is on the ad network. `unknown`: nobody can say. */
  outcome: 'pushed' | 'in_progress' | 'failed' | 'unknown';
  /** Why it failed and what to do, for a person. */
  reason: string | null;
  /** Null on a row from before the values were kept. */
  change: MadisonStagedAdChange | null;
  valuesLeftOut: number;
}

const OUTCOMES = ['pushed', 'in_progress', 'failed', 'unknown'] as const;

/**
 * The confirmed changes of one chat that stand as one of `states`, newest first, with one more than `limit` when there are more. A change is
 * there once.
 */
async function listConfirmed(
  db: Reader,
  { states, limit, offset = 0, ...scope }: Scope & { states: readonly ConfirmedChangeRow['outcome'][]; limit: number; offset?: number },
): Promise<ConfirmedChangeRow[]> {
  const { confirm, last } = standing(db, scope);
  const rows = await db
    .select({
      id: confirm.id,
      changeId: confirm.changeId,
      state: last.state,
      reason: last.reason,
      change: confirm.change,
      at: confirm.createdAt,
      by: madisonAuthUsers.email,
    })
    .from(confirm)
    .innerJoin(last, eq(last.changeId, confirm.changeId))
    .leftJoin(madisonAuthUsers, eq(madisonAuthUsers.id, confirm.actorUserId))
    .where(inArray(last.state, [...states]))
    .orderBy(desc(confirm.createdAt), desc(confirm.id))
    .limit(limit + 1)
    .offset(offset);
  return rows.map(({ state: stands, change, ...row }) => {
    const { valuesLeftOut } = fieldsOf(change);
    const kept = change ? parseConfirmedAdChange({ ...fieldsOf(change), id: row.changeId }) : null;
    return {
      ...row,
      outcome: OUTCOMES.find((known) => known === stands) ?? 'unknown',
      change: kept && { ...kept, targetName: nameOfTarget(kept) },
      valuesLeftOut: typeof valuesLeftOut === 'number' ? valuesLeftOut : 0,
    };
  });
}

type InChat = { workspaceId: string; sessionId: string; limit: number };
type Reader = Pick<ConfirmedChangesDb, 'select' | 'selectDistinctOn'>;

/** Only what Zernio says is done. */
export const listPushedChanges = (db: Reader, input: InChat & { offset: number }) => listConfirmed(db, { ...input, states: ['pushed'] });

/** The confirmed ones that are not done: in progress, failed, or with no known result. */
export const listOpenChanges = (db: Reader, input: InChat) => listConfirmed(db, { ...input, states: ['in_progress', 'failed', 'unknown'] });

const DAY_MS = 24 * 60 * 60 * 1000;
/** Zernio keeps a change for 30 days, so an older confirm is not asked for, and its chat has no mark. */
export const monthBefore = (now: Date): Date => new Date(now.getTime() - 30 * DAY_MS);

export interface OpenConfirmRow {
  /** The row of the confirm. */
  id: string;
  changeId: string;
  chatId: string | null;
  jobId: string | null;
  adAccountId: string | null;
  at: Date;
}

/** The confirms that nobody has read the end of, those in progress first. Also a dismissed one: a success wins over the Dismiss. */
export async function listOpenConfirms(db: Reader, { limit, ...scope }: Scope & { since: Date; limit: number }): Promise<OpenConfirmRow[]> {
  const { confirm, last } = standing(db, scope);
  const isOpen = inArray(confirm.outcome, ['in_progress', 'unknown']);
  const hasEnd = sql`${confirm.id} in (select ended.detail ->> 'confirmId' from ${madisonAudit} ended where ended.workspace_id = ${scope.workspaceId}
    and ended.created_at >= ${sql.param(scope.since, createdAt)} and ended.action = 'ad_change.ended' and ended.detail ->> 'confirmId' is not null)`;
  return db
    .select({
      id: confirm.id,
      changeId: confirm.changeId,
      chatId: confirm.chatId,
      jobId: confirm.jobId,
      adAccountId: confirm.adAccountId,
      at: confirm.createdAt,
    })
    .from(confirm)
    .innerJoin(last, eq(last.changeId, confirm.changeId))
    .where(and(isOpen, inArray(last.state, ['in_progress', 'unknown', 'dismissed']), sql`not ${hasEnd}`))
    .orderBy(desc(sql`${last.state} = 'in_progress'`), desc(confirm.createdAt), desc(confirm.id))
    .limit(limit);
}

/**
 * The chats with a confirmed change that failed, or whose result is unknown, and that nobody dismissed; a failed one says more. One with no known
 * result counts only when it was seen in progress: the result of an older one was gone before anybody could read it.
 */
export async function chatsWithAdTrouble(
  db: Reader,
  scope: { workspaceId: string; since: Date },
): Promise<Map<string, 'failed' | 'unknown'>> {
  const { confirm, last } = standing(db, scope);
  const rows = await db
    .select({ chatId: confirm.chatId, hasFailed: sql<boolean>`bool_or(${last.state} = 'failed')` })
    .from(confirm)
    .innerJoin(last, eq(last.changeId, confirm.changeId))
    .where(or(eq(last.state, 'failed'), and(eq(last.state, 'unknown'), eq(confirm.outcome, 'in_progress'))))
    .groupBy(confirm.chatId);
  return new Map(rows.flatMap(({ chatId, hasFailed }) => (chatId ? [[chatId, hasFailed ? 'failed' : 'unknown'] as const] : [])));
}

/** How the confirmed changes of a chat stand, those in progress first and then the newest news: what the agent is told, also of one that a person dismissed. */
export async function listNews(
  db: Reader,
  { limit, ...scope }: Scope & { sessionId: string; since: Date; limit: number },
): Promise<{ changeId: string; state: string; reason: string | null; change: MadisonStagedAdChange | null; at: Date }[]> {
  const { confirm, last } = standing(db, { ...scope, since: undefined, dismissedToo: true });
  // The column says how a time is written: without it the driver sends the clock of this computer.
  const isSince = (date: Date) => gte(last.at, sql.param(date, createdAt));
  const rows = await db
    .select({ changeId: confirm.changeId, state: last.state, reason: last.reason, change: confirm.change, at: last.at })
    .from(confirm)
    .innerJoin(last, eq(last.changeId, confirm.changeId))
    .where(
      or(
        and(inArray(last.state, ['pushed', 'failed', 'unknown']), isSince(scope.since)),
        // A job ends after an hour at the latest: a row that nobody could read for a day says nothing.
        and(eq(last.state, 'in_progress'), isSince(new Date(Date.now() - DAY_MS))),
      ),
    )
    .orderBy(desc(sql`${last.state} = 'in_progress'`), desc(last.at))
    .limit(limit);
  return rows.map(({ change, ...row }) => ({
    ...row,
    change: change ? parseConfirmedAdChange({ ...fieldsOf(change), id: row.changeId }) : null,
  }));
}

/** How one change of a chat stands; null when nobody confirmed it there. */
export async function stateOfConfirmed(
  db: Reader,
  { changeId: id, ...scope }: { workspaceId: string; sessionId: string; changeId: string },
): Promise<string | null> {
  const { confirm, last } = standing(db, scope);
  const [row] = await db
    .select({ state: last.state })
    .from(confirm)
    .innerJoin(last, eq(last.changeId, confirm.changeId))
    .where(eq(confirm.changeId, id));
  return row?.state ?? null;
}

/** The changes with a row that says how they ended, among these confirms. */
export async function endedConfirms(
  db: Pick<MadisonQueries, 'select'>,
  { workspaceId, ids, since }: { workspaceId: string; ids: string[]; since: Date },
): Promise<Set<string>> {
  const rows = await db
    .select({ id: sql<string>`${detail} ->> 'confirmId'` })
    .from(madisonAudit)
    .where(
      and(
        eq(madisonAudit.workspaceId, workspaceId),
        gte(createdAt, since),
        eq(action, 'ad_change.ended'),
        inArray(sql`${detail} ->> 'confirmId'`, ids),
      ),
    );
  return new Set(rows.map(({ id }) => id));
}
