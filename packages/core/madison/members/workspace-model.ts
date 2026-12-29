import type { MadisonDb } from '../types';
import { readMembersChooseModel } from '../repositories/member-model.repository';
import { roleOf, roleOfEmail } from './members';

/**
 * Whether the owner of a hosted workspace holds this person to the workspace's model: the choice of the members is off, and this is no owner.
 * Also of a person who is not in the workspace any more. Not asked for a self-hosted Madison, which has one person.
 */
export async function isHeldToWorkspaceModel(
  db: MadisonDb,
  workspaceId: string,
  who: { userId: string } | { email: string },
): Promise<boolean> {
  if (await readMembersChooseModel(db, workspaceId)) return false;
  const role = await ('email' in who ? roleOfEmail(db, workspaceId, who.email) : roleOf(db, workspaceId, who.userId));
  return role !== 'owner';
}
