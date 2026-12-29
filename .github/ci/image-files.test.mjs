import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** What the Dockerfile copies from the checkout into an image. A file from another build stage (`--from=`) is not from there. */
const copied = read('Dockerfile')
  .replace(/\\\n/g, ' ')
  .split('\n')
  .filter((line) => /^(COPY|ADD) /.test(line) && !line.includes('--from='))
  .flatMap((line) =>
    line
      .split(/\s+/)
      .slice(1, -1)
      .filter((word) => !word.startsWith('--')),
  );

/** The files that start a workflow on a push to main. */
const paths = (workflow) => {
  const text = read(`.github/workflows/${workflow}.yml`);
  return [...text.slice(text.indexOf('\non:'), text.indexOf('\npermissions:')).matchAll(/^ {6}- "([^"]+)"$/gm)].map((match) => match[1]);
};
const starts = (list, file) => list.some((path) => (path.endsWith('/**') ? `${file}/`.startsWith(path.slice(0, -2)) : path === file));

// compose, e2e and backup have no such list: they run each night, and before each release.
test('a change of a file that is in an image starts the run that tests the images', () => {
  assert.ok(copied.includes('defaults') && copied.includes('.claude/settings.json') && copied.includes('apps/web'), copied.join(' '));
  assert.deepEqual(
    copied.filter((file) => !starts(paths('images'), file)),
    [],
  );
});
