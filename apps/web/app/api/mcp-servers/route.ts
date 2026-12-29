import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { addMcpServer, listMcpServers } from '@madison/core/madison';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { requireMcpServers, requireMcpServersChange } from '@/libs/setup/mcp-servers-api';

export const maxDuration = 60;

/** The owner's own MCP servers, with their tools and rules. Never a key, a header or a whole address. */
export const GET = withApiErrors('mcp-servers', async () => {
  await requireMcpServers();
  return NextResponse.json({ servers: await listMcpServers(getDb) }, { headers: NO_STORE });
});

/** Tests a server, and keeps it when it answers. */
export const POST = withApiErrors('mcp-servers', async (request: Request) => {
  await requireMcpServersChange(request);
  return NextResponse.json(await addMcpServer(getDb, await readJsonBody(request)), { status: 201, headers: NO_STORE });
});
