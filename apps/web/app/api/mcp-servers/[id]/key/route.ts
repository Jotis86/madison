import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { checkMcpServer } from '@madison/core/madison';

import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { mcpServerParamsSchema, requireMcpServersChange } from '@/libs/setup/mcp-servers-api';

export const maxDuration = 60;

/** Puts a new key and headers in place of all the ones before, when the server takes them. No route sends them back. */
export const PUT = withApiErrors('mcp-servers', async (request: Request, segment: Segment) => {
  await requireMcpServersChange(request);
  const { id } = await parseParams(segment, mcpServerParamsSchema);
  return NextResponse.json(await checkMcpServer(getDb, id, { replace: await readJsonBody(request) }), { headers: NO_STORE });
});
