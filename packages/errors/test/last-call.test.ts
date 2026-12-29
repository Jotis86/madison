import { describe, expect, it } from 'vitest';
import { keyErrorForLog, lastCallInError, lastCallOf, lastCallSign, type ModelProviderName, programLineForLog } from '../src/index.ts';

// Made up, in parts, so that the secret scan does not take it for a real key.
const KEY = ['sk', 'made', 'up', 'key', '0123456789', 'TAIL'].join('-');
const body = (error: unknown) => JSON.stringify({ error });

describe('lastCallOf: what an answer of the provider says of the key', () => {
  it.each<[ModelProviderName, number, unknown, string | null]>([
    ['claude', 401, { type: 'authentication_error', message: 'invalid x-api-key' }, 'invalid'],
    ['claude', 400, { type: 'invalid_request_error', message: 'This organization has been disabled.' }, 'organisation'],
    ['claude', 400, { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' }, 'credit'],
    // Any problem with the billing, not only an empty account.
    ['claude', 402, { type: 'billing_error', message: 'There is an issue with your billing.' }, null],
    ['codex', 401, { code: 'invalid_api_key' }, 'invalid'],
    ['codex', 401, { message: 'You must be a member of an organization to use the API' }, 'other'],
    ['codex', 403, { code: 'unsupported_country_region_territory' }, null],
    ['codex', 429, { code: 'credit_balance_exhausted' }, 'credit'],
    ['codex', 429, { code: 'rate_limit_exceeded' }, null],
    ['gemini', 400, { status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] }, 'invalid'],
    ['gemini', 400, { status: 'INVALID_ARGUMENT', message: 'a wrong field' }, null],
    ['gemini', 403, { details: [{ reason: 'API_KEY_IP_ADDRESS_BLOCKED' }] }, 'permission'],
    ['gemini', 402, { status: 'payment_required' }, 'credit'],
    ['gemini', 503, { details: [{ reason: 'API_KEY_INVALID' }] }, null],
  ])('%s %i %j: %s', (provider, status, error, word) => {
    expect(lastCallOf({ provider, status, body: body(error) })).toBe(word);
  });

  it('reads no word out of a message that repeats the request', () => {
    const message = 'messages.0: "API_KEY_INVALID invalid_api_key, this organization has been disabled, your credit balance is too low"';
    expect(lastCallOf({ provider: 'claude', status: 400, body: body({ type: 'invalid_request_error', message }) })).toBeNull();
  });

  it('reads a list of one, as Google can send it', () => {
    const list = JSON.stringify([{ error: { details: [{ reason: 'CONSUMER_SUSPENDED' }] } }]);
    expect(lastCallOf({ provider: 'gemini', status: 403, body: list })).toBe('organisation');
    expect(lastCallOf({ provider: 'gemini', status: 401, body: JSON.stringify([{ error: { code: 401 } }]) })).toBe('other');
  });

  it("takes a 401 for the key's only in the form of a provider, or in the gateway's word for a refused key", () => {
    const gateway = (message: string) =>
      JSON.stringify({ success: false, name: 'AiGatewayError', error: [{ code: 2009, message }], message });
    const none = [
      '',
      '{"a":',
      'null',
      '[]',
      '"x"',
      '{}',
      '{"error":"no"}',
      '{"success":false,"errors":[{"code":2009}]}',
      gateway('Unauthorized'),
    ];
    for (const text of none) expect(lastCallOf({ provider: 'codex', status: 401, body: text }), text).toBeNull();
    expect(lastCallOf({ provider: 'codex', status: 401, body: gateway('Credential error: your credential is invalid') })).toBe('other');
  });
});

describe('lastCallInError: the same from the text of an agent program', () => {
  it.each<[ModelProviderName, string, string | null]>([
    ['claude', 'Invalid API key · Fix external API key', 'invalid'],
    ['claude', 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', 'invalid'],
    ['claude', 'Credit balance is too low', 'credit'],
    ['codex', 'unexpected status 401 Unauthorized: , url: https://api.openai.com/v1/responses', 'other'],
    ['codex', `Incorrect API key provided: ${KEY}. {"code":"invalid_api_key"}`, 'invalid'],
    ['gemini', 'API key not valid. Please pass a valid API key. {"code":400,"reasons":["API_KEY_INVALID"]}', 'invalid'],
    ['claude', "You've hit your weekly limit · resets 3pm", null],
    ['claude', 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}', null],
    ['codex', 'the CLI ended with 1', null],
    ['openrouter', 'unexpected status 401 Unauthorized: No auth credentials found', 'other'],
    ['openrouter', '402 {"error":{"message":"Insufficient credits"}}', 'credit'],
    // It can be for a moment only, and a 403 is a rule.
    ['openrouter', 'unexpected status 402 Payment Required: in_flight_budget_exhausted', null],
    ['openrouter', 'unexpected status 403 Forbidden', null],
  ])('%s: %s: %s', (provider, text, word) => {
    expect(lastCallInError(provider, { text })).toBe(word);
  });

  it('takes a 403 for the key only when it names a reason', () => {
    expect(lastCallInError('gemini', { status: 403, text: 'PERMISSION_DENIED' })).toBeNull();
    expect(lastCallInError('gemini', { status: 403, text: 'PERMISSION_DENIED API_KEY_SERVICE_BLOCKED' })).toBe('permission');
  });
});

describe('what the page and the log get', () => {
  it('makes one of two signs of a word', () => {
    expect((['invalid', 'organisation', 'permission', 'other', 'credit'] as const).map(lastCallSign)).toEqual([
      'refused',
      'refused',
      'refused',
      'refused',
      'credit',
    ]);
  });

  it('gives the log a word in place of the text of a refused key, and leaves any other error as it is', () => {
    const text = `Incorrect API key provided: ${KEY}. {"code":"invalid_api_key"}`;
    expect(keyErrorForLog('codex', { text })).toBe('the key was refused: invalid');
    expect(keyErrorForLog('claude', { text: 'Credit balance is too low' })).toBe('no credit left');
    expect(keyErrorForLog('codex', { text: 'the CLI ended with 1' })).toBeNull();
  });

  it('replaces a line of an agent program only when that line names the reason of a key', () => {
    expect(programLineForLog('codex', `ERROR Incorrect API key provided: ${KEY}`)).toBe('the key was refused: invalid');
    // It can be about another service, or be no failure at all: the line stays.
    for (const other of [
      'mcp server zernio: 401 Unauthorized',
      'zernio: tool call failed: 401 Unauthorized',
      'Authentication succeeded',
      'Using authentication method gemini-api-key',
      'git: fatal: Authentication failed for https://github.com/x/y',
    ])
      expect(programLineForLog('codex', other)).toBe(other);
    const typed = `${['AI', 'za'].join('')}Sy${'MadeUp0'.repeat(5)}`.slice(0, 39);
    expect(programLineForLog('gemini', `401 Unauthorized: no such key ${typed}`)).toBe('401 Unauthorized: no such key ***');
  });

  it('writes no key of a line that says nothing of a refusal, and knows the sentence of a suspended key without its code', () => {
    const google = `${['AI', 'za'].join('')}Sy${'MadeUp0'.repeat(5)}`.slice(0, 39);
    expect(programLineForLog('gemini', `started with ${google}`)).not.toContain(google);
    const suspended = `Permission denied: Consumer 'api_key:${google}' has been suspended.`;
    expect(programLineForLog('gemini', suspended)).toBe('the key was refused: organisation');
    expect(keyErrorForLog('gemini', { text: suspended })).toBe('the key was refused: organisation');
  });
});
