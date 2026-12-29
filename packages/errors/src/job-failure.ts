import { failureWords, type JobFailureKind } from './job-error.ts';
import { type ModelErrorKind, type ModelProviderName, modelErrorText, noKeyText } from './model-error.ts';
import { withoutErrorId } from './report-error.ts';

/** What a job's stored text says of its failure. `provider`: null where the text names none. */
export interface JobFailure {
  kind: ModelErrorKind | JobFailureKind;
  provider: ModelProviderName | null;
}

const PROVIDERS: readonly ModelProviderName[] = ['claude', 'codex', 'gemini', 'openrouter'];
const KINDS = Object.keys({
  key: 1,
  login: 1,
  'no-key': 1,
  plan: 1,
  credit: 1,
  limit: 1,
  'no-quota': 1,
  day: 1,
  busy: 1,
  overloaded: 1,
  down: 1,
  'too-long': 1,
  model: 1,
  feature: 1,
  place: 1,
  request: 1,
  other: 1,
} satisfies Record<ModelErrorKind, 1>) as ModelErrorKind[];

function knownTexts(): Map<string, JobFailure> {
  const known = new Map<string, JobFailure>(failureWords.map(([words, kind]) => [words, { kind, provider: null }]));
  for (const kind of KINDS) {
    const texts = PROVIDERS.map((provider) => [provider, modelErrorText({ provider, kind, run: 'job' })] as const);
    const isShared = new Set(texts.map(([, text]) => text)).size === 1;
    for (const [provider, text] of texts) known.set(text, { kind, provider: isShared ? null : provider });
  }
  for (const provider of PROVIDERS) known.set(noKeyText(provider), { kind: 'no-key', provider });
  return known;
}
let texts: Map<string, JobFailure> | undefined;

/**
 * The way back from the text that a failed job stores (`modelErrorText`, `jobFailureWords`) to what happened. Null for a text that is not one
 * of them, as of an older Madison: then nobody guesses.
 */
export function jobFailureOf(stored: string): JobFailure | null {
  texts ??= knownTexts();
  return texts.get(withoutErrorId(stored)) ?? null;
}
