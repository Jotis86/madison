/**
 * Tests of scripts/update, the update of a git clone. A folder is the public repository, with two releases; `docker`, `curl`,
 * scripts/backup and scripts/setup are made up. Nothing leaves this computer.
 *
 *   node --test scripts/update.test.mjs
 */
import './checks/test-temp.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

const REPO = join(import.meta.dirname, '..');
const OLD = '0.1.9';
const NEW = '0.1.10';
const BACKUP = 'backups/madison-2026-01-31-180000.tar.gz';

/**
 * `backup`, `setup`: the exit codes of the two scripts, or what they do more. `newest`: what GitHub names. `on`: a release or a branch.
 * `name`: of the repository.
 */
function madison(t, { on = `v${OLD}`, backup = 0, setup = 0, newest = `v${NEW}`, docker = 0, name = 'zernio-dev/madison.git' } = {}) {
  const does = (step) => (typeof step === 'number' ? `[ ${step} = 0 ] || exit ${step}` : step);
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'madison update ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['bin', 'home', 'source/scripts']) mkdirSync(join(root, folder), { recursive: true });
  const env = {
    PATH: `${join(root, 'bin')}${delimiter}${process.env.PATH}`,
    HOME: join(root, 'home'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = (folder, ...args) =>
    execFileSync('git', ['-C', join(root, folder), '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  const put = (path, text, mode = 0o644) => writeFileSync(join(root, path), text, { mode });

  // The public repository: two releases, on main.
  const release = (version) => {
    put(
      'source/compose.yaml',
      `image: madison-web:\${MADISON_VERSION:-${version}}\nimage: madison-agent:\${MADISON_VERSION:-${version}}\n`,
    );
    put('source/README.md', `Madison ${version}\n`);
    put('source/scripts/setup', `#!/bin/sh\necho "setup ${version}" >> '${root}/steps'\n${does(setup)}\n`, 0o755);
    // A file that only this version has. Git writes it first, and the folder of the scripts later.
    put(`source/a-${version}`, 'of Madison\n');
    git('source', 'add', '.');
    git('source', 'commit', '-q', '-m', version);
    git('source', 'tag', `v${version}`);
  };
  git('source', 'init', '-q', '-b', 'main');
  put('source/.gitignore', '.env\n/company/\n/backups/\n');
  put(
    'source/scripts/backup',
    `#!/bin/sh\necho backup >> '${root}/steps'\n${does(backup)}\nmkdir -p backups\necho data > ${BACKUP}\necho 'Backup: ${BACKUP}'\n`,
    0o755,
  );
  cpSync(join(REPO, 'scripts/update'), join(root, 'source/scripts/update'));
  release(OLD);
  // main has a commit after the release.
  if (on === 'main') git('source', 'commit', '-q', '--allow-empty', '-m', 'After the release');
  mkdirSync(join(root, name, '..'), { recursive: true });
  git('.', 'clone', '-q', '--bare', join(root, 'source'), join(root, name));
  git('.', 'clone', '-q', '-c', 'advice.detachedHead=false', '--branch', on.startsWith('v') ? on : 'main', join(root, name), 'madison');
  if (!on.startsWith('v') && on !== 'main') git('madison', 'checkout', '-q', '-b', on);

  // The new release has another scripts/update, of another length: what it says never runs in the update to it.
  put('source/scripts/update', `#!/usr/bin/env bash\n${'echo "the new script runs"\nexit 9\n'.repeat(400)}`, 0o755);
  release(NEW);
  git('source', 'push', '-q', '--tags', join(root, name), 'main');

  put('bin/docker', `#!/bin/sh\necho "$*" >> '${root}/docker'\nexit ${docker}\n`, 0o755);
  // Without `newest`, GitHub does not answer.
  put(
    'bin/curl',
    `#!/bin/sh\necho "$*" >> '${root}/curl'\n${newest ? `printf %s 'https://github.com/zernio-dev/madison/releases/tag/${newest}'` : 'exit 6'}\n`,
    0o755,
  );
  put('madison/.env', 'MADISON_PORT=3100\n');
  mkdirSync(join(root, 'madison/company'));
  put('madison/company/madison.yaml', 'mine\n');

  const run = (...args) => {
    const { status, stdout, stderr } = spawnSync(join(root, 'madison/scripts/update'), args, {
      cwd: '/',
      env,
      encoding: 'utf8',
      timeout: 60_000,
    });
    const lines = (file) => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8').trim().split('\n') : []);
    const calls = lines('docker');
    for (const call of calls) assert.equal(call, 'info', 'it starts and stops nothing itself');
    assert.equal(readFileSync(join(root, 'madison/.env'), 'utf8'), 'MADISON_PORT=3100\n');
    assert.deepEqual(readdirSync(join(root, 'madison/company')), ['madison.yaml']);
    return { status, said: stdout + stderr, steps: lines('steps'), asked: lines('curl') };
  };
  const files = () => readFileSync(join(root, 'madison/README.md'), 'utf8').trim();
  return { root, env, run, files, git: (...args) => git('madison', ...args), put: (path, text) => put(`madison/${path}`, text) };
}

/** It stopped before the backup: the files, the commit and the branch are as they were. */
function stopsFirst(m, why) {
  const before = [m.git('rev-parse', 'HEAD'), m.git('status', '--porcelain', '--branch'), m.git('stash', 'list')];
  const { status, said, steps } = m.run();
  assert.equal(status, 1, said);
  assert.match(said, why);
  assert.equal(said.match(/^Stopped: /gm).length, 1, said);
  assert.deepEqual(steps, []);
  assert.deepEqual([m.git('rev-parse', 'HEAD'), m.git('status', '--porcelain', '--branch'), m.git('stash', 'list')], before);
  return said;
}

test('a clone of a release: a backup, the files of the newest release, and its setup', (t) => {
  const m = madison(t);
  const { status, said, steps, asked } = m.run();
  assert.equal(status, 0, said);
  assert.deepEqual(steps, ['backup', `setup ${NEW}`]);
  assert.equal(m.files(), `Madison ${NEW}`);
  assert.equal(m.git('describe', '--tags', '--exact-match'), `v${NEW}`);
  assert.doesNotMatch(said, /Stopped|the new script runs|git checkout v/);
  // One question, which says nothing of the install.
  assert.equal(asked.length, 1);
  assert.match(asked[0], /https:\/\/github\.com\/zernio-dev\/madison\/releases\/latest$/);
  assert.doesNotMatch(asked[0], /0\.1\.\d/);
});

test('a clone on main gets the new commits, and stays on main', (t) => {
  const m = madison(t, { on: 'main' });
  // A person who wants another form of `git pull` for their own work.
  m.git('config', 'pull.rebase', 'true');
  const { status, said, steps } = m.run();
  assert.equal(status, 0, said);
  assert.deepEqual(steps, ['backup', `setup ${NEW}`]);
  assert.equal(m.files(), `Madison ${NEW}`);
  assert.equal(m.git('symbolic-ref', '--short', 'HEAD'), 'main');
});

for (const newest of [`v${OLD}`, 'v0.1.8'])
  test(`with the newest version (${newest} is the newest release), nothing happens`, (t) => {
    const { status, said, steps } = madison(t, { newest }).run();
    assert.equal(status, 0, said);
    assert.equal(said, `You have the newest version: ${OLD}. If an older one still runs, run scripts/setup.\n`);
    assert.deepEqual(steps, []);
  });

test('a changed file of Madison stops it, by its name; .env, company/ and a new file do not', (t) => {
  const m = madison(t);
  m.put('README.md', 'my own words\n');
  m.put('compose.yaml', `${readFileSync(join(m.root, 'madison/compose.yaml'), 'utf8')}# mine\n`);
  m.put('notes.txt', 'a new file\n');
  const said = stopsFirst(m, /files of Madison are changed here/);
  assert.ok(said.endsWith('\nREADME.md\ncompose.yaml\n'), said);
  assert.equal(readFileSync(join(m.root, 'madison/README.md'), 'utf8'), 'my own words\n');

  m.git('checkout', '-q', '--', 'README.md', 'compose.yaml');
  assert.equal(m.run().status, 0);
  assert.equal(readFileSync(join(m.root, 'madison/notes.txt'), 'utf8'), 'a new file\n');
});

test('it stops before the backup when it cannot update', async (t) => {
  await t.test('on another branch', (s) =>
    stopsFirst(madison(s, { on: 'mine' }), /on the branch mine, and .* only on a release or on main/),
  );
  await t.test('with commits that are only here', (s) => {
    for (const on of [`v${OLD}`, 'main']) {
      const m = madison(s, { on });
      m.git('commit', '-q', '--allow-empty', '-m', 'mine');
      stopsFirst(m, /has commits of its own/);
    }
  });
  await t.test('with no answer from Docker', (s) => stopsFirst(madison(s, { docker: 1 }), /Docker does not answer/));
  await t.test('with no answer from GitHub', (s) => stopsFirst(madison(s, { newest: null }), /GitHub did not answer/));
  await t.test('with another answer from GitHub', (s) => {
    for (const newest of ['', 'v1.2', 'v0.1.10-rc.1', 'v0.1.10 --help', 'v0.1.010'])
      stopsFirst(madison(s, { newest: newest || ' ' }), /the newest release is not known/);
  });
});

test('a clone of another repository, or a folder that is no clone, is not updated; the address of the remote is not shown', (t) => {
  const m = madison(t, { name: 'a-made-up-token/madison.git' });
  assert.doesNotMatch(stopsFirst(m, /not a git clone of github\.com\/zernio-dev\/madison/), /a-made-up-token/);
  rmSync(join(m.root, 'madison/.git'), { recursive: true });
  const { status, said, steps } = m.run();
  assert.equal(status, 1);
  assert.match(said, /not a git clone/);
  assert.deepEqual(steps, []);
});

test('a backup that fails stops the update: the files are those of before', (t) => {
  const m = madison(t, { backup: 1 });
  const { status, said, steps } = m.run();
  assert.equal(status, 1);
  assert.match(said, /Stopped: scripts\/backup ended with an error, so there is no update\. .*The files of Madison did not change\.\n$/);
  assert.deepEqual(steps, ['backup']);
  assert.equal(m.git('describe', '--tags', '--exact-match'), `v${OLD}`);
});

test('when git cannot get the new version, nothing changed, and there is nothing to go back from', async (t) => {
  await t.test('a file of the person is in the place of a new one', (s) => {
    const m = madison(s);
    m.put(`a-${NEW}`, 'of the person\n');
    const { status, said, steps } = m.run();
    assert.equal(status, 1);
    assert.match(
      said,
      new RegExp(`Stopped: git did not get Madison ${NEW}\\. .* still those of Madison ${OLD}, .* The backup is ${BACKUP}\\.\\n$`),
    );
    assert.deepEqual(steps, ['backup']);
    assert.equal(m.files(), `Madison ${OLD}`);
    assert.equal(readFileSync(join(m.root, `madison/a-${NEW}`), 'utf8'), 'of the person\n');
  });
  for (const on of [`v${OLD}`, 'main'])
    await t.test(`a file that only the person's own rules ignore is in the place of a new one (${on})`, (s) => {
      const m = madison(s, { on });
      writeFileSync(join(m.root, 'madison/.git/info/exclude'), `a-${NEW}\n`);
      m.put(`a-${NEW}`, 'of the person\n');
      const { status, said, steps } = m.run();
      assert.equal(readFileSync(join(m.root, `madison/a-${NEW}`), 'utf8'), 'of the person\n');
      assert.equal(status, 1);
      assert.match(said, new RegExp(`did not get Madison ${NEW}\\. .* still those of Madison ${OLD}`));
      assert.deepEqual(steps, ['backup']);
    });
  await t.test('the tag is not there', (s) => {
    const m = madison(s, { newest: 'v0.1.11' });
    const { status, said, steps } = m.run();
    assert.equal(status, 1);
    assert.match(said, /did not get Madison 0\.1\.11\. .* still those of Madison 0\.1\.9/);
    assert.deepEqual(steps, ['backup']);
  });
});

// A run as root can write every folder, so it has no such test.
for (const on of [`v${OLD}`, 'main'])
  test(
    `git that cannot write a folder: setup does not run, and the way back is for the files only (${on})`,
    { skip: process.getuid() === 0 },
    (t) => {
      const m = madison(t, { on });
      const old = m.git('rev-parse', 'HEAD');
      m.put('notes.txt', 'of the person\n');
      const scripts = join(m.root, 'madison/scripts');
      chmodSync(scripts, 0o555);
      const { status, said, steps } = m.run();
      chmodSync(scripts, 0o755);
      assert.equal(status, 1, said);
      assert.deepEqual(steps, ['backup'], 'no setup on files of two versions');
      assert.match(said, new RegExp(`Stopped: git did not get all files of Madison ${NEW}\\.`));
      assert.doesNotMatch(said, /scripts\/restore|docker compose/, 'the data did not change, so the backup is not put back');
      assert.notEqual(m.git('status', '--porcelain', '--untracked-files=no'), '');

      const [paste] = /^cd .*\ngit checkout -f .*$/m.exec(said);
      execFileSync('bash', ['-c', paste], { cwd: '/', stdio: 'pipe' });
      assert.equal(m.git('status', '--porcelain'), '?? notes.txt', 'the new files of Madison are gone, and that of the person is there');
      assert.equal(m.git('rev-parse', 'HEAD'), old);
      assert.equal(m.git('rev-parse', '--abbrev-ref', 'HEAD'), on === 'main' ? 'main' : 'HEAD');
      assert.equal(m.files(), `Madison ${OLD}`);
      // And the next try works. (The made-up backup has always the same name.)
      rmSync(join(m.root, 'madison', BACKUP));
      const again = m.run();
      assert.equal(again.status, 0, again.said);
      assert.deepEqual(again.steps, ['backup', 'backup', `setup ${NEW}`]);
    },
  );

test('a file of Madison that is saved during the backup stops the update, and stays as it is', (t) => {
  const m = madison(t, { backup: 'echo "saved now" > README.md' });
  const { status, said, steps } = m.run();
  assert.equal(status, 1);
  assert.match(said, /files of Madison are changed here.*\nREADME\.md\n$/);
  assert.deepEqual(steps, ['backup']);
  assert.equal(m.files(), 'saved now');
});

test('a backup that says it is well and made no file stops the update', (t) => {
  const { status, said, steps } = madison(t, { backup: 'exit 0' }).run();
  assert.equal(status, 1);
  assert.match(said, /Stopped: the backup is not there/);
  assert.deepEqual(steps, ['backup']);
});

test('a main that does not have the newest release yet is not started', (t) => {
  const m = madison(t, { on: 'main', newest: 'v0.1.11' });
  const { status, said, steps } = m.run();
  assert.equal(status, 1);
  assert.match(said, /Stopped: main does not have Madison 0\.1\.11 yet\./);
  assert.deepEqual(steps, ['backup']);
  assert.equal(m.git('symbolic-ref', '--short', 'HEAD'), 'main');
});

test('a folder that git refuses is not called another repository', (t) => {
  const m = madison(t);
  m.git('remote', 'remove', 'origin');
  const { status, said } = m.run();
  assert.equal(status, 1);
  assert.match(said, /git does not say of which repository/);
});

// Ctrl-C in a terminal goes to every program of the step, so the test sends it to the whole group.
for (const [step, options, steps, words] of [
  ['the backup', { backup: 'touch ready; sleep 20' }, ['backup'], /Stopped: scripts\/backup ended with an error/],
  [
    'a backup that goes on to its end',
    { backup: "trap '' INT; touch ready; until [ -e pressed ]; do sleep 0.1; done" },
    ['backup'],
    /Stopped: you stopped it after the backup/,
  ],
  ['the setup', { setup: 'touch ready; sleep 20' }, ['backup', `setup ${NEW}`], /scripts\/setup did not end well[\s\S]*scripts\/restore/],
])
  test(`Ctrl-C in ${step} stops the update, and it says how things are`, async (t) => {
    const m = madison(t, options);
    const child = spawn(join(m.root, 'madison/scripts/update'), [], {
      cwd: '/',
      env: m.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (said += data));
    const closed = once(child, 'close');
    for (let tries = 0; tries < 400 && !existsSync(join(m.root, 'madison/ready')); tries++) await sleep(50);
    process.kill(-child.pid, 'SIGINT');
    m.put('pressed', '');
    const [code] = await closed;
    assert.equal(code, 1, said);
    assert.match(said, words);
    assert.deepEqual(readFileSync(join(m.root, 'steps'), 'utf8').trim().split('\n'), steps);
  });

/** Puts a `git` before the real one, which does `more` in Madison's folder when its command starts with these words. */
function gitThat(m, words, more) {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(m.root, 'bin/git'), `#!/bin/sh\ncase "$*" in *"${words}"*) ${more} ;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
  return () => rmSync(join(m.root, 'bin/git'));
}

for (const on of [`v${OLD}`, 'main'])
  test(`what a person does during the download stays, and the text is true (${on})`, async (t) => {
    await t.test('a new file, and one in the place of a new one of Madison', (s) => {
      const m = madison(s, { on });
      m.put(`a-${NEW}`, 'of the person\n');
      gitThat(m, 'fetch', 'touch .DS_Store');
      const { status, said } = m.run();
      assert.equal(status, 1);
      assert.match(said, new RegExp(`did not get Madison ${NEW}\\. .* still those of Madison ${OLD}`));
      assert.doesNotMatch(said, /checkout -f/);
      assert.equal(readFileSync(join(m.root, `madison/a-${NEW}`), 'utf8'), 'of the person\n');
    });
    await t.test('a changed file of Madison', (s) => {
      const m = madison(s, { on });
      gitThat(m, 'fetch', 'echo "saved now" > README.md');
      const { status, said } = m.run();
      assert.equal(status, 1);
      assert.match(said, /files of Madison are changed here.*\nREADME\.md\n$/);
      assert.equal(m.files(), 'saved now');
    });
    await t.test('a new file, and the download fails', (s) => {
      const m = madison(s, { on });
      gitThat(m, 'fetch', 'touch .DS_Store; echo "no network" >&2; exit 128');
      const { status, said } = m.run();
      assert.equal(status, 1);
      assert.match(said, new RegExp(`no network\\nStopped: git did not get Madison ${NEW}\\. .* still those of Madison ${OLD}`));
      assert.doesNotMatch(said, /checkout -f/);
    });
  });

for (const [on, words] of [
  [`v${OLD}`, 'checkout --detach --no-overwrite-ignore'],
  ['main', 'merge --ff-only'],
])
  test(`git that stops after only new files says how to take them away (${on})`, (t) => {
    const m = madison(t, { on });
    const usual = gitThat(m, words, `echo 'of Madison' > a-${NEW}; exit 130`);
    const { status, said, steps } = m.run();
    usual();
    assert.equal(status, 1);
    assert.deepEqual(steps, ['backup']);
    const [paste] = /^cd .*\ngit checkout -f .*$/m.exec(said);
    execFileSync('bash', ['-c', paste], { cwd: '/', stdio: 'pipe' });
    assert.equal(m.git('status', '--porcelain'), '');
    assert.equal(m.files(), `Madison ${OLD}`);
  });

test('a hook of the person that fails after git has all files does not stop the update', (t) => {
  const m = madison(t);
  writeFileSync(join(m.root, 'madison/.git/hooks/post-checkout'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const { status, said, steps } = m.run();
  assert.equal(status, 0, said);
  assert.deepEqual(steps, ['backup', `setup ${NEW}`]);
});

test('an older tag that is another one here does not stop the update', (t) => {
  const m = madison(t);
  m.git('tag', 'v0.1.1', 'HEAD');
  execFileSync('git', ['-C', join(m.root, 'zernio-dev/madison.git'), 'tag', 'v0.1.1', `v${NEW}`], { stdio: 'pipe' });
  const { status, said } = m.run();
  assert.equal(status, 0, said);
});

test('the backup of the way back is the one of this run, also next to files of the person', (t) => {
  const m = madison(t, { setup: 1 });
  mkdirSync(join(m.root, 'madison/backups'));
  // The second one has a later time: the clock went back since.
  for (const name of ['madison-before summer.tar.gz', 'madison-2026-02-01-180000.tar.gz']) m.put(`backups/${name}`, 'older\n');
  const { said } = m.run();
  assert.match(said, new RegExp(`^  scripts/restore ${BACKUP} &&$`, 'm'));
  assert.doesNotMatch(said, /before summer|2026-02-01/);
});

/** The commands of the text, from the line that starts with `test -s`, one per line. */
const commands = (text) =>
  /^test -s [\s\S]*?^ *echo .*$/m
    .exec(text)[0]
    .split('\n')
    .map((line) => line.trim());

for (const on of [`v${OLD}`, 'main'])
  test(`a setup that fails leaves the new files, and the way back is that of the guide (${on})`, (t) => {
    const m = madison(t, { on, setup: 1 });
    const before = on === 'main' ? m.git('rev-parse', 'HEAD') : on;
    const { status, said, steps } = m.run();
    assert.equal(status, 1);
    assert.deepEqual(steps, ['backup', `setup ${NEW}`], 'it does not go back by itself');
    assert.equal(m.files(), `Madison ${NEW}`);
    assert.match(said, new RegExp(`Stopped: the files are those of Madison ${NEW}, and scripts/setup did not end well\\.`));
    const guide = readFileSync(join(REPO, 'docs/user/self-hosting.md'), 'utf8')
      .split('### Go back')[1]
      .replaceAll('"$backup"', BACKUP)
      .replaceAll('"$version"', before)
      .replaceAll('$version', before);
    assert.deepEqual(commands(said), commands(guide));

    // The first two lines, as a person pastes them: the folder of the test has a space.
    const [cd] = /^cd .*$/m.exec(said);
    const [first] = commands(said);
    execFileSync('bash', ['-c', `${cd}\n${first} true`], { cwd: '/', stdio: 'pipe' });
    assert.equal(m.files(), `Madison ${OLD}`);
  });

test('scripts/setup and scripts/update know the public repository in the same way', () => {
  const [one, other] = ['setup', 'update'].map(
    (name) => /^public_remote\(\) \{\n[\s\S]*?^\}$/m.exec(readFileSync(join(REPO, 'scripts', name), 'utf8'))[0],
  );
  assert.equal(one, other);
});
