/**
 * Tests of scripts/stop-rules: what it asks, and whether Madison may go away after it. No Docker: a `docker` that writes down how it was
 * called, and answers as apps/scheduler/src/stop-rules.ts does. What that one says is tested in apps/scheduler/src/stop-rules.test.ts.
 *
 *   node --test scripts/stop-rules.test.mjs
 */
import './checks/test-temp.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

const REPO = join(import.meta.dirname, '..');
const OK = 0;
const CHOOSE = 10;
const UNREAD = 11;
const LEFT = 12;

/** `count`, `pause`: the exit codes of the script in the container, one for each call. `running`: the services that run. */
function madison({ count = [OK], pause = [OK], running = 'scheduler' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'madison-stop-rules-'));
  for (const folder of ['scripts', 'bin']) mkdirSync(join(root, folder));
  cpSync(join(REPO, 'scripts/stop-rules'), join(root, 'scripts/stop-rules'));
  for (const [action, codes] of Object.entries({ count, pause })) writeFileSync(join(root, action), `${codes.join('\n')}\n`);
  const docker = `#!/bin/sh
echo "$*" >> '${root}/calls'
case "$*" in
  'compose ps '*) echo '${running}' ;;
  'compose exec '*)
    for action in "$@"; do :; done
    echo "the words of $action"
    echo '  - A rule'
    echo '  1. The first choice'
    [ ! -e "${root}/slow" ] || { touch "${root}/pauses"; sleep 20; }
    code="$(head -n 1 "${root}/$action")"
    sed -i.old 1d "${root}/$action"
    exit "$code" ;;
esac
`;
  writeFileSync(join(root, 'bin/docker'), docker, { mode: 0o755 });
  /** `input`: what the person types. Without it nobody can be asked. */
  const run = (args = [], input) => {
    const { status, stdout, stderr } = spawnSync('bash', [join(root, 'scripts/stop-rules'), ...args], {
      env: {
        PATH: `${join(root, 'bin')}${delimiter}${process.env.PATH}`,
        HOME: root,
        ...(input === undefined ? {} : { MADISON_SETUP_TEST_ANSWERS: '1' }),
      },
      input: input ?? '',
      encoding: 'utf8',
      timeout: 20_000,
    });
    const calls = existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8').trim().split('\n') : [];
    const actions = calls.filter((call) => call.startsWith('compose exec')).map((call) => call.split(' ').at(-1));
    for (const call of calls) assert.match(call, /^compose (?:exec|ps) /, 'it stops and deletes nothing');
    return { status, said: stdout + stderr, actions };
  };
  return { run, root };
}

test('no rule that changes ads without asking is on: no question', () => {
  const { status, said, actions } = madison().run();
  assert.equal(status, 0);
  assert.equal(said, 'the words of count\n  - A rule\n');
  assert.deepEqual(actions, ['count']);
});

test('a person chooses: Enter and 1 pause, 2 keeps, another answer asks again, and the end of the input cancels', () => {
  for (const [typed, status, actions] of [
    ['\n', 0, ['count', 'pause']],
    ['1\n', 0, ['count', 'pause']],
    ['2\n', 0, ['count']],
    ['3\nyes\n12\n2\n', 0, ['count']],
    ['', 1, ['count']],
  ]) {
    const ran = madison({ count: [CHOOSE] }).run([], typed);
    assert.equal(ran.status, status, JSON.stringify(typed));
    assert.deepEqual(ran.actions, actions, JSON.stringify(typed));
    if (status === 1) assert.match(ran.said, /Cancelled\. Nothing was stopped or deleted\./);
  }
});

test('nobody to ask: only the flag chooses, and Madison stays without it', () => {
  const none = madison({ count: [CHOOSE] }).run();
  assert.equal(none.status, 1);
  assert.match(none.said, /--rules pause-automatic or --rules keep/);
  assert.deepEqual(none.actions, ['count']);
  const quiet = madison({ count: [CHOOSE] }).run(['--no-questions'], '1\n');
  assert.equal(quiet.status, 1);
  assert.deepEqual(quiet.actions, ['count']);
  assert.deepEqual(madison({ count: [CHOOSE] }).run(['--rules', 'keep']).actions, ['count']);
  const paused = madison({ count: [CHOOSE] }).run(['--rules', 'pause-automatic']);
  assert.equal(paused.status, 0);
  assert.deepEqual(paused.actions, ['count', 'pause']);
});

test('a rule that could not be paused: what is off and still on is said, then try again, go on or cancel', () => {
  const again = madison({ count: [CHOOSE], pause: [LEFT, OK] }).run([], '1\n\n');
  assert.equal(again.status, 0);
  assert.deepEqual(again.actions, ['count', 'pause', 'pause']);
  assert.equal(madison({ count: [CHOOSE], pause: [LEFT] }).run([], '1\n2\n').status, 0);
  const left = madison({ count: [CHOOSE], pause: [LEFT] }).run([], '1\n3\n');
  assert.equal(left.status, 1);
  assert.match(left.said, /Cancelled\. Madison was not removed\. Rules that were paused stay paused\./);
  const script = madison({ count: [CHOOSE], pause: [LEFT] }).run(['--rules', 'pause-automatic']);
  assert.equal(script.status, 1);
  assert.match(script.said, /the words of pause/);
  assert.match(script.said, /Some rules are still on/);
});

test('rules that cannot be read: Enter cancels, 2 goes on, and with nobody to ask only --rules keep goes on', () => {
  for (const [count, words] of [
    [{ count: [UNREAD] }, /the words of count/],
    [{ count: [1], running: 'web' }, /Madison is off.*Start Madison and try again/],
    [{ count: [1] }, /This version of Madison cannot read your rules\. Update first, or turn them off in Zernio: https:/],
  ]) {
    const cancelled = madison(count).run([], '\n');
    assert.equal(cancelled.status, 1);
    assert.match(cancelled.said, words);
    assert.equal(madison(count).run([], '2\n').status, 0);
    assert.equal(madison(count).run().status, 1);
    assert.equal(madison(count).run(['--rules', 'pause-automatic']).status, 1);
    assert.equal(madison(count).run(['--rules', 'keep']).status, 0);
  }
  // The output of a container that has no such script is not shown.
  assert.doesNotMatch(madison({ count: [1] }).run([], '\n').said, /the words of count/);
});

test('a pause that ends unsure asks to cancel or go on, and does not start again by itself', () => {
  const ran = madison({ count: [CHOOSE], pause: [UNREAD] }).run([], '1\n2\n');
  assert.equal(ran.status, 0);
  assert.deepEqual(ran.actions, ['count', 'pause']);
});

test('a pause that breaks off says so, and cancel is the default', () => {
  for (const [typed, status] of [
    ['1\n\n', 1],
    ['1\n2\n', 0],
  ]) {
    const ran = madison({ count: [CHOOSE], pause: [137] }).run([], typed);
    assert.equal(ran.status, status);
    assert.match(ran.said, /The pause did not finish\. Some rules may be paused already\./);
    assert.doesNotMatch(ran.said, /Update first|Madison is off/);
  }
});

test('the choices are shown only to a person who is asked', () => {
  const choices = /1\. The first choice/;
  assert.match(madison({ count: [CHOOSE] }).run([], '2\n').said, choices);
  assert.match(madison({ count: [UNREAD] }).run(['--rules', 'pause-automatic'], '2\n').said, choices);
  for (const code of [CHOOSE, UNREAD]) {
    for (const args of [[], ['--rules', 'keep']]) assert.doesNotMatch(madison({ count: [code] }).run(args).said, choices);
    assert.doesNotMatch(madison({ count: [code] }).run(['--rules', 'keep'], '').said, choices);
  }
  assert.doesNotMatch(madison({ count: [1], running: '' }).run().said, /1\. Cancel/);
});

test('Ctrl-C while the rules are paused: Madison stays, and the person hears that some can be paused', async () => {
  const m = madison({ count: [OK] });
  writeFileSync(join(m.root, 'count'), `${CHOOSE}\n`);
  // Slow only from the pause on.
  const docker = join(m.root, 'bin/docker');
  writeFileSync(docker, readFileSync(docker, 'utf8').replace('[ ! -e ', '[ "$action" != pause ] || [ ! -e '), { mode: 0o755 });
  writeFileSync(join(m.root, 'slow'), '');
  const child = spawn('bash', [join(m.root, 'scripts/stop-rules'), '--rules', 'pause-automatic'], {
    env: { PATH: `${join(m.root, 'bin')}${delimiter}${process.env.PATH}`, HOME: m.root },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (piece) => (said += piece));
  const ended = new Promise((resolve) => child.on('close', resolve));
  for (let i = 0; i < 400 && !existsSync(join(m.root, 'pauses')); i++) await new Promise((next) => setTimeout(next, 50));
  assert.ok(existsSync(join(m.root, 'pauses')), said);
  // As a terminal does it: to every program of the group.
  process.kill(-child.pid, 'SIGINT');
  assert.equal(await ended, 130, said);
  assert.match(said, /Madison was not removed\. Some rules may be paused already\. Check them in Zernio: https:/);
});

test('a wrong word of the command line ends with code 2 and reads nothing', () => {
  for (const args of [['--rules'], ['--rules', 'pause'], ['--yes']]) {
    const { status, actions } = madison().run(args);
    assert.equal(status, 2, args.join(' '));
    assert.deepEqual(actions, []);
  }
});
