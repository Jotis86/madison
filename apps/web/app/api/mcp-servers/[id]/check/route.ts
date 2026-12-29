import { NextResponse } from 'next/server';

import { getDb } from '@madison/core/db';
import { checkMcpServer } from '@madison/core/madison';

import { parseParams, type Segment } from '@/libs/api/params';
import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { mcpServerParamsSchema, requireMcpServersChange } from '@/libs/setup/mcp-servers-api';

export const maxDuration = 60;

/** Asks the server for its tools again. A check that does not work is no error: the answer has the server with its problem. */
export const POST = withApiErrors('mcp-servers', async (request: Request, segment: Segment) => {
  await requireMcpServersChange(request);
  const { id } = await parseParams(segment, mcpServerParamsSchema);
  return NextResponse.json(await checkMcpServer(getDb, id), { headers: NO_STORE });
});
