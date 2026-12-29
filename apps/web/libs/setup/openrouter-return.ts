/** What came of a sign-in at OpenRouter, in the address of the page that the person comes back to. */
export const OPENROUTER_RETURN = 'openrouter';

/** Null: the key is there, and the page shows it. */
export const OPENROUTER_RESULTS = {
  connected: null,
  denied: 'OpenRouter is not connected. Sign in again, or use an API key.',
  expired: 'This sign-in is over. Sign in with OpenRouter again.',
  failed: 'OpenRouter gave no key. Sign in again.',
  'not-saved': 'Madison could not save the key of OpenRouter. Sign in again.',
} as const;
export type OpenRouterResult = keyof typeof OPENROUTER_RESULTS;

export const openRouterResultOf = (value: string | null): OpenRouterResult | null =>
  value !== null && Object.hasOwn(OPENROUTER_RESULTS, value) ? (value as OpenRouterResult) : null;
