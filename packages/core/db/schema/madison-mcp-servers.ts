import { boolean, char, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type { CustomProblem, RuledTool } from '@madison/chat-tools';
import { newDatabaseId } from '../../api/database-id';
import { requiredTimestamps, workspaceColumn, workspaceRowSecurity } from '../schema-helpers';

/**
 * A person's own MCP servers (MADISON_CUSTOM_MCP). The address and the headers are not here: they are sealed in `madison_secrets`, as
 * `mcp-server-<id>-key` (madison/setup/mcp-servers.ts), because an address can hold a key too. What a server says (`tools`) is
 * data from outside.
 */
export const madisonMcpServers = pgTable(
  'madison_mcp_servers',
  {
    id: char({ length: 24 })
      .primaryKey()
      .$defaultFn(() => newDatabaseId()),
    /** For the agent it is `custom-<name>`. */
    name: text().notNull(),
    enabled: boolean().notNull().default(true),
    /** The host of the address, for the page. */
    host: text().notNull(),
    /** Whether a key or another header is stored. */
    hasKey: boolean().notNull(),
    /** The owner said that this server is on their own network, so a private address may be used. */
    ownNetwork: boolean().notNull().default(false),
    /** The tools of the last test that worked, each with the owner's rule. */
    tools: jsonb().$type<RuledTool[]>().notNull(),
    checkedAt: timestamp().notNull(),
    /** Why the last test did not work; null when it did. */
    problem: text().$type<CustomProblem>(),
    ...requiredTimestamps(),
    ...workspaceColumn(),
  },
  (table) => [workspaceRowSecurity(), uniqueIndex('madison_mcp_servers_workspace_name_idx').on(table.workspaceId, table.name)],
);

export type MadisonMcpServerRow = typeof madisonMcpServers.$inferSelect;
