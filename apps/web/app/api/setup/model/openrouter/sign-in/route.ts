import { NextResponse } from 'next/server';
import { z } from 'zod';

import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb } from '@madison/core/db';
import { readProviderKeyStatus } from '@madison/core/madison';
import { providerKeyInSettings } from '@madison/core/madison/setup/change-provider';
import { openRouterSignInUrl } from '@madison/core/madison/setup/openrouter-sign-in';

import { returnAddress } from '@/libs/addresses';
import { NO_STORE, readJsonBody, withApiErrors, zodToApiError } from '@/libs/api/route';
import { rememberSignIn } from '@/libs/setup/openrouter-sign-ins';
import { requireOpenRouter } from '@/libs/setup/require-openrouter';
import { requireSetupChange } from '@/libs/setup/require-setup-api';

export const maxDuration = 30;

const startSchema = z.strictObject({ page: z.string().max(2000) });

const refuse = (status: 409 | 503, message: string) => new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status, message });

/**
 * The address of OpenRouter's page where the owner signs in. The way back is a route of this Madison, and the browser comes back to the page
 * that the person started from. OpenRouter takes `localhost` as the address of a computer of one's own, so the way back names it;
 * the route there goes on to the address that the person has open.
 */
export const POST = withApiErrors('setup/model/openrouter/sign-in', async (request: Request) => {
  const origin = await requireSetupChange(request);
  requireOpenRouter();
  const input = await readJsonBody(request);
  const parsed = startSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error, { input });
  if (await providerKeyInSettings('openrouter'))
    throw refuse(409, 'Madison’s settings have OPENROUTER_API_KEY (in .env), and it wins over a sign-in.');
  if (!(await readProviderKeyStatus(getDb, 'openrouter')).canStore)
    throw refuse(503, 'Madison can store no key: MADISON_SECRET_KEY is not set.');
  const { state, verifier } = rememberSignIn({ origin, page: returnAddress(parsed.data.page) ?? '/settings' });
  const back = new URL(`/api/setup/model/openrouter/sign-in/${state}`, origin);
  back.hostname = 'localhost';
  return NextResponse.json({ url: openRouterSignInUrl({ callbackUrl: back.toString(), verifier }) }, { headers: NO_STORE });
});
