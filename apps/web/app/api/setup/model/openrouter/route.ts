import { NextResponse } from 'next/server';
import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { tellAgentOpenRouterModel } from '@madison/core/madison/services/agent-client';
import { MODEL_ID_PATTERN } from '@madison/core/madison/providers/providers';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { readModelStatus } from '@/libs/setup/model-status';
import { requireOpenRouter } from '@/libs/setup/require-openrouter';
import { requireSetupChange } from '@/libs/setup/require-setup-api';

export const maxDuration = 60;

const actionSchema = z.strictObject({ action: z.enum(['test', 'read-only']), model: z.string().regex(MODEL_ID_PATTERN) });

/**
 * The tool test of the chosen model of OpenRouter: starts it again, or lets a model that did not pass it read and answer. The page names the
 * model that it shows, so a press on an old page changes nothing of a newer choice.
 */
export const POST = withApiErrors('setup/model/openrouter', async (request: Request) => {
  await requireSetupChange(request);
  requireOpenRouter();
  const input = await readJsonBody(request);
  const parsed = actionSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  if (!(await tellAgentOpenRouterModel(parsed.data)))
    throw new ApiError({
      code: ErrorCodes.INVALID_RESOURCE_STATE,
      status: 409,
      message: 'Another model is chosen now. Load the page again.',
    });
  return NextResponse.json({ model: await readModelStatus() }, { headers: NO_STORE });
});
