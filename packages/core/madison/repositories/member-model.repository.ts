import { and, eq } from 'drizzle-orm';

import { madisonState } from '../../db/schema/madison-state';
import type { MadisonDb } from '../types';

/** Whether the members of a hosted workspace can choose the model of their chats, in one row of `madison_state`. No ad account has this id. */
const ROW = 'install:member-model';
const t = madisonState;

/** They can, until an owner says that they cannot. */
export async function readMembersChooseModel(db: MadisonDb, workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ values: t.pendingFindings })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.customerId, ROW)))
    .limit(1);
  return row?.values?.choose !== 'off';
}

export async function saveMembersChooseModel(db: MadisonDb, workspaceId: string, on: boolean): Promise<void> {
  const pendingFindings = { choose: on ? 'on' : 'off' };
  await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings })
    .onConflictDoUpdate({ target: [t.workspaceId, t.customerId], set: { pendingFindings, updatedAt: new Date() } });
}
