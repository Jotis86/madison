import { NextResponse } from 'next/server';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb } from '@madison/core/db';
import { customMcpOn, readMcpServersForAgent } from '@madison/core/madison';

import { requireBearerSecret } from '@/libs/api/bearer';
import { NO_STORE, withServiceErrors } from '@/libs/api/route';
import { selfHostedOnly } from '@/libs/api/self-hosted-only';

/**
 * The owner's own MCP servers that are on, with their addresses and headers, for the agent service: it has no database, and it alone
 * connects to them. The one place that gives them out, and only to the agent's callback token. The service reads the
 * words of the 404 ("stores no key", apps/server/src/zernio-key.ts): then it has no servers.
 */
export const GET = selfHostedOnly(
  withServiceErrors('internal/madison/mcp-servers', async (request: Request) => {
    requireBearerSecret(request, process.env.MADISON_AGENT_CALLBACK_TOKEN);
    if (!customMcpOn()) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'This Madison stores no key' });
    return NextResponse.json({ servers: await readMcpServersForAgent(getDb) }, { headers: NO_STORE });
  }),
);
