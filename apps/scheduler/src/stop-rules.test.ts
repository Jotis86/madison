import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { CODES, countAnswer, inTime, pauseAnswer, stopRules } from './stop-rules';

const CAN = { readOnly: false };
const text = ({ lines }: { lines: string[] }) => lines.join('\n');

describe('what a person hears before Madison goes away', () => {
  it('asks nothing when no rule changes ads by itself, and says what stays on', () => {
    expect(countAnswer({ on: 0, automatic: 0, complete: true }, CAN)).toEqual({ code: CODES.ok, lines: [] });
    const others = countAnswer({ on: 7, automatic: 0, complete: true }, CAN);
    expect(others.code).toBe(CODES.ok);
    expect(text(others)).toMatch(/^7 rules stay on in Zernio .*https:\/\/zernio\.com\/dashboard\/automations$/);
  });

  it('gives the number and the two choices, and says that rules made in Zernio count too', () => {
    const answer = countAnswer({ on: 5, automatic: 3, complete: true }, CAN);
    expect(answer.code).toBe(CODES.choose);
    expect(text(answer)).toContain('3 rules change your ads without asking.');
    expect(text(answer)).toContain('rules that you made in Zernio itself');
    expect(text(answer)).toContain('2 more are on and stay on');
    expect(answer.lines.slice(-2)).toEqual(['  1. Pause them (default)', '  2. Keep them on']);
    expect(text(answer)).not.toContain('There can be more');
    expect(text(countAnswer({ on: 1, automatic: 1, complete: true }, CAN))).toContain('1 rule changes your ads without asking. It runs in');
  });

  it('says when it could not read all, also with rules that it did read', () => {
    expect(countAnswer({ on: 4, automatic: 0, complete: false }, CAN).code).toBe(CODES.unread);
    const some = countAnswer({ on: 1, automatic: 1, complete: false }, CAN);
    expect(some.code).toBe(CODES.choose);
    expect(text(some)).toContain('There can be more');
  });

  it('offers no pause with a key that can only read', () => {
    const answer = countAnswer({ on: 2, automatic: 2, complete: true }, { readOnly: true });
    expect(answer.code).toBe(CODES.unread);
    expect(text(answer)).toContain('can only read, so it cannot pause them');
    expect(answer.lines.slice(-2)).toEqual(['  1. Cancel (default)', '  2. Go on']);
  });

  it('names each rule that is off and each that is still on, with no sign that can steer the terminal', () => {
    const left = pauseAnswer({ stopped: ['Budget up'], failed: ['Night\u001b[2J stop'], unsure: null }, null);
    expect(left.code).toBe(CODES.left);
    expect(text(left)).toMatch(/Paused:\n {2}- Budget up\nStill on:\n {2}- Night \[2J stop\n/);
    const done = pauseAnswer({ stopped: ['Budget up'], failed: [], unsure: null }, { on: 1, automatic: 0, complete: true });
    expect(done.code).toBe(CODES.ok);
    expect(text(done)).toContain('1 rule stays on in Zernio');
    const unsure = pauseAnswer({ stopped: ['Budget up'], failed: [], unsure: 'Madison is not sure.' }, null);
    expect(unsure.code).toBe(CODES.unread);
    expect(text(unsure)).toContain('Paused:\n  - Budget up\nMadison is not sure.');
  });

  it('ends in time and after an error, and shows no text of the error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const late = await stopRules('count', () => new Promise(() => {}), 20);
    expect(late.code).toBe(CODES.unread);
    expect(text(late)).toContain('Madison could not read your rules in Zernio.');
    const failed = await stopRules('pause', () => Promise.reject(new Error('made-up words of Zernio for nobody@example.com')), 1_000);
    expect(failed.code).toBe(CODES.unread);
    expect(text(failed)).toContain('Madison could not pause your rules in Zernio.');
    expect(text(failed)).not.toContain('made-up');
    expect(log.mock.calls).toEqual([[expect.stringContaining('made-up words of Zernio for ***@')]]);
    expect(text(await stopRules('pause', () => new Promise(() => {}), 20))).toContain('does not know which rules are paused');
    log.mockRestore();
  });

  it('says nothing on the way of a stop when it cannot read the rules', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const silent = { code: CODES.ok, lines: [] };
    expect(await stopRules('brief', () => new Promise(() => {}), 20)).toEqual(silent);
    expect(await stopRules('brief', () => Promise.reject(new Error('made up')), 1_000)).toEqual(silent);
    // An install with ad accounts and no key.
    const noKey = { code: CODES.unread, lines: ['no key', '  1. Cancel (default)', '  2. Go on'] };
    expect(await stopRules('brief', async () => noKey, 1_000)).toEqual(silent);
    expect(await stopRules('count', async () => noKey, 1_000)).toEqual(noKey);
    log.mockRestore();
  });

  it('waits only a short time for the count after a pause', async () => {
    const after = { on: 1, automatic: 0, complete: true };
    expect(await inTime(Promise.resolve(after), 1_000)).toEqual(after);
    expect(await inTime(new Promise(() => {}), 20)).toBeNull();
    expect(await inTime(Promise.reject(new Error('made up')), 1_000)).toBeNull();
  });

  it('has the exit codes that scripts/stop-rules acts on', () => {
    const script = readFileSync(new URL('../../../scripts/stop-rules', import.meta.url), 'utf8');
    const { ok, choose, unread, left } = CODES;
    expect(script).toContain(`case "$code" in ${ok} | ${choose} | ${unread} | ${left})`);
    expect(script).toContain(`\n    ${ok}) exit 0 ;;\n    ${choose})\n      if [ "$rules" = keep ]`);
    expect(script).toContain(`\n    ${unread}) cancel_or_go_on ;;\n    ${left})\n`);
    expect(script).toContain(`"$code" != ${choose} ]`);
  });
});

it('starts as the container starts it', () => {
  const { status, stderr } = spawnSync(process.execPath, ['--import', 'tsx', 'src/stop-rules.ts', 'another-word'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    encoding: 'utf8',
  });
  expect(stderr).toContain('Use one of: count, pause, brief. Nothing was read or changed');
  expect(status).toBe(2);
}, 30_000);
