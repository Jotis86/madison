import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { beforeAll, expect, it } from 'vitest';

// Real statements on the real migrations: what the list of changes and the review read of a campaign with "QA" in its name.

import { madisonAccounts } from '@madison/core/madison/config';
import { changeFilters } from '@madison/core/madison/feed/list-changes';
import { metaChangeEvent } from '@madison/core/madison/meta-activity';
import {
  countEvents,
  listChangesByOrigin,
  listEvents,
  listStaffChangedCampaignIds,
  writeChanges,
} from '@madison/core/madison/repositories/events.repository';
import type { MadisonDb } from '@madison/core/madison/types';

const pg = drizzle(new PGlite(), { casing: 'snake_case' });
const db = pg as unknown as MadisonDb;
const config = madisonAccounts().find(({ platform }) => platform === 'meta')!;
const { workspaceId, customerId } = config;
const NOW = new Date('2026-12-25T12:00:00Z');
const SINCE = new Date('2026-12-20T00:00:00Z');

/** A budget that a person changed, as a sweep reads it from Meta. */
const budgetChange = ({ name, campaignId, at }: { name: string; campaignId: string; at: string }) =>
  metaChangeEvent({
    row: {
      event_type: 'update_campaign_budget',
      event_time: `${at}+0000`,
      actor_id: '1',
      actor_name: 'Ana Example',
      application_id: '119211728144504',
      application_name: 'Power Editor',
      object_id: campaignId,
      object_name: name,
      object_type: 'CAMPAIGN_GROUP',
      extra_data: '{}',
    },
    eventTime: at.replace('T', ' '),
    objects: { adSetOfAd: new Map(), campaignOfAdSet: new Map(), adSetNames: new Map(), campaignNames: new Map([[campaignId, name]]) },
    config,
  });

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: fileURLToPath(new URL('../../../packages/core/drizzle', import.meta.url)) });
}, 60_000);

it('keeps an old change that is stored as a test out of the list and the review, and shows and reviews a new one', async () => {
  const QA = { name: 'QA - Doha - Search', campaignId: '500' };
  const old = budgetChange({ ...QA, at: '2026-12-22T10:00:00' });
  // As the release before stored it.
  old.change.activity!.automated = true;
  const events = [
    old,
    budgetChange({ ...QA, at: '2026-12-24T10:00:00' }),
    budgetChange({ name: 'zz-test', campaignId: '600', at: '2026-12-24T11:00:00' }),
  ];
  await writeChanges(db, { workspaceId, customerId, events, sweepId: null });

  const { picked } = changeFilters({ workspaceId, days: 7, now: NOW });
  const newOne = { campaignId: '500', at: new Date('2026-12-24T10:00:00Z') };
  const shown = (rows: Array<{ campaignId: string | null; at: Date }>) => rows.map(({ campaignId, at }) => ({ campaignId, at }));
  expect(shown(await listEvents(db, { ...picked, limit: 10 }))).toEqual([newOne]);
  expect(await countEvents(db, picked)).toBe(1);
  // Asked for, the old one is still there, with the test.
  const automation = changeFilters({ workspaceId, days: 7, origin: 'automation', now: NOW }).picked;
  expect(shown(await listEvents(db, { ...automation, limit: 10 }))).toEqual([
    { campaignId: '600', at: new Date('2026-12-24T11:00:00Z') },
    { campaignId: '500', at: new Date('2026-12-22T10:00:00Z') },
  ]);
  // The hourly review reads the changes of `staff`, and the alerts the campaigns that a person changed.
  const window = { workspaceId, customerId, since: SINCE };
  expect(shown(await listChangesByOrigin(db, { ...window, origin: 'staff', limit: 10 }))).toEqual([newOne]);
  expect(await listStaffChangedCampaignIds(db, window)).toEqual(['500']);
});
