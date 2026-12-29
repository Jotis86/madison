import { NextResponse } from 'next/server';
import { z } from 'zod';

import { getDb } from '@madison/core/db';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { saveMembersChooseModel } from '@madison/core/madison/repositories/member-model.repository';

import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { isCloudMode } from '@/libs/auth/cloud-staff';
import { requireOwnerChange } from '@/libs/setup/require-setup-api';

const bodySchema = z.strictObject({ on: z.boolean() });

/**
 * Whether the members of the person's hosted workspace can choose the model of their chats (chat/chat-models.ts holds them to it). Only an
 * owner, from a page of this app. `GET /api/workspace/members` tells an owner how it is. A self-hosted Madison has one person (404 here).
 */
export const PUT = withApiErrors('settings/member-model', async (request: Request) => {
  if (!isCloudMode()) throw new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message: 'Not found' });
  const { workspaceId } = await requireOwnerChange(request);
  const input = await readJsonBody(request);
  const parsed = bodySchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  await saveMembersChooseModel(getDb(), workspaceId, parsed.data.on);
  return NextResponse.json({ membersChooseModel: parsed.data.on }, { headers: NO_STORE });
});
