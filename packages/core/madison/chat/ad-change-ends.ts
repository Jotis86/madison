import { recordAudit } from '../audit-log';
import type { AdChangeResult } from '../services/agent-client';
import { type ConfirmedChangesDb, endedConfirms, listOpenConfirms, monthBefore, type OpenConfirmRow } from './confirmed-changes';
import { reasonText } from './pushed-changes';

/** One call names at most so many; the agent service asks Zernio for fewer at a time. */
export const CONFIRMS_AT_ONCE = 50;

const ENDED = { done: 'pushed', failed: 'failed', unknown: 'unknown', not_sent: 'not_sent' } as const;
const endedAs = ({ state }: AdChangeResult) => (state in ENDED ? ENDED[state as keyof typeof ENDED] : null);

/**
 * Asks how the confirmed ad changes of a workspace stand that have not ended, and writes each end to the audit log, once. With none open it is one
 * read of the database, and nobody is asked. It only reads at Zernio, and never confirms. Returns how many ended.
 */
export async function keepAdChangeEnds({
  workspaceId,
  sessionId,
  inWorkspace,
  readResults,
}: {
  workspaceId: string;
  /** Only the confirms of this chat. */
  sessionId?: string;
  /** One short transaction of the workspace: none is open while Zernio is asked. */
  inWorkspace: <T>(run: (db: ConfirmedChangesDb) => Promise<T>) => Promise<T>;
  readResults: (confirms: { chatId: string; changeId: string; jobId: string | null }[]) => Promise<AdChangeResult[]>;
}): Promise<number> {
  const since = monthBefore(new Date());
  const open = await inWorkspace((db) => listOpenConfirms(db, { workspaceId, sessionId, since, limit: CONFIRMS_AT_ONCE }));
  const asked = open.flatMap(({ chatId, changeId, jobId }) => (chatId ? [{ chatId, changeId, jobId }] : []));
  if (asked.length === 0) return 0;
  const results = new Map((await readResults(asked)).map((result) => [result.changeId, result]));
  const ended = open.flatMap((confirm) => {
    const result = results.get(confirm.changeId);
    const outcome = result && endedAs(result);
    return result && outcome ? [{ confirm, outcome, reason: result.reason }] : [];
  });
  if (ended.length === 0) return 0;
  return inWorkspace(async (db) => {
    // Two pages can ask at the same time.
    const written = await endedConfirms(db, { workspaceId, ids: ended.map(({ confirm }) => confirm.id), since });
    const left = ended.filter(({ confirm }) => !written.has(confirm.id));
    for (const one of left) await recordAudit(db, { workspaceId, action: 'ad_change.ended', actorUserId: null, detail: endedDetail(one) });
    return left.length;
  });
}

const endedDetail = ({ confirm, outcome, reason }: { confirm: OpenConfirmRow; outcome: string; reason?: string }) => ({
  changeId: confirm.changeId,
  chatId: confirm.chatId,
  confirmId: confirm.id,
  outcome,
  ...(reason ? { reason: reasonText(reason) } : {}),
});
