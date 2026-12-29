import { NextResponse } from 'next/server';

import { tellAgentOfMcpServers } from '@madison/core/madison';

import { NO_STORE, withApiErrors } from '@/libs/api/route';
import { requireMcpServersChange } from '@/libs/setup/mcp-servers-api';

/** "Try again" after a change that the agent service did not hear of (`heard` false): it takes the servers as they are stored. */
export const POST = withApiErrors('mcp-servers', async (request: Request) => {
  await requireMcpServersChange(request);
  return NextResponse.json(await tellAgentOfMcpServers(), { headers: NO_STORE });
});
