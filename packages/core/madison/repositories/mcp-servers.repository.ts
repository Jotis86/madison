import { and, asc, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { CUSTOM_LIMITS, type RuledTool } from '@madison/chat-tools';
import { madisonMcpServers, type MadisonMcpServerRow } from '../../db/schema/madison-mcp-servers';
import { recordAudit } from '../audit-log';
import { workspaceContext } from '../workspace-context';
import type { MadisonDb } from '../types';
import { deleteSecretIn, putSecretIn } from './secrets.repository';

const t = madisonMcpServers;

/** The row of `madison_secrets` with a server's address and headers. It ends in `-key`, so each change of it is audited. */
export const mcpSecretName = (id: string): string => `mcp-server-${id}-key`;

const isRow = (workspaceId: string, id: string) => and(eq(t.workspaceId, workspaceId), eq(t.id, id));

export const listMcpServerRows = (db: MadisonDb, workspaceId: string): Promise<MadisonMcpServerRow[]> =>
  db.select().from(t).where(eq(t.workspaceId, workspaceId)).orderBy(asc(t.name)).limit(CUSTOM_LIMITS.servers);

export async function findMcpServerRow(db: MadisonDb, workspaceId: string, id: string): Promise<MadisonMcpServerRow | null> {
  const [row] = await db.select().from(t).where(isRow(workspaceId, id)).limit(1);
  return row ?? null;
}

type NewServer = Pick<MadisonMcpServerRow, 'id' | 'name' | 'host' | 'hasKey' | 'ownNetwork' | 'tools' | 'checkedAt'>;

/** A new server with its sealed address and headers, both or none. `full` and `taken`: nothing was written. */
export async function insertMcpServer(
  db: MadisonDb,
  { workspaceId, server, sealed }: { workspaceId: string; server: NewServer; sealed: string },
): Promise<'added' | 'full' | 'taken'> {
  return db.transaction(async (tx) => {
    // One add at a time in a workspace: two at one moment would not count each other.
    await (tx as unknown as Pick<NodePgDatabase, 'execute'>).execute(
      sql`select pg_advisory_xact_lock(hashtext('madison_mcp_servers'), hashtext(${workspaceId}))`,
    );
    const [row] = await tx
      .insert(t)
      .values({ ...server, workspaceId })
      .onConflictDoNothing()
      .returning({ id: t.id });
    if (!row) return 'taken' as const;
    const all = await tx.select({ id: t.id }).from(t).where(eq(t.workspaceId, workspaceId));
    if (all.length > CUSTOM_LIMITS.servers) {
      await tx.delete(t).where(isRow(workspaceId, server.id));
      return 'full' as const;
    }
    await putSecretIn(tx, { workspaceId, name: mcpSecretName(server.id), sealed, last4: '' });
    return 'added' as const;
  });
}

/**
 * Changes one server, with an audit row for each tool that gets another rule. `change` gets the row as it is under a lock, so that two changes at one moment do not lose one of them. `sealed`: its new
 * address and headers. Null when there is no such server.
 */
export async function changeMcpServer(
  db: MadisonDb,
  { workspaceId, id, sealed }: { workspaceId: string; id: string; sealed?: string },
  change: (row: MadisonMcpServerRow) => Partial<Pick<MadisonMcpServerRow, 'enabled' | 'hasKey' | 'checkedAt' | 'problem'>> & {
    tools?: RuledTool[];
  },
): Promise<MadisonMcpServerRow | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(t).where(isRow(workspaceId, id)).for('update');
    if (!row) return null;
    const [changed] = await tx
      .update(t)
      .set({ ...change(row), updatedAt: new Date() })
      .where(isRow(workspaceId, id))
      .returning();
    if (sealed !== undefined) await putSecretIn(tx, { workspaceId, name: mcpSecretName(id), sealed, last4: '' });
    const before = new Map(row.tools.map((tool) => [tool.name, tool.rule]));
    for (const { name, rule } of changed?.tools ?? []) {
      if (!before.has(name) || before.get(name) === rule) continue;
      const detail = { what: 'mcp-tool-rule', server: row.name, tool: name, rule };
      await recordAudit(tx, { workspaceId, action: 'settings.changed', actorUserId: workspaceContext()?.userId ?? null, detail });
    }
    return changed ?? null;
  });
}

/** Removes a server with its address and headers. False when there was none. */
export async function deleteMcpServer(db: MadisonDb, { workspaceId, id }: { workspaceId: string; id: string }): Promise<boolean> {
  return db.transaction(async (tx) => {
    const gone = await tx.delete(t).where(isRow(workspaceId, id)).returning({ id: t.id });
    if (gone.length === 0) return false;
    await deleteSecretIn(tx, { workspaceId, name: mcpSecretName(id) });
    return true;
  });
}
