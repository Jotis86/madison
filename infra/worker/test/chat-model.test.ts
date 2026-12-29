// The model of one chat: a person chooses a provider and a model for it, and the workspace's model stays for the rest.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GEMINI_DEFAULT_MODEL } from '../../../apps/server/src/runtime/gemini-base.ts';
import type { Provider } from '../src/ports.ts';
import { claudeLines, harness, type Program, toolCall } from './fakes.ts';

const LINES: Record<Provider, string[]> = {
  claude: claudeLines('sess-1', 'Here it is.'),
  codex: [
    JSON.stringify({ type: 'thread.started', thread_id: 'sess-1' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Here it is.' } }),
    JSON.stringify({ type: 'turn.completed' }),
  ],
  gemini: [
    JSON.stringify({ type: 'init', session_id: 'sess-1' }),
    JSON.stringify({ type: 'message', role: 'assistant', content: 'Here it is.' }),
    JSON.stringify({ type: 'result', status: 'success' }),
  ],
};

/** The CLIs of a workspace: `ran` has the model that each got, or null for its default. */
function setup(
  workspace: { provider: Provider; model: string | null } = { provider: 'claude', model: 'claude-workspace' },
  keys?: Provider[],
  images?: { drop: () => Promise<void> },
) {
  const ran: (string | null)[] = [];
  const choice = { ...workspace };
  const h = harness({
    deps: {
      modelChoice: async () => ({ ...choice }),
      ...(images ? { chatImages: images as never } : {}),
      ...(keys ? { hasModelKey: async (_ws: string, provider: Provider) => keys.includes(provider) } : {}),
    },
  });
  const cli =
    (provider: Provider, work?: Program): Program =>
    async (ctx) => {
      const { argv } = ctx.exec;
      const at = argv.indexOf('--model');
      ran.push(at < 0 ? null : argv[at + 1]!);
      if (work) return work(ctx);
      for (const line of LINES[provider]) ctx.out(line);
      return 0;
    };
  const send = async (chatId: string, program: Program) => {
    h.container.programs = [program];
    assert.equal(await h.send(chatId, 'How are my ads doing?'), null);
    await h.settle();
  };
  const choose = (provider: Provider, model: string | null, chatId = 'chat-1') => h.workspace.setChatModel({ chatId, provider, model });
  return { h, ran, choice, cli, send, choose };
}

for (const provider of ['claude', 'codex', 'gemini'] as const)
  test(`${provider}: chosen before the first message and changed in the middle, each answer comes from the model of its message`, async () => {
    const { h, ran, cli, send, choose } = setup({ provider: 'claude', model: 'claude-workspace' });
    assert.deepEqual(choose(provider, 'first-model'), { ok: true });
    assert.deepEqual(await h.workspace.chatRuntime('chat-1'), {
      runtime: provider,
      newChats: 'claude',
      chosen: { provider, model: 'first-model' },
    });
    await send('chat-1', cli(provider));
    assert.deepEqual(choose(provider, 'second-model'), { ok: true });
    assert.deepEqual(choose(provider, 'second-model'), { ok: true });
    await send('chat-1', cli(provider));
    // The provider's default, not the workspace's model.
    assert.deepEqual(choose(provider, null), { ok: true });
    await send('chat-1', cli(provider));
    assert.deepEqual(ran, ['first-model', 'second-model', provider === 'gemini' ? GEMINI_DEFAULT_MODEL : null]);
    assert.deepEqual(
      h.socket.of('model.changed').map((e) => e.payload),
      ['first-model', 'second-model', null].map((model) => ({ provider, model })),
      'the same choice again says nothing',
    );
    // Another chat follows the workspace.
    await send('chat-2', cli('claude'));
    assert.equal(ran.at(-1), 'claude-workspace');
  });

test('a chat that nobody changed follows the workspace, as before', async () => {
  const { h, ran, choice, cli, send } = setup();
  await send('chat-1', cli('claude'));
  choice.model = 'claude-other';
  await send('chat-1', cli('claude'));
  assert.deepEqual(ran, ['claude-workspace', 'claude-other']);
  assert.equal((await h.workspace.chatRuntime('chat-1')).chosen, null);
});

test('a chat that had a message keeps its provider', async () => {
  const { h, cli, send, choose } = setup();
  await send('chat-1', cli('claude'));
  const answer = choose('gemini', 'gemini-pro');
  assert.equal(answer.ok, false);
  assert.equal(!answer.ok && answer.status, 409);
  assert.equal((await h.workspace.chatRuntime('chat-1')).chosen, null);
  assert.equal(h.socket.of('model.changed').length, 0);
});

test('what goes on from a card keeps the model of its message; the next message has the new one', async () => {
  for (const before of ['claude-chosen', undefined]) {
    const { h, ran, cli, send, choose } = setup();
    if (before) choose('claude', before);
    const asks: Program = async (ctx) => {
      ctx.out(LINES.claude[0]!);
      const run = /\/t\/[0-9a-f]{64}/.exec(JSON.stringify([ctx.exec.argv, ctx.exec.options.env]))![0];
      await ctx.request(`http://tools.madison.internal${run}/mcp`, { method: 'POST', body: toolCall('propose_plan', { plan: 'A plan' }) });
      return ctx.killed;
    };
    h.workspace.setChatMode({ chatId: 'chat-1', permissionMode: 'plan' });
    await send('chat-1', cli('claude', asks));
    const { requestId } = h.socket.of('request.opened')[0]!.payload as { requestId: string };
    assert.deepEqual(choose('claude', 'claude-later'), { ok: true });
    h.container.programs = [cli('claude')];
    const person = { chatId: 'chat-1', cardId: requestId, userId: 'u-1', userEmail: 'staff@example.com' };
    assert.deepEqual(h.workspace.answerPlan({ ...person, approve: true }), { ok: true });
    await h.settle();
    await send('chat-1', cli('claude'));
    const first = before ?? 'claude-workspace';
    assert.deepEqual(ran, [first, first, 'claude-later']);
  }
});

test('the key of the chosen provider counts, not the one of the workspace', async () => {
  const without = setup(undefined, ['claude']);
  without.choose('gemini', 'gemini-pro');
  assert.equal(await without.h.send('chat-1', 'Hi'), null);
  await without.h.settle();
  assert.match(String((without.h.socket.of('error')[0]!.payload as { message: string }).message), /Gemini/);
  assert.deepEqual(without.ran, []);

  const withIt = setup(undefined, ['gemini']);
  withIt.choose('gemini', 'gemini-pro');
  await withIt.send('chat-1', withIt.cli('gemini'));
  assert.deepEqual(withIt.ran, ['gemini-pro']);
});

test('names that are no model, and a chat that is deleted for good', async () => {
  const { h, cli, send, choose } = setup();
  for (const model of ['', '-p', '--model', 'a b', 'a/b', 'a:b', '../x', 'sk-ant-abcdefgh', 'x'.repeat(101)])
    assert.equal(choose('claude', model).ok, false, model);
  assert.equal(choose('other' as Provider, null).ok, false);
  assert.equal(choose('claude', 7 as unknown as string).ok, false);
  assert.equal(choose('claude', 'claude-x', 'not an id!').ok, false);
  assert.equal(h.socket.of('model.changed').length, 0);

  assert.deepEqual(choose('claude', 'claude-chosen'), { ok: true });
  await send('chat-1', cli('claude'));
  assert.equal((await h.workspace.purgeChat('chat-1')).ok, true);
  assert.equal(h.sql.exec('SELECT 1 FROM chat_models').toArray().length, 0);
});

test('the title of a chat comes from the provider of that chat, not from the one of the workspace', async () => {
  const { h, choose } = setup();
  h.upstream.answer = () => Response.json({ candidates: [{ content: { parts: [{ text: 'Meta CPA jump' }] } }] });
  assert.equal(choose('gemini', 'gemini-3.8-flash').ok, true);
  assert.deepEqual(await h.workspace.writeTitle({ chatId: 'chat-1', text: 'Why did Meta CPA jump?' }), {
    ok: true,
    title: 'Meta CPA jump',
  });
  h.upstream.answer = () => Response.json({ content: [{ type: 'text', text: 'Meta CPA jump' }] });
  assert.equal((await h.workspace.writeTitle({ chatId: 'chat-2', text: 'Why did Meta CPA jump?' })).ok, true);
  assert.equal((await h.workspace.writeTitle({ text: 'Why did Meta CPA jump?' })).ok, true);
  assert.deepEqual(
    h.upstream.got.map(({ url }) => (url.includes(':generateContent') ? 'gemini' : url.includes('/v1/messages') ? 'claude' : url)),
    ['gemini', 'claude', 'claude'],
  );
  assert.equal((await h.workspace.writeTitle({ chatId: 'not an id!', text: 'Hi' })).ok, false);
});

test('no model is stored for a chat that is being deleted', async () => {
  let gone = () => {};
  const { h, choose } = setup(undefined, undefined, { drop: () => new Promise<void>((resolve) => (gone = resolve)) });
  assert.deepEqual(choose('claude', 'claude-first'), { ok: true });
  const purged = h.workspace.purgeChat('chat-1');
  const meanwhile = choose('claude', 'claude-late');
  assert.ok(!meanwhile.ok && meanwhile.status === 409 && meanwhile.message.includes('being deleted'));
  await new Promise((resolve) => setImmediate(resolve));
  gone();
  assert.deepEqual(await purged, { ok: true });
  assert.equal(h.sql.exec('SELECT 1 FROM chat_models').toArray().length, 0);
});

test('a message of a person who is held to the workspace: the chat follows the workspace again, and keeps its provider', async () => {
  const { h, ran, choice, cli, choose } = setup();
  let count = 0;
  const held = async (chatId: string, program: Program) => {
    h.container.programs = [program];
    const messageId = `held-${++count}`;
    const answer = await h.workspace.sendMessage({ chatId, messageId, text: 'Hi', onWorkspaceModel: true, userEmail: 'mia@example.com' });
    await h.settle();
    return answer.ok;
  };
  const chosenIn = async (chatId: string) => (await h.workspace.chatRuntime(chatId)).chosen;
  choose('claude', 'claude-chosen');
  assert.ok(await held('chat-1', cli('claude')));
  assert.equal(await chosenIn('chat-1'), null);
  // No copy of the model of that moment: the chat goes on with what the workspace has.
  choice.model = 'claude-other';
  assert.ok(await held('chat-1', cli('claude')));
  assert.deepEqual(ran, ['claude-workspace', 'claude-other']);
  assert.deepEqual(
    h.socket.of('model.changed').map((e) => e.payload),
    [
      { provider: 'claude', model: 'claude-chosen' },
      { provider: 'claude', model: null },
    ],
  );
  // On another provider than the workspace: its default, never the model of the other company.
  choose('gemini', 'gemini-pro', 'chat-2');
  assert.ok(await held('chat-2', cli('gemini')));
  assert.ok(await held('chat-2', cli('gemini')));
  assert.deepEqual(ran.slice(2), [GEMINI_DEFAULT_MODEL, GEMINI_DEFAULT_MODEL]);
});

test('a message that is refused, or sent again, leaves the model of the chat', async () => {
  const { h, ran, cli, choose } = setup();
  let end = () => {};
  const going = new Promise<void>((resolve) => (end = resolve));
  const slow: Program = async (ctx) => {
    await going;
    for (const line of LINES.claude) ctx.out(line);
    return 0;
  };
  choose('claude', 'claude-chosen');
  h.container.programs = [cli('claude', slow)];
  const send = (messageId: string, more: { onWorkspaceModel?: boolean } = {}) =>
    h.workspace.sendMessage({ chatId: 'chat-1', messageId, text: 'Hi', userEmail: 'mia@example.com', ...more });
  assert.equal((await send('m-1')).ok, true);
  const busy = await send('m-2', { onWorkspaceModel: true });
  assert.equal(!busy.ok && busy.status, 409);
  end();
  await h.settle();
  assert.equal((await send('m-1', { onWorkspaceModel: true })).ok, true);
  assert.deepEqual((await h.workspace.chatRuntime('chat-1')).chosen, { provider: 'claude', model: 'claude-chosen' });
  assert.deepEqual(ran, ['claude-chosen']);
});
