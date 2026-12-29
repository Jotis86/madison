import { describe, expect, it } from 'vitest';
import { failureWords } from '../src/job-error.ts';
import { jobFailureOf, jobFailureWords, type ModelErrorKind, modelErrorText, noKeyText, reportError } from '../src/index.ts';

const PROVIDERS = ['claude', 'codex', 'gemini', 'openrouter'] as const;
const KINDS = {
  key: true,
  login: true,
  'no-key': true,
  plan: true,
  credit: true,
  limit: true,
  'no-quota': true,
  day: true,
  busy: true,
  overloaded: true,
  down: true,
  'too-long': true,
  model: true,
  feature: true,
  place: true,
  request: true,
  other: true,
} satisfies Record<ModelErrorKind, true>;
/** As a job stores it. */
const stored = (text: string) => reportError({ where: 'test', error: 'x', text, log: () => {} }).text;

describe('jobFailureOf', () => {
  it.each(PROVIDERS)('finds each kind of error of %s again out of its stored text', (provider) => {
    for (const kind of Object.keys(KINDS) as ModelErrorKind[]) {
      const isShared = kind === 'too-long' || kind === 'other';
      expect(jobFailureOf(stored(modelErrorText({ provider, kind, run: 'job' })))).toEqual({ kind, provider: isShared ? null : provider });
    }
    expect(jobFailureOf(stored(noKeyText(provider)))).toEqual({ kind: 'no-key', provider });
  });

  it.each([
    ['invalid_result: agent output does not fit the daily-review input: x', 'answer'],
    ['The job ended without a JSON answer.', 'answer'],
    ['the daily-review input is too large to review (9 > 8 characters)', 'too-long'],
    ['The job took longer than 15 minutes and was stopped.', 'time'],
    ['internal: madison-agentd restarted while this job was running', 'other'],
    ['something new', 'other'],
  ])('finds why Madison did not deliver: %s', (error, kind) => {
    expect(jobFailureOf(stored(jobFailureWords(error)))).toEqual({ kind, provider: null });
  });

  it('knows each text of the list, also a new one, and which of them speak of an answer that was not accepted', () => {
    for (const [words, kind] of failureWords) {
      expect(jobFailureOf(stored(words))).toEqual({ kind, provider: null });
      expect(kind === 'answer').toBe(words.startsWith("Madison's answer"));
    }
    expect(new Set(failureWords.map(([words]) => words)).size).toBe(failureWords.length);
  });

  it('guesses nothing out of another text', () => {
    expect(jobFailureOf('Your Anthropic account has no credit left, it seems.')).toBeNull();
    expect(jobFailureOf('')).toBeNull();
  });
});
