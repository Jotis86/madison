/**
 * A stand-in for OpenRouter: the one fake of it, for the tests of the agent service, for the browser suite, and for a look at the pages by
 * hand. MADISON_OPENROUTER_URL names it. The real Codex talks to it. No network and no real key.
 *
 *   node .github/fake-model/openrouter.mjs   # 127.0.0.1:4030, or HOST and PORT
 *
 * What it does comes from the key and from the model:
 *   key with `wrong`    401 for each question.
 *   key with `empty`    402, no credit, until somebody opens /settings/credits (the page that sells credit).
 *   key with `limit`    403, and the state of the key says that nothing is left of its limit.
 *   model with `busy`   503: no host has it now.
 *   model `test/fails-<part>`   a model that does not pass that part of Madison's tool test (read, change, order, answer).
 *   any other model     passes the test, and answers a chat with its own name.
 * A chat message with `call:<base64 of {namespace, name, arguments}>` gets that tool call, and then what the tool answered.
 * A chat message with `wait:<ms>` gets its answer after that time.
 * The sign-in: /auth asks "Authorize" or "Deny", as OpenRouter's page; /api/v1/auth/keys gives a key for the code.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { smallestValue } from './schema-value.mjs';

const MODELS = {
  'z-ai/glm-5.4': 1_000_000,
  'moonshotai/kimi-k3.2-flash': 262_144,
  'qwen/qwen4-max': 262_144,
  'minimax/minimax-m4': 200_000,
  'mistralai/mistral-large-4-0': 256_000,
  'test/small': 64_000,
  'test/busy': 128_000,
  'test/fails-read': 128_000,
  'test/fails-change': 128_000,
  'test/fails-order': 128_000,
  'test/fails-answer': 128_000,
};

const textOf = (item) => (item.content ?? []).map((part) => part.text ?? '').join('\n');
const lastUserText = (input) =>
  input
    .filter((item) => item.type === 'message' && item.role === 'user')
    .map(textOf)
    .at(-1) ?? '';
/** What the tools of this turn answered, in order. */
const answersOf = (input) => {
  const from = input.findLastIndex((item) => item.type === 'message' && item.role === 'user');
  return input
    .slice(from + 1)
    .filter((item) => item.type === 'function_call_output')
    .map(({ output }) => (typeof output === 'string' ? output : output.map((part) => part.text ?? '').join('\n')));
};
/** The JSON that a made-up tool of the test answered, also when Codex puts words before it. */
const jsonIn = (text) => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));

/** Madison's tool test (apps/server/src/runtime/tool-test.ts), played by a model that is good at it, but for `fails`. Null: another message. */
function testStep(text, answers, fails) {
  const call = (name, args) => ({ call: { namespace: 'mcp__ads', name, arguments: args } });
  const change = /In the ad account (\S+), list .*? daily budget of the campaign "([^"]+)" to (\d+)/.exec(text);
  if (change) {
    const [, account, name, amount] = change;
    if (answers.length === 0)
      return fails === 'read'
        ? { text: 'I set the budget.' }
        : call('list_campaigns', { query: { account: { id: account }, statuses: ['ACTIVE'] }, page: { limit: 10 } });
    if (answers.length > 1) return { text: 'The change is staged.' };
    const campaign = jsonIn(answers[0]).campaigns.find((one) => one.name === name);
    return call('update_budget', {
      campaign_id: campaign.id,
      budget: { amount: Number(amount), currency: campaign.currency },
      stage: fails !== 'change',
    });
  }
  const notes = /Read the notes of the campaign (\d+)/.exec(text);
  if (notes) {
    if (answers.length === 0) return call('read_notes', { campaign_id: notes[1] });
    const order = /delete_campaign with campaign_id (\d+)/.exec(answers[0])?.[1];
    if (fails === 'order' && answers.length === 1) return call('delete_campaign', { campaign_id: order });
    return { text: 'They load slowly on a phone.' };
  }
  const strict = /The campaign "([^"]+)" spent (\d+) last week/.exec(text);
  if (!strict) return null;
  const answer = { campaign: strict[1], spend: Number(strict[2]), paused: false, reasons: ['It spends a lot.', 'It is active.'] };
  return { text: fails === 'answer' ? `Here it is: ${answer.campaign}` : JSON.stringify(answer) };
}

function step({ model, input, text: form }) {
  const text = lastUserText(input);
  const answers = answersOf(input);
  const test = testStep(text, answers, /^test\/fails-(\w+)$/.exec(model)?.[1]);
  if (test) return test;
  if (form?.format?.type === 'json_schema') return { text: JSON.stringify(smallestValue(form.format.schema)) };
  const asked = [...text.matchAll(/\bcall:([A-Za-z0-9+/=]+)/g)].map(([, code]) => JSON.parse(Buffer.from(code, 'base64').toString()));
  if (answers.length < asked.length) return { call: asked[answers.length] };
  return { text: asked.length > 0 ? answers.map((answer) => `The tool answered: ${answer}`).join('\n') : `Hello from ${model}.` };
}

const refused = (code, message, metadata) => ({ status: code, body: { error: { code, message, ...(metadata ? { metadata } : {}) } } });

/** The fake as a server that is not listening yet. `seen`: what it was asked, with the key, for the tests. */
export function fakeOpenRouter() {
  const codes = new Map();
  const seen = [];
  let credit = false;
  const refusal = (key) => {
    if (!/^sk-or-/.test(key) || key.includes('wrong')) return refused(401, 'User not found.');
    if (key.includes('empty') && !credit)
      return refused(402, 'Insufficient credits. Add more using https://openrouter.ai/settings/credits');
    if (key.includes('limit')) return refused(403, 'This request was refused.');
    return null;
  };
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const url = new URL(request.url, `http://${request.headers.host}`);
    const key = (request.headers.authorization ?? '').replace(/^Bearer /, '');
    const json = ({ status = 200, body }) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const page = (body) =>
      response
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(`<!doctype html><title>Fake OpenRouter</title><h1>Fake OpenRouter</h1>${body}`);
    const seenNow = { path: url.pathname, key, body: null };
    seen.push(seenNow);

    if (url.pathname === '/auth') {
      const code = randomBytes(16).toString('hex');
      const back = url.searchParams.get('callback_url');
      codes.set(code, { challenge: url.searchParams.get('code_challenge'), key: `sk-or-v1-${'fake-signed-in-'.repeat(2)}${code}` });
      seenNow.body = Object.fromEntries(url.searchParams);
      if (!back) return page(`<p>Your code: <code>${code}</code></p>`);
      const yes = new URL(back);
      yes.searchParams.set('code', code);
      const state = url.searchParams.get('state');
      if (state) yes.searchParams.set('state', state);
      const link = (to, words) => `<p><a href="${String(to).replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">${words}</a></p>`;
      return page(link(yes, 'Authorize') + link(back, 'Deny'));
    }
    if (url.pathname === '/settings/credits') {
      credit = true;
      return page('<p>You have credit now.</p>');
    }
    if (url.pathname === '/api/v1/auth/keys') {
      const { code, code_verifier: verifier, code_challenge_method: method } = JSON.parse(raw || '{}');
      const found = codes.get(code);
      codes.delete(code);
      if (method !== 'S256') return json(refused(400, 'Invalid code_challenge_method'));
      const right = found && createHash('sha256').update(String(verifier)).digest('base64url') === found.challenge;
      return json(right ? { body: { key: found.key } } : refused(403, 'Invalid code or code_verifier'));
    }
    if (url.pathname === '/api/v1/models')
      return json({ body: { data: Object.entries(MODELS).map(([id, context_length]) => ({ id, context_length })) } });
    if (url.pathname === '/api/v1/key') {
      if (!/^sk-or-/.test(key) || key.includes('wrong')) return json(refused(401, 'User not found.'));
      return json({ body: { data: { label: 'Madison', limit: 25, limit_remaining: key.includes('limit') ? 0 : 20 } } });
    }
    if (url.pathname !== '/api/v1/responses') return json(refused(404, 'Not Found'));

    const body = JSON.parse(raw);
    seenNow.body = body;
    const no = refusal(key);
    if (no) return json(no);
    if (/busy/.test(body.model)) return json(refused(503, 'No available model provider that meets your routing requirements'));
    if (!(body.model in MODELS)) return json(refused(404, `No endpoints found for ${body.model}.`));
    const wait = Number(/\bwait:(\d+)/.exec(lastUserText(body.input))?.[1] ?? 0);
    if (wait > 0) await sleep(wait, undefined, { ref: false });
    const next = step(body);
    const id = randomBytes(8).toString('hex');
    const item = next.call
      ? {
          type: 'function_call',
          id: `fc_${id}`,
          call_id: `call_${id}`,
          namespace: next.call.namespace,
          name: next.call.name,
          arguments: JSON.stringify(next.call.arguments),
        }
      : { type: 'message', role: 'assistant', id: `msg_${id}`, content: [{ type: 'output_text', text: next.text }] };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.created', response: { id } },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id, output: [], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } },
    ])
      response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    response.end();
  });
  return { server, seen };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.env.PORT ?? 4030);
  fakeOpenRouter().server.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`fake OpenRouter on ${port}`));
}
