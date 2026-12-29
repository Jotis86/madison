import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { customMcpOn } from '@madison/core/madison';

import { requireSetupApi, requireSetupChange } from './require-setup-api';

const requireOn = () => {
  if (!customMcpOn()) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Not found' });
};

/** The routes of a person's own MCP servers: the owner of a self-hosted Madison, and only where MADISON_CUSTOM_MCP turns them on. */
export async function requireMcpServers(): Promise<void> {
  await requireSetupApi();
  requireOn();
}

/** The same for a change, from a page of this app. */
export async function requireMcpServersChange(request: Request): Promise<void> {
  await requireSetupChange(request);
  requireOn();
}

export const mcpServerParamsSchema = z.object({ id: z.string().regex(/^[a-f0-9]{24}$/, 'This is no id of a server') });
