import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { madisonAgentJobs } from '@madison/core/db/schema/madison-agent-jobs';
import { madisonSecrets } from '@madison/core/db/schema/madison-secrets';
import type { MadisonConfig } from '@madison/core/madison/config';
import { readFailedReview } from '@madison/core/madison/feed/failed-review';
import type { MadisonDb } from '@madison/core/madison/types';
import { type ModelErrorKind, modelErrorText } from '@madison/errors';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const HOUR = 60;
const NOON = Date.parse('2026-12-24T12:00:00Z');
const at = (minutes: number) => new Date(NOON + minutes * 60_000);
const account = { workspaceId: 'acme', customerId: '111', timeZone: 'UTC' } as MadisonConfig;
const NEXT = '2026-12-25T06:20:00.000Z';

let count = 0;
/** A job that began at `minutes` and took ten. */
const job = (minutes: number, more: object = {}) =>
  db.insert(madisonAgentJobs).values({
    id: `job${String(++count).padStart(21, '0')}`,
    workspaceId: 'acme',
    customerId: '111',
    kind: 'daily-review',
    sweepId: 'sweep0000000000000000001',
    params: {},
    reason: 'scheduled',
    candidates: [],
    requestedAt: at(minutes),
    finishedAt: at(minutes + 10),
    status: 'succeeded',
    outcome: { stored: 0, items: 1, skipped: 0 },
    ...more,
  });
const failed = (kind: ModelErrorKind, more: object = {}) => ({
  status: 'failed',
  outcome: { stored: 0, items: 0, skipped: 0, error: `${modelErrorText({ provider: 'claude', kind, run: 'job' })} (Error ID: ABCDEFGH)` },
  ...more,
});
const save = (name: string, minutes: number, workspaceId = 'acme') =>
  db.insert(madisonSecrets).values({ workspaceId, name, sealed: 'x', last4: 'abcd', updatedAt: at(minutes) });
const read = (minutes = 0) => readFailedReview(db, { account, nextAt: NEXT, now: at(minutes) });
const FAILED_AT = -5 * HOUR;

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);
beforeEach(async () => {
  await pg.execute(sql`delete from madison_agent_jobs`);
  await pg.execute(sql`delete from madison_secrets`);
});

describe('the failed daily review', () => {
  it('says why and since when: the first in a row that failed', async () => {
    await job(-72 * HOUR);
    await job(-48 * HOUR, failed('down'));
    await job(-24 * HOUR, failed('credit'));
    await job(FAILED_AT, failed('credit'));
    expect(await read()).toEqual({
      kind: 'no-review',
      reason: 'credit',
      provider: 'claude',
      since: at(-48 * HOUR).toISOString(),
      nextAt: NEXT,
    });
  });

  it('is gone after a good one, also when a later one of the same day failed', async () => {
    await job(FAILED_AT, failed('down'));
    await job(-HOUR);
    expect(await read()).toBeNull();
    await job(-20, failed('down'));
    expect(await read()).toBeNull();
    // On the next day there is none.
    expect(await read(24 * HOUR)).toMatchObject({ reason: 'down', since: at(-20).toISOString() });
  });

  it('is gone while the daily checks are off, and is there again when they are on', async () => {
    for (const kind of ['down', 'credit'] as const) {
      await pg.execute(sql`delete from madison_agent_jobs`);
      await job(FAILED_AT, failed(kind));
      expect(await readFailedReview(db, { account, nextAt: null, now: at(0) })).toBeNull();
      expect(await read()).toMatchObject({ reason: kind });
    }
  });

  it('waits while a review runs or gets its second try, for two hours', async () => {
    await job(-24 * HOUR, failed('overloaded'));
    await job(-119, { status: 'requested', finishedAt: null, outcome: null });
    expect(await read()).toBeNull();
    expect(await read(2)).toMatchObject({ reason: 'other', since: at(-24 * HOUR).toISOString() });
  });

  it('is of its own ad account, and not of a review that a person asked for', async () => {
    await job(FAILED_AT, failed('credit', { customerId: '222' }));
    await job(FAILED_AT, failed('credit', { kind: 'weekly-review' }));
    await job(FAILED_AT, failed('credit', { sweepId: null }));
    expect(await read()).toBeNull();
  });

  it.each(['anthropic-api-key', 'openai-api-key', 'gemini-api-key', 'model-endpoint-key', 'model-choice'])(
    'ends when %s is saved after it, when a person can end its reason',
    async (name) => {
      await job(FAILED_AT, failed('key'));
      await save(name, FAILED_AT);
      expect(await read()).not.toBeNull();
      await pg.execute(sql`delete from madison_secrets`);
      await save(name, FAILED_AT + 11);
      expect(await read()).toBeNull();
      await pg.execute(sql`delete from madison_agent_jobs`);
      await job(FAILED_AT, failed('down'));
      expect(await read()).not.toBeNull();
    },
  );

  it('does not end with another value, or with the key of another workspace', async () => {
    await job(FAILED_AT, failed('key'));
    await save('zernio-api-key', 0);
    await save('anthropic-api-key', 0, 'other');
    expect(await read()).not.toBeNull();
  });

  it('ends when a model answered another job of the workspace, and not with a review that had nothing to look at', async () => {
    const hourly = { kind: 'hourly-triage', customerId: '222' };
    await job(FAILED_AT, failed('credit'));
    await job(-24 * HOUR, hourly);
    await job(-2 * HOUR, { ...hourly, outcome: { stored: 0, items: 0, skipped: 0 } });
    await job(-2 * HOUR, { ...hourly, workspaceId: 'other' });
    await job(-2 * HOUR, { ...hourly, ...failed('credit') });
    expect(await read()).not.toBeNull();
    await job(-HOUR, { ...hourly, outcome: { stored: 0, items: 0, skipped: 2 } });
    expect(await read()).toBeNull();
  });

  it('stays after another good job when nobody can end its reason', async () => {
    await job(FAILED_AT, failed('overloaded'));
    await job(-HOUR, { kind: 'hourly-triage' });
    expect(await read()).toMatchObject({ reason: 'overloaded' });
  });
});
