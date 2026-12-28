import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { BYTE_ORDER_MARK, stringifyCsvRecords } from '@madison/core/csv';
import { getDb } from '@madison/core/db';
import { MADISON_PLATFORM_NAMES, madisonTimeZoneOf } from '../config';
import { sentenceEnum } from '../format';
import { countEvents, listEvents } from '../repositories/events.repository';
import { accountDateTime } from '../schedule';
import type { MadisonChangesExportQuery } from '../schemas';
import type { ChangedField, ChangeItem } from '../types';
import { changeFilters, describeChanges, type KnownNames } from './list-changes';

const EVENTS_PER_READ = 1000;
/** The whole file is in memory, so a longer list gives none. */
const MAX_CHANGES = 100_000;

function fieldLine({ label, from, to }: ChangedField): string {
  if (from !== null && to !== null) return `${label}: ${from} → ${to}`;
  return to !== null ? `${label}: ${to}` : `${label}: ${from} (removed)`;
}

function toRecord({ change, timeZone }: { change: ChangeItem; timeZone: string }): string[] {
  return [
    accountDateTime({ now: new Date(change.at), timeZone }),
    change.actor ?? '',
    change.campaign ?? '',
    change.adGroup ?? '',
    change.text,
    [...change.fields.map(fieldLine), ...change.notes].join('\n'),
    sentenceEnum(change.operation),
    change.resourceType ? sentenceEnum(change.resourceType) : '',
    change.client ? sentenceEnum(change.client) : '',
    change.origin === 'platform' ? MADISON_PLATFORM_NAMES[change.platform] : change.origin === 'automation' ? 'Automation' : 'Staff',
    change.movesSpend ? 'yes' : 'no',
  ];
}

/** Gives each part away as it goes out, so the file is in memory once. */
const streamOf = (parts: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    pull(controller) {
      const part = parts.shift();
      if (part) controller.enqueue(part);
      else controller.close();
    },
  });

/** Every account change behind the filters of the Changes tab, newest first, as a CSV a spreadsheet opens. It throws for more than `MAX_CHANGES`. */
export async function exportChanges(
  query: MadisonChangesExportQuery & { workspaceId: string; now?: Date },
): Promise<ReadableStream<Uint8Array>> {
  const db = getDb();
  const filter = changeFilters(query).picked;
  if ((await countEvents(db, filter)) > MAX_CHANGES)
    throw new ApiError({
      code: ErrorCodes.RANGE_TOO_LARGE,
      message: 'This list has more than 100,000 changes. Choose a shorter period or add a filter, then download again.',
    });
  // The clock of the person who looks, as on the page; the header names it.
  const timeZone = query.timeZone ?? madisonTimeZoneOf(query.platform);
  const header = [
    `Date & time (${timeZone})`,
    'User',
    'Campaign',
    'Ad group',
    'Change',
    'Details',
    'Action',
    'Object',
    'Tool',
    'Made by',
    'Budget or bidding',
  ];
  const encoder = new TextEncoder();
  const lines = (records: string[][]) => stringifyCsvRecords(records, { guardFormulas: true });
  const names: KnownNames = new Map();
  // Bytes, not one long text: a text with one letter outside Latin-1 takes two bytes for each letter in memory.
  const parts = [encoder.encode(BYTE_ORDER_MARK + lines([header]))];
  // Only the lines stay in memory: the changes of one read are gone when the next ones come. Each read goes on after the last change of
  // the one before it: a change that a check adds in between would move the rest by one, and a line would be in the file twice.
  let after: { at: Date; id: string } | undefined;
  for (;;) {
    const events = await listEvents(db, { ...filter, limit: EVENTS_PER_READ, after });
    if (events.length === 0) return streamOf(parts);
    const changes = await describeChanges(db, { workspaceId: query.workspaceId, events, names });
    parts.push(encoder.encode(lines(changes.map((change) => toRecord({ change, timeZone })))));
    if (events.length < EVENTS_PER_READ) return streamOf(parts);
    const { at, id } = events.at(-1)!;
    after = { at, id };
  }
}
