// What a person picks in the `/` and `@` menus reaches the model as a note ahead of the message, as self-hosted.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORK_DIR } from '../src/config.ts';
import { claudeLines, fakeSql, harness, type Harness, type Program, toolCall } from './fakes.ts';

const answers = async ({ out }: { out: (line: string) => void }) => {
  for (const line of claudeLines('cli-1', 'Done.')) out(line);
  return 0;
};
/** A sandbox whose folder has `there`; what was looked up goes to `asked`. */
function withFiles(h: Harness, there: string[], asked: string[][] = []): void {
  h.container.helper = (argv) => {
    const at = argv.findIndex((arg) => arg.includes('for path; do'));
    if (at < 0) return undefined;
    assert.equal(argv[at + 2], WORK_DIR);
    const paths = argv.slice(at + 3);
    asked.push(paths);
    return { code: 0, out: new TextEncoder().encode(paths.filter((path) => there.includes(path)).join('\n')) };
  };
}
const prompts = (h: Harness) => h.container.execs.filter(({ argv }) => argv[0] === 'claude').map(({ stdin }) => stdin);

test('a skill, a tool, files and a record of the menus come as a note before the message; other words with a slash or an at sign do not', async () => {
  const h = harness();
  const asked: string[][] = [];
  withFiles(h, ['.claude/skills/ad-copy/SKILL.md', 'knowledge/products/shoes.md', 'assets/brand/logo.svg', 'knowledge/tools.md'], asked);
  h.container.programs = [answers];
  const alert = `alert/${'a'.repeat(24)}`;
  const text = `/ad-copy /render_chart /etc/passwd /nothing @products/shoes, @assets/brand/logo.svg. @knowledge/tools.md @${alert} @knowledge/../../etc/passwd @anna /ask_question`;
  await h.send('chat-1', text);
  await h.settle();
  const [prompt] = prompts(h);
  assert.ok(prompt!.endsWith(`Their message follows as typed.]\n\n${text}`));
  const lines = prompt!.split('\n').filter((line) => line.startsWith('- '));
  assert.deepEqual(
    lines.map((line) => line.split(':')[0]),
    [
      '- Command /ad-copy',
      '- Command /render_chart',
      '- Reference @products/shoes',
      '- Reference @assets/brand/logo.svg',
      '- Reference @knowledge/tools.md',
      `- Reference @${alert}`,
    ],
  );
  assert.match(lines[0]!, /Read `\.claude\/skills\/ad-copy\/SKILL\.md` and follow it/);
  assert.match(lines[3]!, /image\/svg\+xml/);
  assert.ok(asked.flat().every((path) => !path.includes('..')));
  // The chat keeps the message as typed.
  assert.ok(h.socket.texts().includes(`user: ${text}`));
});

test('a message with no such name asks the sandbox nothing, and a look-up that fails leaves the message as it is', async () => {
  const h = harness();
  const asked: string[][] = [];
  withFiles(h, [], asked);
  h.container.programs = [answers];
  await h.send('chat-1', 'How is spend?');
  await h.settle();
  assert.deepEqual(asked, []);
  h.container.helper = (argv) => (argv.some((arg) => arg.includes('for path; do')) ? { code: 1 } : undefined);
  await h.send('chat-1', '/ad-copy please');
  await h.settle();
  const [first, second] = prompts(h);
  assert.equal(first, 'How is spend?');
  assert.ok(second!.endsWith('/ad-copy please') && !second!.includes('[Note from'));
});

test('what the app tells with a message reaches the model before it, also after a wait in the line, and is no word of the person', async () => {
  const h = harness();
  h.container.programs = [answers, answers];
  const note = '[Madison: the ad change "Shoes" is on the ad network.]';
  const send = (n: string, text: string, more: { note?: string } = {}) =>
    h.workspace.sendMessage({ chatId: 'chat-1', messageId: n.repeat(24), text, userEmail: 'ana@example.com', ...more });
  assert.equal((await send('a', 'How is spend?', { note })).ok, true);
  await h.settle();
  assert.equal((await send('b', 'And now?')).ok, true);
  await h.settle();
  const [first, second] = prompts(h);
  assert.equal(first, `${note}\n\nHow is spend?`);
  assert.equal(second, 'And now?');
  assert.ok(h.socket.texts().includes('user: How is spend?'));
});

const TITLE = '[Madison: how the ad changes stand that a person confirmed in this chat.]';
const lineOf = (n: number, how: string) => `- "Ad ${n}" (change ${String(n).padStart(24, '0')}): ${how}`;
const DONE = lineOf(1, 'done. It is on the ad network.');
const FAILED = lineOf(2, 'failed. It failed. Nothing was created.');
const RUNS = lineOf(3, 'in progress. Zernio still writes it. Do not stage it again.');
const noteWith = (...lines: string[]) => [TITLE, ...lines].join('\n');
/** Sends messages one after another, each with the whole note of the app, and gives what the agent got. */
function talk(h: Harness) {
  let count = 0;
  return async (note: string | null): Promise<string> => {
    count += 1;
    const messageId = `m${count}`;
    const sent = await h.workspace.sendMessage({
      chatId: 'chat-1',
      messageId,
      text: 'And now?',
      userEmail: 'ana@example.com',
      ...(note === null ? {} : { note }),
    });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    await h.settle();
    return prompts(h).at(-1)!;
  };
}

test('the agent hears how an ad change ended once, and of one that runs with each message', async () => {
  const h = harness();
  h.container.programs = Array.from({ length: 6 }, () => answers);
  const send = talk(h);
  assert.equal(await send(noteWith(RUNS, DONE)), `${noteWith(RUNS, DONE)}\n\nAnd now?`);
  assert.equal(await send(noteWith(RUNS, FAILED, DONE)), `${noteWith(RUNS, FAILED)}\n\nAnd now?`);
  // The third one ended. The first one was told two messages ago.
  const ended = lineOf(3, 'failed. It failed.');
  assert.equal(await send(noteWith(ended, FAILED, DONE)), `${noteWith(ended)}\n\nAnd now?`);
  // A message with no note, as when the app could not read the results.
  assert.equal(await send(null), 'And now?');
  assert.equal(await send(noteWith(ended, FAILED, DONE)), 'And now?');
  // Another end of the same change is news.
  const other = lineOf(1, 'the result is not known. Check the ad account before you stage it again.');
  assert.equal(await send(noteWith(other, ended, FAILED)), `${noteWith(other)}\n\nAnd now?`);
});

test('the agent hears an end again when it did not answer the message that told it', async () => {
  const h = harness();
  const fails = async ({ out }: { out: (line: string) => void }) => {
    out(claudeLines('cli-1', 'Done.')[0]!);
    return 1;
  };
  h.container.programs = [answers, fails, answers, answers];
  const send = talk(h);
  await send(null);
  assert.ok((await send(noteWith(DONE))).includes(DONE));
  assert.ok((await send(noteWith(DONE))).includes(DONE), 'nobody knows if it read the one before');
  assert.ok(!(await send(noteWith(DONE))).includes(DONE));
});

test('the agent hears an end again after the message that told it was edited', async () => {
  const h = harness();
  h.container.programs = Array.from({ length: 5 }, () => answers);
  const send = talk(h);
  await send(noteWith(DONE));
  await send(noteWith(FAILED, DONE));
  assert.equal((await h.workspace.rewindChat({ chatId: 'chat-1', messageId: 'm2' })).ok, true);
  // Its session is a new one, and the history has no notes.
  const again = await send(noteWith(FAILED, DONE));
  assert.ok(again.includes(noteWith(FAILED, DONE)), again);
  assert.equal(await send(noteWith(FAILED, DONE)), 'And now?');
});

test('the agent hears an end again in a new session that began without a note', async () => {
  const h = harness();
  h.container.programs = Array.from({ length: 6 }, () => answers);
  const send = talk(h);
  await send(noteWith(DONE));
  // The session is lost with this turn, and the next message, as one that a routine sends, has no note.
  h.backups.failBackup = true;
  await send(null);
  h.backups.failBackup = false;
  assert.ok((await send(null)).includes('the end of the history'));
  assert.equal(await send(noteWith(DONE)), `${noteWith(DONE)}\n\nAnd now?`);
  assert.equal(await send(noteWith(DONE)), 'And now?');
});

test('the agent hears an end again when an older version saved the session, or the first turn of a new one had no answer', async () => {
  const sql = fakeSql();
  const h = harness({ deps: { sql } });
  const fails = async ({ out }: { out: (line: string) => void }) => {
    out(claudeLines('cli-1', 'Done.')[0]!);
    return 1;
  };
  h.container.programs = [answers, answers, answers, fails, answers];
  const send = talk(h);
  await send(noteWith(DONE));
  // That version keeps the copy and knows nothing of the note.
  sql.exec("UPDATE homes SET record = json_set(record, '$.id', 'backup-of-the-older-one')");
  assert.ok((await send(noteWith(DONE))).includes(DONE));
  h.backups.failBackup = true;
  await send(null);
  h.backups.failBackup = false;
  assert.ok((await send(noteWith(DONE))).includes(DONE));
  assert.ok((await send(noteWith(DONE))).includes(DONE), 'the new session did not answer');
});

test('the agent hears an end again when its session was not saved', async () => {
  const h = harness();
  h.container.programs = Array.from({ length: 3 }, () => answers);
  const send = talk(h);
  h.backups.failBackup = true;
  await send(noteWith(DONE));
  h.backups.failBackup = false;
  const again = await send(noteWith(DONE));
  assert.ok(again.includes('the end of the history') && again.includes(noteWith(DONE)), again);
  assert.equal(await send(noteWith(DONE)), 'And now?');
});

for (const kept of [true, false])
  test(`a turn that waits on a card: the agent ${kept ? 'does not hear an end again after it' : 'hears an end again when that session was not saved'}`, async () => {
    const h = harness();
    const asks: Program = async (ctx) => {
      ctx.out(claudeLines('cli-1', '')[0]!);
      const run = /\/t\/[0-9a-f]{64}/.exec(JSON.stringify(ctx.exec.argv))![0];
      const body = toolCall('account_groups_create_account_group', { name: 'Team A' });
      await ctx.request(`http://zernio.madison.internal${run}/mcp`, { method: 'POST', body });
      return ctx.killed;
    };
    h.container.programs = [asks, answers, answers, answers];
    const send = talk(h);
    h.backups.failBackup = !kept;
    assert.ok((await send(noteWith(DONE))).includes(DONE));
    h.backups.failBackup = false;
    const cardId = h.socket.cards()[0]!.id;
    const answer = { chatId: 'chat-1', cardId, allow: true, userId: 'u-1', userEmail: 'ana@example.com' };
    assert.deepEqual(h.workspace.answerCard(answer), { ok: true });
    await h.settle();
    assert.equal((await send(noteWith(DONE))).includes(DONE), !kept);
    assert.equal(await send(noteWith(DONE)), 'And now?');
  });

test('after a change of the model the agent hears an end again only in a new session', async () => {
  const h = harness();
  h.container.programs = Array.from({ length: 4 }, () => answers);
  const send = talk(h);
  const choose = (model: string) =>
    assert.deepEqual(h.workspace.setChatModel({ chatId: 'chat-1', provider: 'claude', model }), { ok: true });
  const last = () => h.container.execs.filter(({ argv }) => argv[0] === 'claude').at(-1)!.argv;
  await send(noteWith(DONE));
  // The other model goes on in the same session, which has the note.
  choose('claude-other');
  assert.equal(await send(noteWith(DONE)), 'And now?');
  assert.ok(last().includes('claude-other') && last().includes('--resume'));
  // The session is lost with this turn: the next model starts a new one.
  h.backups.failBackup = true;
  await send(null);
  h.backups.failBackup = false;
  choose('claude-third');
  assert.ok((await send(noteWith(DONE))).includes(noteWith(DONE)));
  assert.ok(last().includes('claude-third') && !last().includes('--resume'));
});
