// The provider did not take the last call of the workspace's own key: the object keeps one word of it for Settings, until a call is taken.
// Nothing of the provider's text and no part of a key is kept or logged.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Harness, harness, KEY_SAVED_AT, type Program, WS } from './fakes.ts';

type Provider = 'claude' | 'codex' | 'gemini';
/** Made up, in parts: the providers repeat a part of the key in their answer. */
const KEY = ['sk', 'made', 'up', 'key', '0123456789', 'TAIL'].join('-');
const SECRET_TEXT = `the made-up words of the provider with ${KEY}`;
const PATHS: Record<Provider, string> = {
  claude: '/anthropic/v1/messages',
  codex: '/openai/v1/responses',
  gemini: '/google-ai-studio/v1beta/models/gemini-3.8-flash:generateContent',
};
const GOOD: Record<Provider, unknown> = {
  claude: { type: 'message', stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 3 } },
  codex: { status: 'completed', usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 } },
  gemini: { candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, totalTokenCount: 8 } },
};
const anthropic = (type: string, message = SECRET_TEXT) => ({ type: 'error', error: { type, message } });
const google = (code: number, reason?: string) => ({
  error: {
    code,
    message: SECRET_TEXT,
    status: 'X',
    details: reason ? [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, domain: 'googleapis.com' }] : [],
  },
});

/** A workspace with this provider, whose key can be saved again between two calls. */
function workspace(provider: Provider) {
  const key = { savedAt: KEY_SAVED_AT as number | null };
  const h = harness({
    deps: { modelChoice: async () => ({ provider, model: null }) },
    secrets: {
      modelKey: async (_workspace, _provider, savedAt) => {
        if (key.savedAt !== null) savedAt?.(key.savedAt);
        return KEY;
      },
      zernioToken: async () => 'zernio-token-of-test',
    },
  });
  return { h, key };
}
/** The address of a run's model calls, from what its program was started with. */
const addressOf = ({ exec }: Parameters<Program>[0]): string =>
  /http:\/\/ai\.[a-z.]+\/t\/[0-9a-f]{64}/.exec(JSON.stringify([exec.argv, exec.options.env]))![0];
/** One chat message whose program makes one call of the model that gets this answer. */
async function call(h: Harness, provider: Provider, answer: () => Response, init: RequestInit = {}): Promise<void> {
  h.upstream.answer = answer;
  h.container.programs = [
    async (io) => {
      const res = await io.request(`${addressOf(io)}${PATHS[provider]}`, {
        method: 'POST',
        body: JSON.stringify({ model: 'x', max_tokens: 10, messages: [] }),
        headers: { 'content-type': 'application/json' },
        ...init,
      });
      await res.text().catch(() => {});
      return 1;
    },
  ];
  assert.equal(await h.send('chat-1', 'How are my ads doing?'), null);
  await h.settle();
}
const says =
  (status: number, body: unknown, headers: Record<string, string> = {}) =>
  () =>
    Response.json(body, { status, headers });
const good = (provider: Provider) => says(200, GOOD[provider]);
const wordOf = (h: Harness, provider: Provider) => h.workspace.refusedCalls()[provider]?.word;

test("each provider's refusal of the key is one word of the list, and an empty account is its own", async () => {
  for (const [provider, status, body, word] of [
    ['claude', 401, anthropic('authentication_error'), 'invalid'],
    ['claude', 403, anthropic('permission_error'), 'permission'],
    ['claude', 400, anthropic('invalid_request_error', 'This organization has been disabled.'), 'organisation'],
    ['claude', 400, anthropic('invalid_request_error', 'Your credit balance is too low to access the Anthropic API.'), 'credit'],
    ['codex', 401, { error: { code: 'invalid_api_key', type: 'invalid_request_error', message: SECRET_TEXT } }, 'invalid'],
    ['codex', 401, { error: { code: null, message: SECRET_TEXT } }, 'other'],
    ['codex', 429, { error: { type: 'insufficient_quota', code: 'credit_balance_exhausted', message: SECRET_TEXT } }, 'credit'],
    ['gemini', 400, google(400, 'API_KEY_INVALID'), 'invalid'],
    ['gemini', 403, google(403, 'API_KEY_SERVICE_BLOCKED'), 'permission'],
    ['gemini', 403, google(403, 'CONSUMER_SUSPENDED'), 'organisation'],
    ['gemini', 401, google(401), 'other'],
    ['gemini', 402, google(402), 'credit'],
  ] as const) {
    const { h } = workspace(provider);
    await call(h, provider, says(status, body));
    // The whole of what is kept: nothing else is in the row.
    assert.deepEqual(h.workspace.refusedCalls(), { [provider]: { savedAt: KEY_SAVED_AT, word, at: h.clock.now } }, `${provider} ${word}`);
  }
});

test('an answer that says nothing of the key gives no sign, and takes none away', async () => {
  const gateway = { success: false, name: 'AiGatewayError', internalCode: 2009, error: [{ code: 2009, message: 'x' }] };
  for (const [name, provider, answer] of [
    ['busy', 'claude', says(529, anthropic('overloaded_error'))],
    ['down', 'claude', says(500, anthropic('api_error'))],
    ['a limit', 'claude', says(429, anthropic('rate_limit_error'))],
    ['a wrong request', 'claude', says(400, anthropic('invalid_request_error', 'messages: x. this organization has been disabled'))],
    ['a 403 that names no reason of the key', 'gemini', says(403, google(403))],
    ['a refusal by the gateway itself', 'claude', says(401, gateway)],
    ['a 401 with no form of a provider', 'claude', says(401, {})],
    ['a 401 that is no JSON', 'claude', () => new Response('no', { status: 401, headers: { 'content-type': 'text/plain' } })],
    [
      'a page of the network in between',
      'claude',
      () => new Response('<html>401</html>', { status: 401, headers: { 'content-type': 'text/html' } }),
    ],
    [
      'a broken connection',
      'claude',
      () => {
        throw new TypeError('reset');
      },
    ],
  ] as const) {
    const { h } = workspace(provider);
    await call(h, provider, answer);
    assert.deepEqual(h.workspace.refusedCalls(), {}, name);
    await call(h, provider, says(401, anthropic('authentication_error')));
    assert.equal(wordOf(h, provider), 'invalid', name);
    await call(h, provider, answer);
    assert.equal(wordOf(h, provider), 'invalid', `${name}, after a refusal`);
  }
});

test("the gateway's word for a key that the provider refused is a refusal of the key", async () => {
  const message = 'Credential error: your credential is invalid or was rejected by the provider';
  const { h } = workspace('claude');
  await call(
    h,
    'claude',
    says(401, { success: false, name: 'AiGatewayError', internalCode: 2009, error: [{ code: 2009, message }], message }),
  );
  assert.equal(wordOf(h, 'claude'), 'other');
});

test('a call that was stopped changes nothing', async () => {
  const { h } = workspace('claude');
  const stop = new AbortController();
  const refused = says(401, anthropic('authentication_error'));
  await call(h, 'claude', () => (stop.abort(), refused()), { signal: stop.signal });
  assert.deepEqual(h.workspace.refusedCalls(), {});
});

test('the next call that is taken removes the sign, and calls that are good write nothing', async () => {
  for (const provider of ['claude', 'codex', 'gemini'] as const) {
    const { h } = workspace(provider);
    await call(h, provider, good(provider));
    assert.equal(h.logs.filter((line) => line.includes('last call of')).length, 0, provider);
    await call(h, provider, says(401, { error: { message: SECRET_TEXT } }));
    assert.equal(wordOf(h, provider), 'other', provider);
    await call(h, provider, good(provider));
    assert.deepEqual(h.workspace.refusedCalls(), {}, provider);
  }
});

test('one line for each change, with the word only: the same refusal again writes no second one', async () => {
  const { h } = workspace('claude');
  await call(h, 'claude', says(401, anthropic('authentication_error')));
  h.clock.now += 1000;
  await call(h, 'claude', says(401, anthropic('authentication_error')));
  assert.equal(h.workspace.refusedCalls().claude?.at, h.clock.now - 1000);
  await call(h, 'claude', says(400, anthropic('invalid_request_error', 'Your credit balance is too low to access the Anthropic API.')));
  await call(h, 'claude', good('claude'));
  assert.deepEqual(
    h.logs.filter((line) => line.includes('last call of')),
    [
      `workspace ${WS}: last call of claude: the key was refused: invalid`,
      `workspace ${WS}: last call of claude: no credit left`,
      `workspace ${WS}: last call of claude: the key was taken again`,
    ],
  );
  const kept = JSON.stringify([h.logs, h.sql.exec('SELECT * FROM meta').toArray()]);
  assert.ok(!kept.includes('made-up words') && !kept.includes('TAIL') && !kept.includes(KEY));
});

test('a note that cannot be kept or read stops no count, no call and no other sign', async () => {
  const counted: number[] = [];
  const h = harness({
    limiter: { allow: async () => ({ ok: true }), recordTokens: async (_workspace, tokens) => void counted.push(tokens) },
  });
  const said = (provider: Provider, tokens: number) =>
    h.workspace.modelUsed(tokens, undefined, { provider, savedAt: KEY_SAVED_AT, word: 'invalid' });
  await said('gemini', 1);
  h.sql.exec('INSERT INTO meta (key, value) VALUES (?, ?)', 'refused_call:codex', '{"savedAt":');
  assert.deepEqual(Object.keys(h.workspace.refusedCalls()), ['gemini']);
  const exec = h.sql.exec.bind(h.sql);
  h.sql.exec = (query, ...values) => {
    if (/^INSERT INTO meta/.test(query)) throw new RangeError('the disk is full');
    return exec(query, ...values);
  };
  await said('claude', 7);
  assert.deepEqual(counted, [1, 7]);
  assert.ok(h.logs.includes(`workspace ${WS}: last call of claude: not kept: RangeError`), h.logs.join('\n'));
  h.sql.exec = exec;
  // The broken row is written again.
  await said('codex', 2);
  assert.deepEqual(Object.keys(h.workspace.refusedCalls()).sort(), ['codex', 'gemini']);
});

test('a late answer to the key of before says nothing of the new one', async () => {
  const { h, key } = workspace('claude');
  const old = { provider: 'claude', savedAt: KEY_SAVED_AT } as const;
  const newer = KEY_SAVED_AT + 60_000;
  // The new key is good, and then the call of before ends: its note names the time of the old key, which Settings has no more.
  key.savedAt = newer;
  await call(h, 'claude', good('claude'));
  await h.workspace.modelUsed(0, undefined, { ...old, word: 'invalid' });
  assert.equal(h.workspace.refusedCalls().claude?.savedAt, KEY_SAVED_AT);
  // The new key is refused: neither a refusal of the old one nor a good call of it changes that.
  await call(h, 'claude', says(403, anthropic('permission_error')));
  await h.workspace.modelUsed(0, undefined, { ...old, word: 'invalid' });
  await h.workspace.modelUsed(0, undefined, { ...old, word: null });
  assert.deepEqual(h.workspace.refusedCalls().claude, { savedAt: newer, word: 'permission', at: h.clock.now });
});

test('two calls at once: what ended last counts, and each provider has a sign of its own', async () => {
  const { h } = workspace('claude');
  const said = (provider: Provider, word: 'invalid' | null) =>
    h.workspace.modelUsed(0, undefined, { provider, savedAt: KEY_SAVED_AT, word });
  await Promise.all([said('claude', null), said('claude', 'invalid'), said('gemini', 'invalid'), said('codex', null)]);
  assert.deepEqual(Object.keys(h.workspace.refusedCalls()), ['claude', 'gemini']);
  await Promise.all([said('claude', 'invalid'), said('claude', null)]);
  assert.deepEqual(Object.keys(h.workspace.refusedCalls()), ['gemini']);
});
