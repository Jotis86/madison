import { withWorkspace } from '@madison/core/db/client';
import { readChatModels } from '@madison/core/madison';
import { type MembersDb, roleOf } from '@madison/core/madison/members/members';
import type { ChatModelMenu } from '@madison/core/madison/providers/chat-models';

import type { requireStaffApi } from '@/libs/auth';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { isSelfHosted } from '@/libs/setup/self-hosted';

type Staff = Awaited<ReturnType<typeof requireStaffApi>>;

/** The routes that change a key ask the same (`requireSettingsChange`): an owner of a hosted workspace, or the one person of a self-hosted Madison. */
async function mayConnect({ workspaceId, userId }: Staff): Promise<boolean> {
  if (!isCloudMode()) return isSelfHosted();
  return (await withWorkspace(workspaceId, (db) => roleOf(db as unknown as MembersDb, workspaceId, userId))) === 'owner';
}

/** What the model button of the chat box shows to this person, of one chat or (without `sessionId`) of a new one. Never a key. */
export async function chatModelMenu(staff: Staff, sessionId?: string): Promise<ChatModelMenu> {
  const { workspaceId, userId } = staff;
  const [menu, connects] = await Promise.all([readChatModels({ workspaceId, userId, sessionId }), mayConnect(staff)]);
  return connects ? menu : { ...menu, connectable: [] };
}
