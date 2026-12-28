import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const WORKFLOWS = new URL('../workflows/', import.meta.url);

/** The jobs with `id-token: write`, as `file job`. A right above the jobs counts for every job: `file (all)`. */
function withIdToken(file, text) {
  const lines = text.replace(/^ *#.*\n/gm, '');
  const [head, jobs] = [lines.slice(0, lines.indexOf('\njobs:\n')), lines.slice(lines.indexOf('\njobs:\n') + 7)];
  const right = /\bid-token["']?: *["']?write|permissions: *["']?write-all/;
  return [
    ...(right.test(head) ? [`${file} (all)`] : []),
    ...jobs
      .split(/^ {2}(?=[\w-]+:\n)/m)
      .filter((job) => right.test(job))
      .map((job) => `${file} ${job.slice(0, job.indexOf(':'))}`),
  ];
}

test('only the job that publishes the npm package may ask for an id token', () => {
  const files = readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/.test(file));
  assert.deepEqual(
    files.flatMap((file) => withIdToken(file, readFileSync(new URL(file, WORKFLOWS), 'utf8'))),
    ['publish-cli.yml publish'],
  );
});

test('the right is found in a job, above the jobs, on one line and as write-all', () => {
  const text = readFileSync(new URL('publish-cli.yml', WORKFLOWS), 'utf8');
  const check = '  check:\n';
  assert.deepEqual(withIdToken('a', text.replace(check, `${check}    permissions: { contents: read, id-token: write }\n`)), [
    'a check',
    'a publish',
  ]);
  assert.deepEqual(withIdToken('a', text.replace('\njobs:\n', '\npermissions: write-all\n\njobs:\n')), ['a (all)', 'a publish']);
});

test('that job, and no other job of its workflow, has the environment npm', () => {
  const text = readFileSync(new URL('publish-cli.yml', WORKFLOWS), 'utf8');
  const publish = text.indexOf('\n  publish:\n');
  assert.equal(text.slice(0, publish).includes('\n    environment:'), false);
  assert.equal(
    text
      .slice(publish)
      .match(/^ {4}environment: .*$/gm)
      ?.join(),
    '    environment: npm',
  );
});

/** The steps of the job `publish`, as `{ name, text }`. */
const publishSteps = () => {
  const text = readFileSync(new URL('publish-cli.yml', WORKFLOWS), 'utf8');
  return text
    .slice(text.indexOf('\n  publish:\n'), text.indexOf('\n  newest:\n'))
    .split(/^ {6}- /m)
    .slice(1)
    .map((step) => ({ name: /^(?:name|uses): (.*)$/m.exec(step)?.[1], text: step }));
};

test('the job stops before npm when the steps on npmjs.com are not done for the version', () => {
  const steps = publishSteps();
  const at = steps.findIndex(({ name }) => name === 'The steps on npmjs.com are done for this version');
  const publish = steps.findIndex(({ text }) => /npm publish --access/.test(text));
  assert.ok(at >= 0 && at < publish);
  assert.equal(steps.filter(({ text }) => /npm publish --access/.test(text)).length, 1);
  assert.doesNotMatch(steps[at].text, /^ {8}(if|continue-on-error):/m);
  assert.match(steps[at].text, /READY_FOR: \$\{\{ vars\.MADISON_NPM_READY_FOR \}\}/);
  const script = steps[at].text.split('run: |\n')[1];
  const run = (READY_FOR, VERSION) =>
    spawnSync('bash', ['-eo', 'pipefail', '-c', script], { encoding: 'utf8', env: { READY_FOR, VERSION } });
  assert.equal(run('1.2.3', '1.2.3').status, 0);
  for (const [ready, version] of [
    ['', '1.2.3'],
    ['1.2.2', '1.2.3'],
    ['true', '1.2.3'],
    ['v1.2.3', '1.2.3'],
    ['', ''],
  ]) {
    const { status, stdout } = run(ready, version);
    assert.equal(status, 1, `${ready} for ${version}`);
    assert.match(stdout, /^::error::.*Nothing was published.*the npm guide/);
  }
});

test('only a publish that npm refused shows what to do, after it', () => {
  const steps = publishSteps();
  assert.match(steps.at(-1).text, /^ {8}if: failure\(\) && steps\.npm\.outcome == 'failure'$/m);
  assert.match(steps.at(-2).text, /^ {8}id: npm$/m);
  assert.match(steps.at(-1).text, /environment npm/);
});

/** Runs the steps of the job `newest` with a stand-in for npm and GitHub. `codes` are the answers of npm, one for each ask. */
const newest = (codes, latest, after = 'v1.2.3', slow = 1) => {
  const text = readFileSync(new URL('publish-cli.yml', WORKFLOWS), 'utf8');
  const steps = text
    .slice(text.indexOf('\n  newest:\n'))
    .split('run: |\n')
    .slice(1)
    .map((step) => step.split(/^ {6}- /m)[0]);
  assert.equal(steps.length, 2);
  const bin = mkdtempSync(join(tmpdir(), 'newest-'));
  const program = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  writeFileSync(join(bin, 'codes'), `${codes.join('\n')}\n`);
  program('curl', `echo "\${@: -1}" >> ${bin}/asked; head -n 1 ${bin}/codes; sed -i '1{$!d}' ${bin}/codes`);
  program('sleep', ':');
  program(
    'gh',
    `if [ "$1" = api ]; then if [ -f ${bin}/edits ]; then echo x >> ${bin}/looks; if [ $(wc -l < ${bin}/looks) -ge ${slow} ]; then echo ${after}; else echo ${latest}; fi; else echo ${latest}; fi; else echo "$*" >> ${bin}/edits; fi`,
  );
  const env = { PATH: `${bin}:${process.env.PATH}`, VERSION: '1.2.3', GH_REPO: 'zernio-dev/madison' };
  let status = 0;
  let stdout = '';
  for (const step of steps) {
    if (status) break;
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', step], { encoding: 'utf8', env });
    status = result.status;
    stdout += result.stdout;
  }
  const read = (name) => (existsSync(join(bin, name)) ? readFileSync(join(bin, name), 'utf8').trim().split('\n') : []);
  const [edits, asked] = [read('edits'), read('asked')];
  rmSync(bin, { recursive: true });
  return { status, stdout, edits, asked };
};

test('a release is made as a pre-release, and is the newest one only when npm gives out the file of the package', () => {
  const release = readFileSync(new URL('release.yml', WORKFLOWS), 'utf8');
  assert.deepEqual(
    release.match(/^ *gh release create .*$/gm)?.map((line) => line.includes(' --prerelease ')),
    [true],
  );
  const good = newest([404, '000', 404, 200], 'v1.2.2');
  assert.equal(good.status, 0, good.stdout);
  assert.deepEqual(good.asked, Array(4).fill('https://registry.npmjs.org/@zernio/madison/-/madison-1.2.3.tgz'));
  assert.deepEqual(good.edits, ['release edit v1.2.3 --prerelease=false --latest']);
  // npm never gives it out: nothing changes on GitHub.
  const never = newest([404], 'v1.2.2');
  assert.equal(never.status, 1);
  assert.match(never.stdout, /stays a pre-release/);
  assert.deepEqual(never.edits, []);
});

test('an older release never takes the place of a newer one, and a second run of the job is fine', () => {
  for (const latest of ['v1.2.4', 'v1.10.0', 'v2.0.0']) {
    const { status, edits } = newest([200], latest);
    assert.equal(status, 1, latest);
    assert.deepEqual(edits, [], latest);
  }
  for (const latest of ['v1.2.3', 'v1.1.9']) assert.equal(newest([200], latest).status, 0, latest);
  assert.match(newest([200], 'v1.2.2', 'v1.2.2').stdout, /The newest release is v1.2.2, not v1.2.3/);
  // GitHub names the version before for a moment.
  assert.equal(newest([200], 'v1.2.2', 'v1.2.3', 4).status, 0);
});

test('the job that names the newest release starts only after the publish, and may write only the release', () => {
  const text = readFileSync(new URL('publish-cli.yml', WORKFLOWS), 'utf8');
  const job = text.slice(text.indexOf('\n  newest:\n'));
  assert.match(job, /^ {4}needs: \[check, publish\]$/m);
  // The longest wait ends before the limit of the job, so its text of what to do is always there.
  const number = (pattern) => Number(pattern.exec(job)[1]);
  const wait = number(/seq 1 (\d+)/) * (number(/--max-time (\d+)/) + number(/^ +sleep (\d+)$/m));
  assert.ok(wait < (number(/timeout-minutes: (\d+)/) - 5) * 60, `${wait} seconds`);
  assert.doesNotMatch(job, /^ {4}if:|continue-on-error|always\(\)|id-token|secrets\.|uses:/m);
  assert.match(job, /^ {4}permissions:\n {6}contents: write\n {4}\S/m);
});
