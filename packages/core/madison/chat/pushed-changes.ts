import { isCredentialName } from '@madison/errors/redact';

import { redactLogFields } from '../../api/redact-log-fields';
import type { AuditDetail } from '../audit-log';
import type { MadisonStagedAdChange } from '../services/agent-client';

/**
 * What a row `ad_change.decided` of the audit log keeps of a confirm: what came of it (`outcome`), and the change with its old and new values as
 * the server read them right before. It has no word of the chat. The lists come from these rows (chat/confirmed-changes.ts).
 */

/**
 * What came of a confirm by its own answer. `in_progress`: the job of a long write runs, and its end is read later. `unknown`: Zernio gave no
 * clear answer, or wrote a part of it. `failed`: it was refused, or its job failed; the reason says what is there.
 */
type ConfirmOutcome = 'pushed' | 'in_progress' | 'unknown' | 'failed';

export const fieldsOf = (value: unknown) => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

/** The ids that a failed create names in its details: the objects it made, unless `removed`. */
const MADE_IDS = ['campaignId', 'adGroupId', 'assetGroupId', 'adId', 'budgetResourceName'];

/** Whether the details of a failed write say that a part of it is on the ad network, or may be. */
function leftAPart({ details, creates }: { details: unknown; creates: boolean }): boolean {
  const { appliedFields, createdObjects, unconfirmedWrite, removed, ...rest } = fieldsOf(details);
  if (Array.isArray(appliedFields) && appliedFields.length > 0) return true;
  if (unconfirmedWrite) return true;
  if (Array.isArray(createdObjects) && createdObjects.some((object) => fieldsOf(object).cleanup === 'left_behind')) return true;
  // The details of an edit name the object that it is about.
  return creates && removed !== true && MADE_IDS.some((key) => Boolean(rest[key]));
}

/** `pushed` only for a success that Zernio stated. `change`: what the confirm was sent for, null when it was not sent or is not known. */
export function confirmOutcomeOf({
  status,
  body,
  change,
}: {
  status: number;
  body: unknown;
  change: { creates: boolean } | null;
}): ConfirmOutcome {
  if (status >= 200 && status < 300) return 'pushed';
  const { code, details, error } = fieldsOf(body);
  // Zernio lost track of the write: the status is that of a refusal.
  if (code === 'change_outcome_unknown' || status === 408) return 'unknown';
  // Some items of its list are written, and the words name the others.
  if (code === 'change_partly_applied') return 'failed';
  const hasJob = fieldsOf(details).jobId !== undefined;
  // An older agent service names the job without the code.
  if (code === 'change_in_progress' || (status === 504 && hasJob)) return 'in_progress';
  // The job of a long write ended with an error. The words say what it left.
  if (status === 502 && hasJob) return 'failed';
  if (leftAPart({ details, creates: change?.creates ?? false })) return 'unknown';
  if (status < 500 || code === 'platform_api_error') return 'failed';
  // Refused before the confirm: another one runs, or the values of now could not be read. A page of a proxy has no such words.
  if (status === 503 && change === null && error) return 'failed';
  return 'unknown';
}

/**
 * Whether a refused confirm needs one more look: nobody read Zernio's status of the change after it, so it can be staged as before, or have ended.
 * It stands as `unknown` until the next look. The words of a job and of a list that is partly written say it themselves.
 */
export const isUnsettled = ({
  status,
  body,
  change,
  changeStatus,
}: {
  status: number;
  body: unknown;
  change: object | null;
  changeStatus: string | null;
}) => change !== null && changeStatus === null && fieldsOf(body).code !== 'change_partly_applied' && !(status === 502 && jobIdOf(body));

/** Zernio's status of a change that a refused confirm left as it was: it still waits for a person, or another confirm has it. */
const NOT_TAKEN: readonly unknown[] = ['staged', 'pending_approval', 'confirming', 'confirmed'];

/**
 * Whether the list of the chat shows this failure: the confirm was sent, and the change ended with it. A change that is still staged stands in
 * the list by itself. One with no known status is `isUnsettled`.
 */
export const endedAsFailed = ({
  body,
  change,
  changeStatus,
}: {
  body: unknown;
  change: object | null;
  changeStatus: string | null;
}): boolean => change !== null && (fieldsOf(body).code === 'change_partly_applied' || !NOT_TAKEN.includes(changeStatus));

/** The job that a confirm started, from its answer. */
export function jobIdOf(body: unknown): string | null {
  const { jobId } = fieldsOf(fieldsOf(body).details);
  return typeof jobId === 'string' ? jobId : null;
}

/**
 * The most that one row keeps: a text, all values together (as JSON), and how many values. A list of 1,000 keywords fits, and so does a
 * campaign with its ad sets and ads.
 */
const MAX_TEXT = 5_000;
const MAX_VALUES_SIZE = 100_000;
const MAX_VALUES = 1_000;
const MAX_NAME = 300;

/** Postgres takes no NUL and no half of a character in jsonb. */
const plainText = (text: string, max: number): string => {
  const cut = text.length > max ? `${text.slice(0, max)}…` : text;
  return cut.replace(/\0|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');
};

function plainValue(value: unknown): unknown {
  if (typeof value === 'string') return plainText(value, MAX_TEXT);
  if (Array.isArray(value)) return value.map(plainValue);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [plainText(key, MAX_NAME), plainValue(inner)]));
}

export const reasonText = (text: string): string => plainText(text, 1_000);
const nameOrNull = (text: string | null): string | null => (text === null ? null : plainText(text, MAX_NAME));

/**
 * The value with its credentials masked: by the name of the value or of a part of it, and inside links. The texts of a list are read one by
 * one: two keywords, "reset password" and "windows 11", are no header with its value.
 */
function masked(name: string, value: unknown): unknown {
  if (typeof value !== 'object' || value === null || isCredentialName(name)) return fieldsOf(redactLogFields({ [name]: value }))[name];
  if (Array.isArray(value)) return value.map((item: unknown) => (Array.isArray(item) ? redactLogFields(item) : masked(name, item)));
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, masked(key, inner)]));
}

/** The name of the object that a change is about. A new one has it only in its own values, as its request gives it. */
export function nameOfTarget({ targetName, creates, diff }: Pick<MadisonStagedAdChange, 'targetName' | 'creates' | 'diff'>): string | null {
  if (targetName !== null || !creates) return targetName;
  const named = masked('name', diff.find(({ field }) => field === 'name')?.after);
  return typeof named === 'string' && named.trim() ? named.trim() : null;
}

/** The name, the ids and the values of a change for its row, with credentials masked. `valuesLeftOut`: how many did not fit. */
export function confirmedChangeDetail(change: MadisonStagedAdChange): AuditDetail {
  const { type, platform, adAccountId, targetId, creates, createdAt, request } = change;
  const diff: unknown[] = [];
  let size = 0;
  for (const entry of change.diff.slice(0, MAX_VALUES)) {
    // The name of a value says whether it is a credential, so it is masked under its own name.
    const field = entry.field.split('.').at(-1) || 'value';
    const { before, after, added, removed } = Object.fromEntries(
      (['before', 'after', 'added', 'removed'] as const)
        .filter((key) => entry[key] !== undefined)
        .map((key) => [key, plainValue(masked(field, entry[key]))]),
    );
    const kept = {
      field: plainText(entry.field, MAX_NAME),
      before: before ?? null,
      after: after ?? null,
      beforeAvailable: entry.beforeAvailable,
      ...(Array.isArray(added) ? { added } : {}),
      ...(Array.isArray(removed) ? { removed } : {}),
    };
    const more = JSON.stringify(kept).length;
    // One that is too large leaves room for the others.
    if (size + more > MAX_VALUES_SIZE) continue;
    size += more;
    diff.push(kept);
  }
  return {
    change: {
      type: plainText(type, MAX_NAME),
      platform: plainText(platform, MAX_NAME),
      adAccountId: plainText(adAccountId, MAX_NAME),
      targetId: nameOrNull(targetId),
      targetName: nameOrNull(nameOfTarget(change)),
      creates,
      createdAt: plainText(createdAt, MAX_NAME),
      ...(request
        ? {
            request: {
              operation: plainText(request.operation, MAX_NAME),
              method: plainText(request.method, MAX_NAME),
              path: plainText(request.path, MAX_NAME),
            },
          }
        : {}),
      diff,
      valuesLeftOut: change.diff.length - diff.length,
    },
  };
}
