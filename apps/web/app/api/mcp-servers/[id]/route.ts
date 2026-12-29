import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { removeMcpServer, updateMcpServer } from '@madison/core/madison';

import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { mcpServerParamsSchema, requireMcpServersChange } from '@/libs/setup/mcp-servers-api';

/** Turns a server on or off (`enabled`), or sets the rule of its tools (`rules`). */
export const PATCH = withApiErrors('mcp-servers', async (request: Request, segment: Segment) => {
  await requireMcpServersChange(request);
  const { id } = await parseParams(segment, mcpServerParamsSchema);
  return NextResponse.json(await updateMcpServer(getDb, id, await readJsonBody(request)), { headers: NO_STORE });
});

/** Removes a server with its key. */
export const DELETE = withApiErrors('mcp-servers', async (request: Request, segment: Segment) => {
  await requireMcpServersChange(request);
  const { id } = await parseParams(segment, mcpServerParamsSchema);
  return NextResponse.json(await removeMcpServer(getDb, id), { headers: NO_STORE });
});
