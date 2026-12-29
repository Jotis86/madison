/**
 * What the person hears of their rules in Zernio before Madison goes away from this computer. Zernio runs the rules, so they go on without
 * Madison, also the ones that change ads without asking. scripts/stop-rules and the launcher (apps/cli) run it in the scheduler's
 * container, which has the Zernio key:
 *
 *   node --import tsx src/stop-rules.ts count    # says what is on, with the choices of the question
 *   node --import tsx src/stop-rules.ts pause    # pauses every rule that changes ads without asking, and names each one
 *   node --import tsx src/stop-rules.ts brief    # one line when such a rule is on, and nothing else
 *
 * The exit code says what to ask (`CODES`). It prints numbers, the names of rules and Madison's own words: never a key or a text of Zernio.
 */
import { getDb } from '@madison/core/db/client';
import { activeWorkspaceId } from '@madison/core/madison/active-workspace';
import { cloudMode } from '@madison/core/madison/install-mode';
import { loadZernioKey } from '@madison/core/madison/secrets/zernio-key';
import { ruleListUrl } from '@madison/core/madison/user-rules/automation-body';
import type { RulesOn, StoppedRules } from '@madison/core/madison/user-rules/contract';
import { countRulesOn, stopAutomaticRules } from '@madison/core/madison/user-rules/manage-rules';
import { readRulesBeforeDelete } from '@madison/core/madison/user-rules/rules-before-delete';
import { errorForLog } from '@madison/errors';

/** `ok`: nothing to ask. `choose`: pause or keep. `unread`: cancel or go on. `left`: try again, go on or cancel. scripts/stop-rules has the same numbers. */
export const CODES = { ok: 0, choose: 10, unread: 11, left: 12 } as const;
export type Answer = { code: (typeof CODES)[keyof typeof CODES]; lines: string[] };

const ACTIONS = ['count', 'pause', 'brief'] as const;
type Action = (typeof ACTIONS)[number];
/** The most time of each. `stopAutomaticRules` starts no pause after 100 seconds, and can need some more for what it says at its end. */
const LIMIT_MS: Record<Action, number> = { count: 20_000, pause: 150_000, brief: 8_000 };

const LAST_COUNT_MS = 10_000;

const PAUSE_OR_KEEP = ['  1. Pause them (default)', '  2. Keep them on'];
const CANCEL_OR_GO_ON = ['  1. Cancel (default)', '  2. Go on'];
const TRY_AGAIN = ['  1. Try again (default)', '  2. Go on', '  3. Cancel'];

const rules = (count: number) => (count === 1 ? '1 rule' : `${count} rules`);
/** A person wrote the name in Zernio: no sign of it may steer the terminal. */
const listed = (names: readonly string[]) => names.map((name) => `  - ${name.replace(/\p{C}/gu, ' ').trim()}`);

const notRead = (why: string): Answer => ({
  code: CODES.unread,
  lines: [why, `Rules that are on go on in Zernio. Turn them off there: ${ruleListUrl()}`, ...CANCEL_OR_GO_ON],
});
const NOT_READ = 'Madison could not read your rules in Zernio.';
const NO_KEY = 'Madison has no key or login that works for Zernio, so it cannot read your rules there.';

const staysOn = (count: number): string[] =>
  count === 0
    ? []
    : [
        `${rules(count)} ${count === 1 ? 'stays' : 'stay'} on in Zernio (alerts, and rules that ask first). Turn them off there: ${ruleListUrl()}`,
      ];

/** What `count` says. `readOnly`: the key may not pause a rule. */
export function countAnswer({ on, automatic, complete }: RulesOn, { readOnly }: { readOnly: boolean }): Answer {
  if (automatic === 0)
    return complete ? { code: CODES.ok, lines: staysOn(on) } : notRead('Madison could not read all your rules in Zernio.');
  const others = on - automatic;
  const lines = [
    `${rules(automatic)} ${automatic === 1 ? 'changes' : 'change'} your ads without asking. ${automatic === 1 ? 'It runs' : 'They run'} in Zernio, also when Madison is gone. This includes rules that you made in Zernio itself.`,
    ...(others > 0
      ? [`${others} more ${others === 1 ? 'is' : 'are'} on and ${others === 1 ? 'stays' : 'stay'} on (alerts, and rules that ask first).`]
      : []),
    ...(complete ? [] : ['There can be more: Madison could not read all your rules.']),
  ];
  if (readOnly)
    return {
      code: CODES.unread,
      lines: [
        ...lines,
        `Madison’s key can only read, so it cannot pause them. Turn them off in Zernio: ${ruleListUrl()}`,
        ...CANCEL_OR_GO_ON,
      ],
    };
  return { code: CODES.choose, lines: [...lines, `You can also turn them off in Zernio: ${ruleListUrl()}`, ...PAUSE_OR_KEEP] };
}

/** What `pause` says: each rule by name, the ones that are off and the ones that can still be on. `after`: the rules that are on now. */
export function pauseAnswer({ stopped, failed, unsure }: StoppedRules, after: RulesOn | null): Answer {
  const lines = [
    ...(stopped.length > 0 ? ['Paused:', ...listed(stopped)] : []),
    ...(failed.length > 0 ? ['Still on:', ...listed(failed)] : []),
    ...(unsure ? [unsure] : []),
  ];
  if (failed.length > 0) return { code: CODES.left, lines: [...lines, `Turn them off in Zernio: ${ruleListUrl()}`, ...TRY_AGAIN] };
  if (unsure) return { code: CODES.unread, lines: [...lines, `Look there: ${ruleListUrl()}`, ...CANCEL_OR_GO_ON] };
  return { code: CODES.ok, lines: [...lines, ...(after ? staysOn(after.on) : [])] };
}

const brief = ({ automatic }: RulesOn): Answer => ({
  code: CODES.ok,
  lines:
    automatic === 0
      ? []
      : [
          `${rules(automatic)} ${automatic === 1 ? 'changes' : 'change'} your ads without asking, and ${automatic === 1 ? 'goes' : 'go'} on in Zernio: ${ruleListUrl()}`,
        ],
});

/** The count after a pause; null when it fails or takes too long. */
export function inTime(count: Promise<RulesOn>, limitMs = LAST_COUNT_MS): Promise<RulesOn | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), limitMs)));
  return Promise.race([late, count.catch(() => null)]).finally(() => clearTimeout(timer));
}

async function answerOf(action: Action): Promise<Answer> {
  if (cloudMode(process.env)) throw new Error('Only for a Madison on your own computer');
  const workspaceId = activeWorkspaceId();
  if (action === 'pause') {
    await loadZernioKey(getDb);
    const done = await stopAutomaticRules({ caller: { workspaceId, email: 'the command of this computer', userId: null } });
    const isOff = done.failed.length === 0 && !done.unsure;
    // The rules are paused already: a count that fails or is slow takes nothing away from that.
    return pauseAnswer(done, isOff ? await inTime(countRulesOn({ workspaceId })) : null);
  }
  const found = await readRulesBeforeDelete(getDb);
  if (found.state === 'never-connected') return { code: CODES.ok, lines: [] };
  if (found.state === 'no-key') return notRead(NO_KEY);
  return action === 'brief' ? brief(found) : countAnswer(found, found);
}

/** The answer in time, whatever Zernio or the database does. */
export async function stopRules(
  action: Action,
  work: (action: Action) => Promise<Answer> = answerOf,
  limitMs = LIMIT_MS[action],
): Promise<Answer> {
  const late = action === 'pause' ? 'Zernio did not answer in time. Madison does not know which rules are paused.' : NOT_READ;
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise<Answer>((resolve) => (timer = setTimeout(() => resolve(notRead(late)), limitMs)));
  const answer = await Promise.race([
    tooLate,
    work(action).catch((error: unknown) => {
      console.error(errorForLog(error));
      return notRead(action === 'pause' ? 'Madison could not pause your rules in Zernio.' : NOT_READ);
    }),
  ]);
  clearTimeout(timer);
  // It is one line on the way of a stop, which asks nothing and does not wait.
  return action === 'brief' && answer.code !== CODES.ok ? { code: CODES.ok, lines: [] } : answer;
}

// In a function: tsx makes CommonJS of this file, which has no `await` at its top.
async function main() {
  const action = ACTIONS.find((one) => one === process.argv[2]);
  if (!action || process.argv.length !== 3) {
    console.error(`Use one of: ${ACTIONS.join(', ')}. Nothing was read or changed`);
    process.exit(2);
  }
  // The output is for the person: the lines of the log go to the other one.
  console.log = console.error;
  const { code, lines } = await stopRules(action);
  // A read that still waits does not hold the end.
  process.stdout.write(lines.map((line) => `${line}\n`).join(''), () => process.exit(code));
}

if (process.argv[1]?.endsWith('stop-rules.ts')) void main();
