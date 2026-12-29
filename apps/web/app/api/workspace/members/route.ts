import { listPeople, signInWaysOf } from '@madison/core/madison/members/members';
import { readMembersChooseModel } from '@madison/core/madison/repositories/member-model.repository';
import type { MadisonDb } from '@madison/core/madison/types';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { cloudSignIn } from '@/libs/auth/config';
import { asMembersAnswer, membersCaller } from '@/libs/members';

/**
 * The members of the caller's workspace and its open invites, for the Members section of Settings. Any member may read them. An owner
 * also reads how each one has signed in, once there is more than Google (MADISON_SIGN_IN), and whether the members can choose the model.
 */
export const GET = withApiErrors('workspace/members', async () => {
  const caller = await membersCaller();
  try {
    const people = await caller.inWorkspace(async (db) => {
      const found = await listPeople(db, caller.workspaceId, caller.userId);
      if (found.you !== 'owner') return found;
      const membersChooseModel = await readMembersChooseModel(db as unknown as MadisonDb, caller.workspaceId);
      if (cloudSignIn() === 'google') return { ...found, membersChooseModel };
      const ways = await signInWaysOf(db, caller.workspaceId);
      return {
        ...found,
        membersChooseModel,
        members: found.members.map((member) => ({ ...member, signedInWith: ways.get(member.userId) ?? [] })),
      };
    });
    return Response.json({ ...people, me: caller.userId }, { headers: NO_STORE });
  } catch (error) {
    throw asMembersAnswer(error);
  }
});
