import { newOpenRouterSignIn } from '@madison/core/madison/setup/openrouter-sign-in';

/** OpenRouter keeps a code for 10 minutes. A person who makes an account there first needs more before that. */
const TTL_MS = 30 * 60 * 1000;
/** Far more than one person starts; the oldest go first. */
const MAX_PENDING = 20;

interface Pending {
  verifier: string;
  /** The address of Madison that the person has open: `127.0.0.1` and `localhost` do not share a session. */
  origin: string;
  /** The page of the app that the person started from. */
  page: string;
  until: number;
}

/** On the process, not in this module: Next can load the module once for the pages and once for the routes. */
const held = globalThis as { __madisonOpenRouterSignIns?: Map<string, Pending> };
const pending = (): Map<string, Pending> => (held.__madisonOpenRouterSignIns ??= new Map());

export function rememberSignIn({ origin, page }: Pick<Pending, 'origin' | 'page'>, now = Date.now()): { state: string; verifier: string } {
  for (const [state, { until }] of pending()) if (until <= now) pending().delete(state);
  while (pending().size >= MAX_PENDING) pending().delete(pending().keys().next().value!);
  const { state, verifier } = newOpenRouterSignIn();
  pending().set(state, { verifier, origin, page, until: now + TTL_MS });
  return { state, verifier };
}

/** The sign-in that this state names, or null: made up, old, used, or from before a restart. */
export function recallSignIn(state: string, now = Date.now()): Omit<Pending, 'until'> | null {
  const found = pending().get(state);
  return found && found.until > now ? { verifier: found.verifier, origin: found.origin, page: found.page } : null;
}

/** A state counts once: true for the one who ends it. */
export const endSignIn = (state: string): boolean => pending().delete(state);
