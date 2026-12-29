import { isWorkspaceDeleted } from '@madison/core/db/workspace-deleted';
import { keepAdChangeEnds } from '@madison/core/madison/chat/ad-change-ends';
import type { ConfirmedChangesDb } from '@madison/core/madison/chat/confirmed-changes';
import { parseAdChangeResults } from '@madison/core/madison/services/agent-client';
import type { WorkspaceChatRpc } from '@madison/core/madison/workspace-chat-rpc';
import { errorForLog } from '@madison/errors';
import type { RunLogger } from '../run-scheduled';

type ResultsObject = Pick<WorkspaceChatRpc, 'adChangeResults'>;

/** So many workspaces at the same time, so that a slow one does not hold back the others. */
const AT_ONCE = 5;
/** The object asks Zernio for some changes, and each one can take some seconds. */
const CALL_MS = 30_000;
/** No new workspace starts after this time: the next hour asks for the others. */
const ROUND_MS = 3 * 60_000;

const inTime = async <T>(call: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`the workspace object did not answer in ${CALL_MS / 1000} s`)), CALL_MS);
  });
  try {
    return await Promise.race([call, late]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Each hour: how the confirmed ad changes ended that nobody looked at since. `workspaceIds` are the active ones, so nothing is read for a workspace that
 * staff suspended, and the object of a workspace with no open change is not called. One that fails does not hold back the others.
 */
export async function readAdChangeEnds({
  workspaceIds,
  inWorkspace,
  objectOf,
  logger,
  clock = Date.now,
}: {
  workspaceIds: () => Promise<string[]>;
  inWorkspace: (workspaceId: string) => <T>(run: (db: ConfirmedChangesDb) => Promise<T>) => Promise<T>;
  objectOf: (workspaceId: string) => ResultsObject;
  logger: Pick<RunLogger, 'info' | 'warn'>;
  clock?: () => number;
}): Promise<void> {
  const until = clock() + ROUND_MS;
  const all = await workspaceIds();
  // Each hour begins at another place of the list, so that it is not always the same ones that get no time.
  const start = all.length > 0 ? Math.floor(clock() / 3_600_000) % all.length : 0;
  const left = [...all.slice(start), ...all.slice(0, start)];
  let ended = 0;
  const worker = async () => {
    while (left.length > 0 && clock() < until) {
      const workspaceId = left.shift()!;
      try {
        ended += await keepAdChangeEnds({
          workspaceId,
          inWorkspace: inWorkspace(workspaceId),
          readResults: async (confirms) => parseAdChangeResults(await inTime(objectOf(workspaceId).adChangeResults(workspaceId, confirms))),
        });
      } catch (error) {
        if (isWorkspaceDeleted(error)) continue;
        logger.warn('The results of the confirmed ad changes were not read: the next hour asks again', {
          workspaceId,
          error: errorForLog(error),
        });
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  if (left.length > 0) logger.warn('Results of ad changes: no time for every workspace, the next hour goes on', { left: left.length });
  if (ended > 0) logger.info('Confirmed ad changes ended', { ended });
}
