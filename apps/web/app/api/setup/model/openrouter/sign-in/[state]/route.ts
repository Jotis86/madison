import { getDb } from '@madison/core/db';
import { logger } from '@madison/core/logger';
import { changeProviderKey, readProviderKeyStatus } from '@madison/core/madison';
import { exchangeOpenRouterCode } from '@madison/core/madison/setup/openrouter-sign-in';

import { loginAddress } from '@/libs/addresses';
import type { Segment } from '@/libs/api/params';
import { withApiErrors } from '@/libs/api/route';
import { SIGNED_OUT } from '@/libs/auth/sign-in-errors';
import { OPENROUTER_RETURN, type OpenRouterResult } from '@/libs/setup/openrouter-return';
import { endSignIn, recallSignIn } from '@/libs/setup/openrouter-sign-ins';
import { requireOpenRouter } from '@/libs/setup/require-openrouter';
import { requireSetupApi } from '@/libs/setup/require-setup-api';

export const maxDuration = 60;

const go = (to: string) =>
  new Response(null, { status: 303, headers: { Location: to, 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } });

/** The page of the app, with what came of the sign-in: one of our own words, never text of the address. */
function backTo(page: string, result: OpenRouterResult): Response {
  const [path, search] = page.split('?');
  const query = new URLSearchParams(search);
  query.set(OPENROUTER_RETURN, result);
  return go(`${path}?${query}`);
}

/**
 * OpenRouter sends the browser here after "Authorize", with a code, and after "Deny" with nothing. The state in the address names a sign-in
 * that this Madison started, and counts once. The key goes from OpenRouter to the server and into its sealed row: no page gets it.
 */
export const GET = withApiErrors(
  'setup/model/openrouter/sign-in/back',
  async (request: Request, { params }: Segment<{ state: string }>) => {
    requireOpenRouter();
    const { state } = await params;
    const signIn = recallSignIn(state);
    const { search, searchParams } = new URL(request.url);
    // The session is of the address that the person has open. PKCE makes the code useless to anybody else on the way.
    if (signIn && request.headers.get('host') !== new URL(signIn.origin).host)
      return go(`${signIn.origin}/api/setup/model/openrouter/sign-in/${state}${search}`);
    try {
      await requireSetupApi();
    } catch {
      return go(loginAddress({ error: SIGNED_OUT, next: signIn?.page ?? '/settings' }));
    }
    if (!signIn || !endSignIn(state)) return backTo(signIn?.page ?? '/settings', 'expired');
    const code = searchParams.get('code');
    if (!code) return backTo(signIn.page, 'denied');
    const key = await exchangeOpenRouterCode({ code, verifier: signIn.verifier });
    if (!key) return backTo(signIn.page, 'failed');
    try {
      const { canStore } = await readProviderKeyStatus(getDb, 'openrouter');
      await changeProviderKey(getDb, 'openrouter', { key }, { canStore });
      return backTo(signIn.page, 'connected');
    } catch (error) {
      // The name of the error only: its text could be of the database, which names the values of its query.
      logger.error('[setup/model/openrouter] the key of the sign-in was not saved', {
        error: error instanceof Error ? error.name : 'unknown',
      });
      return backTo(signIn.page, 'not-saved');
    }
  },
);
