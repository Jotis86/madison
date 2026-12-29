import { createHash, randomBytes } from 'node:crypto';

import { z } from 'zod';

import { OPENROUTER_KEY_LIMIT_USD } from '../providers/openrouter';
import { openRouterBase } from './change-provider';

type Env = Record<string, string | undefined>;

const EXCHANGE_TIMEOUT_MS = 15_000;
const answerSchema = z.object({ key: z.string().min(1).max(600) });

const secretText = () => randomBytes(32).toString('base64url');

/** What a sign-in needs until the person comes back: `state` names it in the address of the way back, `verifier` proves who asked (PKCE). */
export const newOpenRouterSignIn = () => ({ state: secretText(), verifier: secretText() });

/** OpenRouter's page where the person lets Madison have a key of their account, with a proposed limit. */
export function openRouterSignInUrl({ callbackUrl, verifier }: { callbackUrl: string; verifier: string }, env: Env = process.env): string {
  const url = new URL('/auth', openRouterBase(env));
  url.search = new URLSearchParams({
    callback_url: callbackUrl,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    key_label: 'Madison',
    limit: String(OPENROUTER_KEY_LIMIT_USD),
  }).toString();
  return url.toString();
}

/** The key for the code of the way back, or null when OpenRouter gives none. The answer is in no log: it is the key. */
export async function exchangeOpenRouterCode(
  { code, verifier }: { code: string; verifier: string },
  { env = process.env, fetchImpl = fetch }: { env?: Env; fetchImpl?: typeof fetch } = {},
): Promise<string | null> {
  try {
    const response = await fetchImpl(`${openRouterBase(env)}/api/v1/auth/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
      redirect: 'error',
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return answerSchema.parse(await response.json()).key;
  } catch {
    return null;
  }
}
