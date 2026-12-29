import { modelErrorKindOf, modelErrorStatus, type ModelErrorSignal, type ModelProviderName } from './model-error.ts';
import { errorForLog } from './report-error.ts';

/**
 * Why a provider did not take a call, in one word of this list: the only thing that is kept or logged of a refused key, never a part of the
 * provider's text. `other`: the key was refused, and the provider's answer names no reason that its documentation has.
 */
const LAST_CALL_WORDS = ['invalid', 'organisation', 'permission', 'other', 'credit'] as const;
/** A key that was refused, or `credit`: the account has none left. */
export type LastCallWord = (typeof LAST_CALL_WORDS)[number];
/** What Settings shows beside the key. */
export type LastCallSign = 'refused' | 'credit';

export const isLastCallWord = (value: unknown): value is LastCallWord => (LAST_CALL_WORDS as readonly unknown[]).includes(value);
export const lastCallSign = (word: LastCallWord): LastCallSign => (word === 'credit' ? 'credit' : 'refused');
/** What a log says of it. */
export const lastCallText = (word: LastCallWord): string => (word === 'credit' ? 'no credit left' : `the key was refused: ${word}`);

/** The providers' own codes, and two sentences: Anthropic's has no code, and Google's can come on a line without its code. */
const REASONS: readonly (readonly [LastCallWord, RegExp])[] = [
  [
    'organisation',
    /\bCONSUMER_(?:SUSPENDED|INVALID)\b|\bthis organization has been disabled\b|\bconsumer\b[^\n]{1,200}\bhas been suspended\b/i,
  ],
  ['permission', /\bAPI_KEY_(?:SERVICE|IP_ADDRESS|HTTP_REFERRER)_BLOCKED\b|\bpermission_error\b/],
  ['invalid', /\bAPI_KEY_INVALID\b|\binvalid_api_key\b|\bauthentication_error\b/],
];
const reasonIn = (codes: string): LastCallWord | null => REASONS.find(([, pattern]) => pattern.test(codes))?.[0] ?? null;

const isRow = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * The codes of an error answer, and its message. Google can answer with a list of one. `ofProvider`: the answer has the form of a
 * provider's error, or is AI Gateway's word for a key that the provider refused.
 */
function errorIn(body: string): { codes: string; message: string; ofProvider: boolean } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { codes: '', message: '', ofProvider: false };
  }
  const answer: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
  const given = isRow(answer) && isRow(answer.error) ? answer.error : null;
  const error = given ?? {};
  const reasons = Array.isArray(error.details) ? error.details.map((detail) => (isRow(detail) ? textOf(detail.reason) : '')) : [];
  const byGateway = isRow(answer) && answer.name === 'AiGatewayError' && /^credential error/i.test(textOf(answer.message));
  return {
    codes: [textOf(error.type), textOf(error.code), ...reasons].join(' '),
    message: textOf(error.message),
    ofProvider: given !== null || byGateway,
  };
}

/** Google's own status for a prepaid account that is empty; at the others a 402 can be any problem with the billing. */
const isSpent = (provider: ModelProviderName, status: number): boolean => provider === 'gemini' && status === 402;

/**
 * What an answer of the provider's API says of the key: a word, or null when it says nothing of it (a limit, a busy provider, a wrong
 * request). The message can repeat the request, so only its start is read, for the two sentences that have no code. A 401 that cannot be
 * read, or that has another form, can come from something in between: it says nothing of the key.
 */
export function lastCallOf({ provider, status, body }: { provider: ModelProviderName; status: number; body: string }): LastCallWord | null {
  if (status < 400 || status >= 500) return null;
  const { codes, message, ofProvider } = errorIn(body);
  const spent = /^your (?:credit balance is too low|prepayment credits? (?:are|is) depleted)/i.test(message);
  if (isSpent(provider, status) || spent || /\bcredit_balance_exhausted\b/.test(codes)) return 'credit';
  if (/^this organization has been disabled\b/i.test(message)) return 'organisation';
  return reasonIn(codes) ?? (status === 401 && ofProvider ? 'other' : null);
}

/** A CLI gives its own words for the provider's answer, and not always the code. */
const INVALID_IN_WORDS = /\b(?:invalid|incorrect) (?:x-)?api[- ]key\b|\bapi key (?:not valid|expired)\b/i;

/** The same for an error that came through an agent program, which gives a text in place of the provider's answer. */
export function lastCallInError(provider: ModelProviderName, signal: ModelErrorSignal): LastCallWord | null {
  const kind = modelErrorKindOf(provider, signal);
  const status = modelErrorStatus(signal);
  // OpenRouter also refuses a call for its credit while the account has some: only its words for an empty one count.
  if (provider === 'openrouter' && kind === 'credit') return /insufficient credits/i.test(signal.text ?? '') ? 'credit' : null;
  if (kind === 'credit' || isSpent(provider, status)) return 'credit';
  if (kind !== 'key' && kind !== 'other' && kind !== 'limit') return null;
  const words = `${signal.type ?? ''} ${signal.text ?? ''}`.slice(0, 4_000);
  const named = reasonIn(words) ?? (kind === 'key' && INVALID_IN_WORDS.test(words) ? 'invalid' : null);
  // A 403 alone does not say that it is the key.
  return named ?? (kind === 'key' && status !== 403 ? 'other' : null);
}

/**
 * What the log gets of a model error in place of the provider's text, when that is about the key: the text can hold a part of it. Null for
 * any other error, whose text goes to the log.
 */
export function keyErrorForLog(provider: ModelProviderName, signal: ModelErrorSignal): string | null {
  const word = lastCallInError(provider, signal) ?? (modelErrorKindOf(provider, signal) === 'key' ? 'other' : null);
  return word && lastCallText(word);
}

/**
 * The same for a line that an agent program writes beside its answers. Such a line can be about anything, also about another key than the
 * model's: only one that names the reason gets a word in its place. Any other stays, with its keys masked, for whoever looks for the cause.
 */
export function programLineForLog(provider: ModelProviderName, line: string): string {
  const word = lastCallInError(provider, { text: line });
  return word === null || word === 'other' ? errorForLog(line) : lastCallText(word);
}
