import { and, eq, sql } from 'drizzle-orm';

import { chatModelChoiceSchema } from '../chat/contract';
import { madisonState } from '../../db/schema/madison-state';
import type { ChatModelChoice } from '../providers/chat-models';
import type { MadisonDb } from '../types';

/** The model that each person chose last in a chat, in one row of `madison_state`, by user id. No ad account has this id. */
const ROW = 'install:chat-model';
const t = madisonState;

interface Person {
  workspaceId: string;
  userId: string;
}

/** Null when the person never chose one, and when what is stored is not a choice of this version. */
export async function readLastChatModel(db: MadisonDb, { workspaceId, userId }: Person): Promise<ChatModelChoice | null> {
  const [row] = await db
    .select({ values: t.pendingFindings })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.customerId, ROW)))
    .limit(1);
  const text = row?.values?.[userId];
  if (typeof text !== 'string') return null;
  try {
    return chatModelChoiceSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

export async function saveLastChatModel(
  db: MadisonDb,
  { workspaceId, userId }: Person,
  { provider, model }: ChatModelChoice,
): Promise<void> {
  const values = { [userId]: JSON.stringify({ provider, model }) };
  await db
    .insert(t)
    .values({ workspaceId, customerId: ROW, pendingFindings: values })
    .onConflictDoUpdate({
      target: [t.workspaceId, t.customerId],
      set: {
        pendingFindings: sql`coalesce(${t.pendingFindings}, '{}'::jsonb) || ${JSON.stringify(values)}::jsonb`,
        updatedAt: new Date(),
      },
    });
}
