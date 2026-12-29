import { NextResponse } from 'next/server';
import { z } from 'zod';

import { errorForLog } from '@madison/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { ApiError } from '@madison/core/api/errors';
import { getDb } from '@madison/core/db/client';
import { logger } from '@madison/core/logger';
import { asksAboutRules } from '@madison/core/madison/user-rules/contract';
import { readRulesBeforeDelete } from '@madison/core/madison/user-rules/rules-before-delete';

import { NO_STORE, readJsonBody, withApiErrors } from '@/libs/api/route';
import { choose, earlierData } from '@/libs/setup/earlier-data';
import { requireSetupApi, requireSetupChange } from '@/libs/setup/require-setup-api';

/**
 * "Start fresh" needs the word typed in the confirm: the page says what it deletes. `rules`: the person chose that the rules in Zernio
 * which change ads without asking, or which Madison cannot read, go on.
 */
const bodySchema = z.discriminatedUnion('choice', [
  z.object({ choice: z.literal('keep') }),
  z.object({ choice: z.literal('fresh'), confirm: z.literal('delete'), rules: z.literal('keep').optional() }),
]);

const conflict = (message: string) => new ApiError({ code: ErrorCodes.INVALID_RESOURCE_STATE, status: 409, message });

/** Without that choice, no rule may go on that changes ads without asking: also for a page that is open since long, or was changed. */
async function rulesAreSettled(): Promise<void> {
  const { setupWaits, choice } = earlierData() ?? { setupWaits: false, choice: null };
  // `choose` refuses these, and says why: Zernio is not asked for that.
  if (!setupWaits || choice) return;
  const found = await readRulesBeforeDelete(getDb).catch((error: unknown) => {
    logger.warn('[setup] the rules were not read before a fresh start', { error: errorForLog(error) });
    return null;
  });
  if (!found) throw conflict('Nothing was deleted: Madison could not read your rules in Zernio. Try again.');
  if (asksAboutRules(found)) throw conflict('Nothing was deleted: rules in Zernio can still change your ads. Choose what happens to them.');
}

/** What goes on in Zernio after a fresh start, for the question in the window. An error: Madison cannot read the rules now. */
export const GET = withApiErrors('setup/earlier-data', async () => {
  await requireSetupApi();
  if (!earlierData()) throw conflict('There is no earlier data to choose about.');
  return NextResponse.json(await readRulesBeforeDelete(getDb), { headers: NO_STORE });
});

/**
 * The owner's answer about the data of an earlier Madison: keep it, or start fresh. Signed in, from a page of this app. Nothing is
 * deleted here: `scripts/setup`, which waits in the terminal, reads the answer and deletes the data itself.
 */
export const POST = withApiErrors('setup/earlier-data', async (request: Request) => {
  await requireSetupChange(request);
  const parsed = bodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success)
    throw new ApiError({
      code: ErrorCodes.INVALID_FIELD_VALUE,
      status: 400,
      message: 'Type delete to confirm that the earlier data goes for good.',
    });
  if (parsed.data.choice === 'fresh' && parsed.data.rules !== 'keep') await rulesAreSettled();
  const result = choose(parsed.data.choice);
  if (result === 'no_question') throw conflict('There is no earlier data to choose about.');
  if (result === 'answered') throw conflict('You chose already. Reload the page.');
  if (result === 'not_waiting')
    throw conflict(
      'The set-up in your terminal does not wait any more, so nothing was deleted. Reload the page to see how to start fresh.',
    );
  return NextResponse.json({ earlierData: earlierData() }, { headers: NO_STORE });
});
