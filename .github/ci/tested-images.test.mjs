import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { runInNewContext } from 'node:vm';

// The run of a tag publishes the images that a run on main tested on the same commit (the job `tested` of release.yml). Here its steps run
// on this computer, with a made-up GitHub and small images.
const TEXT = readFileSync(new URL('../workflows/release.yml', import.meta.url), 'utf8');
const REPO = 'zernio-dev/madison';
const SHA = 'a'.repeat(40);
const RUN = 77;

/** The text of a job, and of the step with this name in it. */
const job = (name) => {
  const start = TEXT.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, name);
  const next = /\n {2}[\w-]+:\n/g;
  next.lastIndex = start + name.length + 4;
  return TEXT.slice(start, next.exec(TEXT)?.index);
};
const script = (of, name) => {
  const step = job(of)
    .split(/^ {6}- /m)
    .find((one) => one.startsWith(`name: ${name}\n`));
  assert.ok(step, name);
  return step
    .split('run: |\n')[1]
    .split(/^ {0,8}\S/m)[0]
    .replace(/^ {10}/gm, '');
};

let root;
let answers;
/** Runs a step in the folder of the job. Gives what it says and its outputs. */
const step = (name, more = {}) => {
  writeFileSync(join(root, 'answers.json'), JSON.stringify(answers));
  writeFileSync(join(root, 'output'), '');
  const { status, stdout, stderr } = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script('tested', name)], {
    cwd: join(root, 'job'),
    encoding: 'utf8',
    env: {
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      FAKE: root,
      GH_TOKEN: 'fake-token',
      GITHUB_API_URL: 'https://api.example.test',
      GITHUB_REPOSITORY: REPO,
      GITHUB_SHA: SHA,
      GITHUB_RUN_ID: '99',
      GITHUB_OUTPUT: join(root, 'output'),
      ...more,
    },
  });
  return { status, says: stdout + stderr, output: readFileSync(join(root, 'output'), 'utf8') };
};
const look = () => {
  rmSync(join(root, 'job/digests.txt'), { force: true });
  return step('Look for the run that tested this commit');
};
const check = (more) => step('The files are the images that were tested', { FILES: 'success', RUN: String(RUN), ...more });

const digestOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
const folderOf = (arch, name) => join(root, 'job/images', `images-${arch}`, name);
/** An image as a folder of files, as buildx writes it. Gives its digest. */
const image = (arch, name) => {
  const blobs = join(folderOf(arch, name), 'blobs/sha256');
  mkdirSync(blobs, { recursive: true });
  const put = (text) => {
    writeFileSync(join(blobs, digestOf(text)), text);
    return `sha256:${digestOf(text)}`;
  };
  const manifest = JSON.stringify({
    config: { digest: put(`config ${arch} ${name}`) },
    layers: [{ digest: put(`layer ${arch} ${name}`) }],
  });
  const digest = put(manifest);
  writeFileSync(join(folderOf(arch, name), 'index.json'), JSON.stringify({ manifests: [{ digest }] }));
  return digest;
};

const ARCHS = ['amd64', 'arm64'];
const runsPath = `workflows/release.yml/runs?branch=main&head_sha=${SHA}&per_page=100`;
const jobsPath = `runs/${RUN}/jobs?per_page=100`;
const good = (more = {}) => ({
  id: RUN,
  run_number: 5,
  path: '.github/workflows/release.yml',
  repository: { full_name: REPO },
  head_repository: { full_name: REPO },
  event: 'workflow_dispatch',
  head_branch: 'main',
  head_sha: SHA,
  status: 'completed',
  conclusion: 'success',
  ...more,
});
const runs = (...list) => {
  answers[runsPath] = JSON.stringify({ workflow_runs: list });
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tested-images-'));
  for (const folder of ['bin', 'job']) mkdirSync(join(root, folder));
  // The answers of GitHub by the end of their address. One that is not there is an error, as with curl --fail.
  writeFileSync(
    join(root, 'bin/curl'),
    `#!/bin/bash
url="\${@: -1}"
jq -er --arg path "\${url#https://api.example.test/repos/${REPO}/actions/}" '.[$path]' "$FAKE/answers.json"
`,
  );
  chmodSync(join(root, 'bin/curl'), 0o755);
  answers = {};
  runs(good());
  const jobs = ARCHS.map((arch, at) => ({ id: at + 1, name: `images (${arch}, ubuntu-24.04)`, conclusion: 'success' }));
  answers[jobsPath] = JSON.stringify({ jobs: [{ id: 9, name: 'version', conclusion: 'success' }, ...jobs] });
  ARCHS.forEach((arch, at) => {
    answers[`jobs/${at + 1}/logs`] = ['web', 'agent']
      .map((name) => `2026-12-22T10:00:00.1Z tested madison-${name} ${arch} ${image(arch, name)}\r`)
      .concat('2026-12-22T10:00:00.2Z echo "tested madison-$name amd64 $digest"')
      .join('\n');
  });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('the run on main that tested this commit is found, and its files are the images', () => {
  const found = look();
  assert.equal(found.status, 0, found.says);
  assert.equal(found.output, `run=${RUN}\n`, found.says);
  assert.equal(readFileSync(join(root, 'job/digests.txt'), 'utf8').trim().split('\n').length, 4);
  const same = check();
  assert.equal(same.status, 0, same.says);
  assert.equal(same.output, 'same=true\n', same.says);
  assert.doesNotMatch(found.says + same.says, /fake-token/);
});

test('a run that differs in one point is not taken: then the images are built and tested again', () => {
  for (const wrong of [
    { path: '.github/workflows/images.yml' },
    { repository: { full_name: 'zernio-dev/private' } },
    { head_repository: { full_name: 'someone/madison' } },
    { event: 'pull_request' },
    { event: 'pull_request_target' },
    { event: 'schedule' },
    { head_branch: 'v0.1.0' },
    { head_branch: 'other' },
    { head_sha: 'b'.repeat(40) },
    { status: 'in_progress', conclusion: null },
    { conclusion: 'failure' },
    { conclusion: 'cancelled' },
    { conclusion: 'skipped' },
    { id: 99 },
  ]) {
    runs(good(wrong));
    const { status, says, output } = look();
    assert.deepEqual([status, output], [0, ''], JSON.stringify(wrong));
    assert.match(says, /^::warning::No green run on main tested this commit\. The images are built and tested again\./m);
  }
  // Beside a good one it changes nothing, and of two good ones the newest counts.
  runs(good({ id: 80, run_number: 9, event: 'pull_request' }), good(), good({ id: 70, run_number: 4 }));
  assert.equal(look().output, `run=${RUN}\n`);
  runs(good({ event: 'push' }));
  assert.equal(look().output, `run=${RUN}\n`);
});

test('no clear answer of GitHub never gives a run', () => {
  for (const path of [runsPath, jobsPath, 'jobs/1/logs', 'jobs/2/logs'])
    for (const answer of [undefined, 'not JSON', '{}']) {
      const was = answers[path];
      if (answer === undefined) delete answers[path];
      else answers[path] = answer;
      const { status, says, output } = look();
      assert.deepEqual([status, output], [0, ''], `${path}: ${answer} ${says}`);
      assert.match(says, /built and tested again/);
      answers[path] = was;
    }
});

test('each processor has one green job, and its log says each digest once', () => {
  const was = answers[jobsPath];
  const { jobs } = JSON.parse(was);
  for (const list of [
    jobs.filter(({ id }) => id !== 2),
    [...jobs, { ...jobs[1], id: 3 }],
    jobs.map((one) => (one.id === 2 ? { ...one, conclusion: 'failure' } : one)),
  ]) {
    answers[jobsPath] = JSON.stringify({ jobs: list });
    assert.equal(look().output, '');
  }
  answers[jobsPath] = was;
  const log = answers['jobs/1/logs'];
  const [first] = log.split('\n');
  for (const text of [
    log.replace(first, ''),
    `${log}\n${first}`,
    log.replace(/web amd64 sha256:[0-9a-f]{64}/, 'web amd64 sha256:short'),
    log.replaceAll('amd64', 'arm64'),
    log.replace(' tested madison-web', ' they said: tested madison-web'),
  ]) {
    assert.notEqual(text, log);
    answers['jobs/1/logs'] = text;
    assert.equal(look().output, '', text);
  }
});

test('files that are gone, or are not the tested images to the last byte, are not taken', () => {
  look();
  const blobs = join(folderOf('arm64', 'agent'), 'blobs/sha256');
  const index = join(folderOf('arm64', 'agent'), 'index.json');
  const { digest } = JSON.parse(readFileSync(index, 'utf8')).manifests[0];
  const manifest = join(blobs, digest.slice(7));
  const layer = join(blobs, digestOf('layer arm64 agent'));
  const refused = (what, more) => {
    const { status, says, output } = check(more);
    assert.deepEqual([status, output], [0, ''], `${what} ${says}`);
    assert.match(says, /::warning::.*built and tested again/, what);
  };
  refused('no files', { FILES: 'failure' });
  const changed = (what, file, change) => {
    const was = readFileSync(file);
    change();
    refused(what);
    writeFileSync(file, was);
  };
  changed('a changed layer', layer, () => appendFileSync(layer, 'x'));
  changed('a changed manifest', manifest, () => appendFileSync(manifest, ' '));
  changed('no manifest', manifest, () => rmSync(manifest));
  changed('no index', index, () => rmSync(index));
  changed('two images', index, () => writeFileSync(index, JSON.stringify({ manifests: [{ digest }, { digest }] })));
  changed('another image', index, () => {
    writeFileSync(join(blobs, digestOf('another')), 'another');
    writeFileSync(index, JSON.stringify({ manifests: [{ digest: `sha256:${digestOf('another')}` }] }));
  });
  rmSync(join(blobs, digestOf('another')));
  renameSync(folderOf('arm64', 'agent'), join(root, 'away'));
  refused('one image is missing');
  renameSync(join(root, 'away'), folderOf('arm64', 'agent'));
  // All is as before: so each refusal above came from its own change.
  assert.equal(check().output, 'same=true\n');
  writeFileSync(join(root, 'job/digests.txt'), '');
  refused('no digests');
});

test('the job may only read runs: no checkout, no secret, no other right, and no code of the repository', () => {
  const tested = job('tested').replace(/^ *#.*\n/gm, '');
  assert.match(tested, /^ {4}permissions:\n {6}actions: read\n {4}\S/m);
  assert.equal(tested.match(/permissions:/g).length, 1);
  assert.doesNotMatch(tested, /actions\/checkout|secrets\.|: write|node |scripts\/|uses: \.\//);
  assert.deepEqual(
    [...tested.matchAll(/uses: ([^@\s]+)@[0-9a-f]{40} /g)].map((match) => match[1]),
    ['actions/download-artifact', 'actions/upload-artifact', 'actions/upload-artifact'],
  );
  // Every right in the workflow. Only `publish` may write, and only `tested` reads runs.
  assert.match(TEXT, /^permissions: \{\}$/m);
  const of = {};
  let name;
  for (const [, start, right] of TEXT.slice(TEXT.indexOf('\njobs:\n')).matchAll(/^ {2}([\w-]+):\n|^ {6}([a-z-]+: (?:read|write))$/gm)) {
    if (start) name = start;
    else (of[name] ??= []).push(right);
  }
  const read = ['contents: read'];
  assert.deepEqual(of, {
    version: read,
    assets: read,
    tested: ['actions: read'],
    images: read,
    'known-vulnerabilities': read,
    rehearsal: read,
    publish: ['contents: write', 'packages: write'],
  });
});

test('the build says the digest of the image that was started, after the chat, and stops when the kept files are another one', () => {
  const at = (name) => {
    const found = job('images').indexOf(`- name: ${name}\n`);
    assert.notEqual(found, -1, name);
    return found;
  };
  assert.ok(at('Start all of Madison with these images and have a chat') < at('Which images were tested'));
  assert.ok(at('Which images were tested') < at('Keep the tested images for the next jobs'));
  const layouts = join(root, 'job/images/images-amd64');
  const text = script('images', 'Which images were tested').replaceAll('${{ matrix.arch }}', 'amd64');
  const digest = (name) => JSON.parse(readFileSync(join(layouts, name, 'index.json'), 'utf8')).manifests[0].digest;
  const says = (agent) =>
    spawnSync('bash', ['-eo', 'pipefail', '-c', text], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        LAYOUTS: layouts,
        WEB_IMAGE: `localhost:5000/madison-web@${digest('web')}`,
        AGENT_IMAGE: `localhost:5000/madison-agent@${agent}`,
      },
    });
  const { status, stdout } = says(digest('agent'));
  assert.equal(status, 0);
  assert.equal(stdout, `tested madison-web amd64 ${digest('web')}\ntested madison-agent amd64 ${digest('agent')}\n`);
  // The same lines are what the run of the tag looks for.
  answers['jobs/1/logs'] = stdout.replace(/^(?=.)/gm, '2026-12-22T10:00:00.1Z ');
  assert.equal(look().output, `run=${RUN}\n`);
  assert.equal(says(digest('web')).status, 1);
});

/** Whether a job of release.yml runs. `needs` are the ends of the jobs before it. */
const runsJob = (name, { github, vars = {}, needs, cancelled = false }) => {
  const condition = /^ {4}if: (?:>-\n((?: {6}.*\n)+)|(.*)\n)/m.exec(job(name));
  const text = (condition[1] ?? condition[2])
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\$\{\{|\}\}$/g, '');
  // As on GitHub: what is not there is equal to an empty text.
  const context = (value) => {
    if (value === undefined) return '';
    return typeof value === 'object' ? new Proxy(value, { get: (all, key) => context(all[key]) }) : value;
  };
  return Boolean(
    runInNewContext(text, { github: context(github), vars: context(vars), needs: context(needs), cancelled: () => cancelled }),
  );
};
const TAG = { repository: REPO, event_name: 'push', ref_type: 'tag' };
const ON = { MADISON_PUBLISH_IMAGES: 'true' };
const done = (result, outputs = {}) => ({ result, outputs });
const base = { version: done('success', { publish: 'true' }), assets: done('success') };
const taken = { ...base, tested: done('success', { run: '77' }), images: done('skipped'), rehearsal: done('skipped') };
const built = { ...base, tested: done('success'), images: done('success'), rehearsal: done('success') };

test('only a tag of the public repository takes over images, and else they are built here', () => {
  assert.equal(runsJob('tested', { github: TAG, needs: base }), true);
  for (const github of [
    { ...TAG, repository: 'zernio-dev/private' },
    { ...TAG, repository: 'someone/madison' },
    { ...TAG, event_name: 'workflow_dispatch', ref_type: 'branch' },
    { ...TAG, event_name: 'workflow_dispatch' },
    { ...TAG, ref_type: 'branch' },
  ])
    assert.equal(runsJob('tested', { github, needs: base }), false, JSON.stringify(github));
  for (const [tested, builds] of [
    [done('success', { run: '77' }), false],
    [done('success'), true],
    [done('failure'), true],
    [done('skipped'), true],
  ])
    assert.equal(runsJob('images', { github: TAG, needs: { ...base, tested } }), builds, JSON.stringify(tested));
  assert.equal(runsJob('images', { github: TAG, needs: { ...base, version: done('failure'), tested: done('skipped') } }), false);
  assert.equal(runsJob('images', { github: TAG, needs: { ...base, tested: done('success') }, cancelled: true }), false);
  // The jobs behind the build run only after it.
  for (const name of ['rehearsal', 'known-vulnerabilities'])
    for (const [result, yes] of Object.entries({ success: true, skipped: false, failure: false, cancelled: false }))
      assert.equal(runsJob(name, { github: TAG, needs: { ...base, images: done(result) } }), yes, `${name} ${result}`);
});

test('publish runs only for a tag with the switch on, with the images of one of the two ways, all of it green', () => {
  const publishes = (needs, more = {}) => runsJob('publish', { github: TAG, vars: ON, needs, ...more });
  assert.equal(publishes(taken), true);
  assert.equal(publishes(built), true);
  assert.equal(publishes({ ...built, tested: done('failure') }), true);
  for (const needs of [taken, built]) {
    // By hand on a branch, as the full set on the private branch with the public tree, and by hand on a tag.
    for (const repository of [REPO, 'zernio-dev/private']) {
      assert.equal(publishes(needs, { github: { repository, event_name: 'workflow_dispatch', ref_type: 'branch' } }), false);
      assert.equal(publishes(needs, { github: { repository, event_name: 'workflow_dispatch', ref_type: 'tag' } }), false);
      assert.equal(publishes(needs, { github: { repository, event_name: 'push', ref_type: 'branch' } }), false);
    }
    for (const vars of [{}, { MADISON_PUBLISH_IMAGES: 'false' }]) assert.equal(publishes(needs, { vars }), false);
    assert.equal(publishes({ ...needs, version: done('success', { publish: 'false' }) }), false);
    assert.equal(publishes(needs, { cancelled: true }), false);
    for (const name of ['version', 'assets'])
      for (const result of ['failure', 'cancelled', 'skipped'])
        assert.equal(publishes({ ...needs, [name]: { ...needs[name], result } }), false, `${name} ${result}`);
  }
  for (const result of ['failure', 'cancelled', 'skipped']) {
    assert.equal(publishes({ ...built, images: done(result) }), false, result);
    assert.equal(publishes({ ...built, rehearsal: done(result) }), false, result);
    assert.equal(publishes({ ...taken, tested: done(result, { run: '77' }) }), false, result);
  }
  // Images of both ways at once cannot be: then nothing is published.
  assert.equal(publishes({ ...taken, images: done('success'), rehearsal: done('success') }), false);
  // It takes the files of its own run only.
  assert.doesNotMatch(job('publish'), /run-id|actions: read/);
  assert.ok(existsSync(new URL('../../scripts/release/publish-images', import.meta.url)));
});
