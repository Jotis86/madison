import { and, eq, like, lt } from 'drizzle-orm';

import { madisonState } from '../../db/schema/madison-state';
import type { MadisonDb } from '../types';

/** The rows of `madison_state` with the uploads of a person (chat/chat-uploads.ts): this, then the id of the person. */
export const CHAT_UPLOADS = 'install:chat-uploads:';
/** So long a message can take an upload. */
export const UPLOAD_KEPT_MS = 24 * 60 * 60 * 1000;

/**
 * The lists of uploads of a workspace that no message can use any more. The addresses of sent files are in their messages. Each upload
 * does it, and the daily purge of a self-hosted Madison.
 */
export async function dropOldUploads(db: MadisonDb, { workspaceId, now }: { workspaceId: string; now: Date }): Promise<void> {
  await db
    .delete(madisonState)
    .where(
      and(
        eq(madisonState.workspaceId, workspaceId),
        like(madisonState.customerId, `${CHAT_UPLOADS}%`),
        lt(madisonState.updatedAt, new Date(now.getTime() - UPLOAD_KEPT_MS)),
      ),
    );
}
