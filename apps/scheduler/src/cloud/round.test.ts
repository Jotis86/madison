import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// One hour of a hosted Madison with 500 ad accounts, in the time of the test: the real cron and the real consumer, with a queue that
// gives its messages to three consumers. The sweeps themselves are made up: they take their time, as the measured ones do.

const h = vi.hoisted(() => ({ sweep: vi.fn(), ended: vi.fn() }));
vi.mock('../run-scheduled', () => ({ sweep: h.sweep }));
vi.mock('@madison/core/madison/setup/setup-rules', () => ({ retryMissingRules: async () => {} }));
vi.mock('@madison/core/madison/setup/left-out-rules', () => ({ addLeftOutRules: async () => {} }));
vi.mock('@madison/core/madison/setup/follow-spend', () => ({ followSpend: async () => ({ again: false }) }));
vi.mock('@madison/core/madison/repositories/ended-sweeps', () => ({ countEndedSweeps: h.ended, nextSweepPlace: async () => null }));
vi.mock('@madison/core/madison/repositories/sweep-orders', () => ({ dropSweepOrders: async () => {} }));

import { consumeSweeps } from './consume';
import { type CloudWorkspace, dispatchSweeps } from './dispatch';
import type { SweepMessage } from './queue';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** As in wrangler.jsonc. */
const CONSUMERS = 3;
const START = Date.parse('2026-12-21T10:00:02Z');
const CHECK_MS = 18 * SECOND;
const DAILY_CHECK_MS = 60 * SECOND;

interface Run {
  account: string;
  kind: string;
  messageId: string;
  start: number;
  end: number;
  status: 'ok' | 'failed' | 'skipped';
}
const world = {
  runs: [] as Run[],
  open: new Map<string, Run>(),
  waiting: [] as Array<{ id: string; body: SweepMessage; sentAt: number; from: number; attempts: number; order: number }>,
  acked: [] as string[],
  sent: 0,
  busy: 0,
  mostAtOnce: 0,
  mostOfOne: new Map<string, number>(),
  /** How long the check of an ad account takes; the others take `CHECK_MS`, some seconds more or less. */
  takes: {} as Record<string, number>,
  fails: new Set<string>(),
  /** A time for each kind, in place of the ones above. */
  timeOf: null as ((kind: string, customerId: string) => number) | null,
  /** What the end of a good first hourly check puts on the queue. */
  afterFirst: null as ((account: { workspaceId: string; customerId: string; now: Date }) => SweepMessage | null) | null,
};
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const send = (body: SweepMessage, delaySeconds = 0) => {
  const order = world.sent++;
  world.waiting.push({ id: `m${order}`, body, sentAt: Date.now(), from: Date.now() + delaySeconds * SECOND, attempts: 0, order });
};
const deps = {
  runtime: {
    env: {},
    withDb: () => Promise.reject(new Error('use workspaceDb')),
    createLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, flush: async () => undefined }),
    waitUntil: () => {},
  },
  workspaceDb: () => (query: (db: never) => Promise<unknown>) => query({} as never),
  resolve: async ({ workspaceId, customerId }: { workspaceId: string; customerId: string }) => ({
    config: { workspaceId, customerId, enabled: true, platform: 'google' },
    client: {},
  }),
  limiter: { check: vi.fn(), startSweep: async () => ({ allowed: true as const }) },
  startFirstDaily: async (_db: unknown, account: { workspaceId: string; customerId: string; now: Date }) => {
    const message = world.afterFirst?.(account);
    if (message) send(message);
    return Boolean(message);
  },
} as unknown as Parameters<typeof consumeSweeps>[1];

/** One consumer of the queue: it takes the message that waits longest, runs it, and takes the next one. */
async function consumer(until: number): Promise<void> {
  while (Date.now() < until) {
    const now = Date.now();
    const next = world.waiting.filter(({ from }) => from <= now).sort((a, b) => a.from - b.from || a.order - b.order)[0];
    if (!next) {
      await wait(SECOND);
      continue;
    }
    world.waiting.splice(world.waiting.indexOf(next), 1);
    next.attempts += 1;
    await consumeSweeps(
      [
        {
          id: next.id,
          body: next.body,
          attempts: next.attempts,
          timestamp: new Date(next.sentAt),
          ack: () => void world.acked.push(next.id),
          retry: ({ delaySeconds = 0 } = {}) => void world.waiting.push({ ...next, from: Date.now() + delaySeconds * SECOND }),
        },
      ],
      deps,
    );
  }
}

const account = (index: number) => `a${String(index).padStart(3, '0')}`;
/** 490 workspaces with one ad account, and one with ten. `lastOf`: the start of the last check. */
const workspaces = (lastOf: (customerId: string) => Date | null = () => new Date(START - HOUR)): CloudWorkspace[] => {
  const of = (id: string, accounts: number[]): CloudWorkspace => ({
    id,
    schedules: { timeZone: 'UTC', hourly: '7 * * * *', daily: null, weekly: null },
    accounts: accounts.map(account).map((customerId) => ({ customerId, enabled: true, timeZone: 'UTC', lastCheckAt: lastOf(customerId) })),
  });
  return [
    ...Array.from({ length: 490 }, (_, index) => of(`w${index}`, [index])),
    of(
      'big',
      Array.from({ length: 10 }, (_, index) => 490 + index),
    ),
  ];
};
const cron = (all: CloudWorkspace[]) =>
  dispatchSweeps({
    listIds: async () => all.map(({ id }) => id),
    readPage: async (ids) => all.filter(({ id }) => ids.includes(id)),
    queue: { sendBatch: async (messages) => messages.forEach(({ message, delaySeconds }) => send(message, delaySeconds)) },
    now: new Date(),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });
const order = (customerId: string): SweepMessage => ({
  v: 1,
  workspaceId: 'new',
  customerId,
  hour: '2026-12-21T10:00:00.000Z',
  kinds: ['hourly'],
});
const consumers = (until: number) => Promise.all(Array.from({ length: CONSUMERS }, () => consumer(until)));
const startsOf = (customerId: string) => world.runs.filter((run) => run.account === customerId && run.status !== 'skipped');

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  Object.assign(world, {
    runs: [],
    open: new Map(),
    waiting: [],
    acked: [],
    sent: 0,
    busy: 0,
    mostAtOnce: 0,
    mostOfOne: new Map(),
    takes: {},
    timeOf: null,
    afterFirst: null,
  });
  world.fails = new Set();
  h.ended.mockImplementation(
    async (_db: unknown, { customerId, kind, since }: { customerId: string; kind: string; since: Date }) =>
      world.runs.filter(
        (run) => run.account === customerId && run.kind === kind && run.start >= since.getTime() && run.end > 0 && run.status !== 'skipped',
      ).length,
  );
  h.sweep.mockImplementation(
    async ({
      kind,
      accounts,
      turn,
    }: {
      kind: string;
      accounts: [{ customerId: string; workspaceId: string }];
      turn: { messageId: string };
    }) => {
      const [{ customerId, workspaceId }] = accounts;
      const run: Run = { account: customerId, kind, messageId: turn.messageId, start: Date.now(), end: 0, status: 'ok' };
      // The row of the ad account (sweep-turns.test.ts has the real one).
      if (world.open.has(customerId)) return [{ sweepId: 'other', status: 'skipped', counts: null, customerId }];
      world.runs.push(run);
      world.open.set(customerId, run);
      world.mostAtOnce = Math.max(world.mostAtOnce, ++world.busy);
      const ofOne = [...world.open.keys()].filter((id) => workspaceId === 'big' && Number(id.slice(1)) >= 490).length;
      world.mostOfOne.set(workspaceId, Math.max(world.mostOfOne.get(workspaceId) ?? 0, ofOne));
      await wait(
        world.timeOf?.(kind, customerId) ??
          world.takes[customerId] ??
          (kind === 'hourly' ? CHECK_MS : DAILY_CHECK_MS) + (Number(customerId.slice(1)) % 7) * SECOND - 3 * SECOND,
      );
      run.end = Date.now();
      run.status = world.fails.has(customerId) ? 'failed' : 'ok';
      world.open.delete(customerId);
      world.busy -= 1;
      return [{ sweepId: `s-${customerId}`, status: run.status, counts: null, customerId }];
    },
  );
});
afterEach(() => vi.useRealTimers());

describe('the hourly round of 500 ad accounts', () => {
  it('checks each one once within its hour, also with a very slow one and one that fails, and loses no message', async () => {
    world.takes[account(3)] = 11 * MINUTE;
    world.fails.add(account(4));
    const done = consumers(START + HOUR);
    await cron(workspaces());
    expect(world.sent).toBe(500);
    await vi.advanceTimersByTimeAsync(HOUR + MINUTE);
    await done;
    expect(world.waiting).toEqual([]);
    expect(new Set(world.acked).size).toBe(500);
    const times = new Map<string, number>();
    for (const run of world.runs) times.set(run.account, (times.get(run.account) ?? 0) + 1);
    expect([...times.values()].every((count) => count === 1)).toBe(true);
    expect(times.size).toBe(500);
    expect(Math.max(...world.runs.map(({ end }) => end))).toBeLessThan(START + 58 * MINUTE);
    expect(world.mostAtOnce).toBe(CONSUMERS);
    // The ten of one workspace share its limit of calls at Zernio: no more than two of them at a time.
    expect(world.mostOfOne.get('big')).toBeLessThanOrEqual(2);
  });

  it('starts the first check of a new person, in the middle of the round, within the time of two checks', async () => {
    const done = consumers(START + HOUR);
    await cron(workspaces());
    const waits: number[] = [];
    for (let index = 0; index < 16; index += 1) {
      await vi.advanceTimersByTimeAsync(2 * MINUTE + 13 * SECOND);
      const customerId = account(900 + index);
      const askedAt = Date.now();
      send(order(customerId));
      await vi.advanceTimersByTimeAsync(MINUTE);
      waits.push((startsOf(customerId)[0]?.start ?? Infinity) - askedAt);
    }
    expect(Math.max(...waits)).toBeLessThanOrEqual(2 * CHECK_MS);
    await vi.advanceTimersByTimeAsync(HOUR);
    await done;
    expect(world.runs).toHaveLength(516);
  });

  it('never runs two checks of one ad account at a time: the second message waits, and does not run it once more', async () => {
    const done = consumers(START + HOUR);
    send(order(account(1)));
    send(order(account(1)));
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(startsOf(account(1))).toHaveLength(1);
    expect(world.acked).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(HOUR);
    await done;
  });

  it('begins with the ad accounts that waited longest, after a round that did not reach them', async () => {
    const missed = new Set([account(480), account(77), account(495)]);
    await cron(workspaces((customerId) => (customerId === account(5) ? null : new Date(START - (missed.has(customerId) ? 2 : 1) * HOUR))));
    const first = [...world.waiting].sort((a, b) => a.from - b.from || a.order - b.order).slice(0, 4);
    expect(first[0]!.body.customerId).toBe(account(5));
    expect(new Set(first.slice(1).map(({ body }) => body.customerId))).toEqual(missed);
  });

  it('spreads more ad accounts than an hour holds over the hour, and none waits past its end', async () => {
    const all = Array.from({ length: 900 }, (_, index): CloudWorkspace => ({
      id: `w${index}`,
      schedules: { timeZone: 'UTC', hourly: '7 * * * *', daily: '20 10 * * *', weekly: null },
      accounts: [{ customerId: `a${index}`, enabled: true, timeZone: 'UTC', lastCheckAt: null }],
    }));
    await cron(all);
    const hourly = world.waiting.filter(({ body }) => body.kinds[0] === 'hourly');
    expect(Math.max(...hourly.map(({ from }) => from))).toBeLessThanOrEqual(START + 55 * MINUTE);
    expect(Math.max(...world.waiting.map(({ from }) => from))).toBeLessThanOrEqual(START + 12 * HOUR);
    expect([hourly.length, world.waiting.length]).toEqual([900, 1800]);
  });

  it('goes on with 900 ad accounts for hours: each one gets a check at least every two hours, and none gets left out', async () => {
    const HOURS = 4;
    const done = consumers(START + HOURS * HOUR);
    const last = (customerId: string) => {
      const start = startsOf(customerId).at(-1)?.start;
      return start ? new Date(start) : null;
    };
    for (let hour = 0; hour < HOURS; hour += 1) {
      await cron(
        Array.from({ length: 900 }, (_, index) => ({
          id: `w${index}`,
          schedules: { timeZone: 'UTC', hourly: '7 * * * *', daily: null, weekly: null },
          accounts: [{ customerId: account(index), enabled: true, timeZone: 'UTC', lastCheckAt: last(account(index)) }],
        })),
      );
      await vi.advanceTimersByTimeAsync(HOUR);
    }
    await vi.advanceTimersByTimeAsync(MINUTE);
    await done;
    const gaps = Array.from({ length: 900 }, (_, index) => {
      const starts = [START, ...startsOf(account(index)).map(({ start }) => start), START + HOURS * HOUR];
      return Math.max(...starts.slice(1).map((start, at) => start - starts[at]!));
    });
    expect(Math.max(...gaps) / HOUR).toBeLessThanOrEqual(2);
    // What waits at the end does not grow from hour to hour: a message whose check ran meanwhile ends at once.
    expect(world.waiting.length).toBeLessThan(900);
  });

  it('gives a person who starts the daily check, while the planned one waits, one daily check and not two', async () => {
    const done = consumers(START + 4 * HOUR);
    const all = Array.from({ length: 200 }, (_, index): CloudWorkspace => ({
      id: `w${index}`,
      schedules: { timeZone: 'UTC', hourly: '7 * * * *', daily: '20 10 * * *', weekly: null },
      accounts: [{ customerId: account(index), enabled: true, timeZone: 'UTC', lastCheckAt: new Date(START - HOUR + index) }],
    }));
    const dailyOf = (id: string) => world.runs.filter((run) => run.kind === 'daily' && run.account === id);
    await cron(all);
    // The planned one of this ad account goes in the third hour. The order of a person has the hour of the press.
    await vi.advanceTimersByTimeAsync(HOUR + 20 * MINUTE);
    const id = account(90);
    expect(dailyOf(id)).toEqual([]);
    const askedAt = Date.now();
    send({ ...order(id), workspaceId: 'w90', hour: new Date(START + HOUR - 2 * SECOND).toISOString(), kinds: ['daily'] });
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(dailyOf(id)[0]!.start - askedAt).toBeLessThanOrEqual(2 * CHECK_MS);
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    await done;
    expect(dailyOf(id)).toHaveLength(1);
    expect(world.waiting.filter(({ body }) => body.customerId === id)).toEqual([]);
  });

  it.each([
    [67, 1, false],
    [120, 2, false],
    [200, 6, false],
    [200, 6, true],
  ])(
    'starts a first check soon also in the daily hours of %i ad accounts, whose daily checks end within %i hours (a very slow one: %s)',
    async (count, end, slow) => {
      const HOURS = end + 1;
      if (slow) world.takes[account(7)] = 11 * MINUTE;
      const done = consumers(START + HOURS * HOUR);
      const all = Array.from({ length: count }, (_, index): CloudWorkspace => ({
        id: `w${index}`,
        schedules: { timeZone: 'UTC', hourly: '7 * * * *', daily: '20 10 * * *', weekly: null },
        accounts: [{ customerId: account(index), enabled: true, timeZone: 'UTC', lastCheckAt: null }],
      }));
      const waits: number[] = [];
      for (let hour = 0; hour < HOURS; hour += 1) {
        await cron(all);
        for (let index = 0; index < 12; index += 1) {
          await vi.advanceTimersByTimeAsync(4 * MINUTE + 47 * SECOND);
          const customerId = account(900 + hour * 12 + index);
          const askedAt = Date.now();
          send({ ...order(customerId), hour: new Date(START + hour * HOUR - 2 * SECOND).toISOString() });
          await vi.advanceTimersByTimeAsync(13 * SECOND);
          waits.push(askedAt);
        }
      }
      await vi.advanceTimersByTimeAsync(HOUR);
      await done;
      const waited = waits.map((askedAt, index) => startsOf(account(900 + index))[0]!.start - askedAt).sort((a, b) => a - b);
      const daily = world.runs.filter(({ kind }) => kind === 'daily');
      expect(waited[Math.floor(waited.length * 0.95)]).toBeLessThanOrEqual(2 * CHECK_MS);
      expect(waited.at(-1)).toBeLessThanOrEqual(slow ? 3 * MINUTE : 2 * CHECK_MS);
      expect(Math.max(...daily.map((run) => run.end))).toBeLessThanOrEqual(START + end * HOUR);
      expect(new Set(daily.map((run) => run.account)).size).toBe(count);
      expect(daily).toHaveLength(count);
      // The daily checks that run on into the next hours do not push back the hourly ones: each hour has all of them, in its own time.
      const planned = count * 10 * SECOND;
      for (let hour = 0; hour < HOURS; hour += 1) {
        const from = START + hour * HOUR;
        const hourly = world.runs.filter(({ kind, account: id, start }) => {
          const isOfRound = Number(id.slice(1)) < 900;
          return kind === 'hourly' && isOfRound && start >= from && start < from + HOUR;
        });
        expect([hour, new Set(hourly.map((run) => run.account)).size, hourly.length]).toEqual([hour, count, count]);
        const last = Math.max(...hourly.filter((run) => !slow || run.account !== account(7)).map(({ start }) => start - from));
        expect(last).toBeLessThanOrEqual(planned + MINUTE);
      }
    },
  );
});

describe('the first daily checks of new ad accounts beside the round', () => {
  const HOURS = 3;
  const OLD = 200;
  const PEOPLE = 10;
  type Mode = 'none' | 'early, no guard' | 'early';

  /** The hourly round of 200 ad accounts, three hours long. In a quarter of an hour ten people with two ad accounts each end the set-up. */
  async function play({ mode, from, slow }: { mode: Mode; from: number; slow: boolean }) {
    const isNew = (customerId: string) => Number(customerId.slice(1)) >= 900;
    world.timeOf = (kind, customerId) =>
      kind === 'hourly' ? 20 * SECOND : slow && customerId === account(904) ? 10 * MINUTE : 90 * SECOND;
    const ordered = new Set<string>();
    if (mode !== 'none')
      world.afterFirst = ({ workspaceId, customerId, now }) => {
        if (!isNew(customerId) || ordered.has(customerId)) return null;
        ordered.add(customerId);
        const hour = new Date(Math.floor(now.getTime() / HOUR) * HOUR).toISOString();
        return { v: 1, workspaceId, customerId, hour, kinds: ['daily'], ...(mode === 'early' && { early: true as const }) };
      };
    const all = Array.from({ length: OLD }, (_, index): CloudWorkspace => ({
      id: `w${index}`,
      schedules: { timeZone: 'UTC', hourly: '7 * * * *', daily: '20 6 * * *', weekly: null },
      accounts: [{ customerId: account(index), enabled: true, timeZone: 'UTC', lastCheckAt: new Date(START - HOUR + index) }],
    }));
    const done = consumers(START + (HOURS + 1) * HOUR);
    const asked = new Map<string, number>();
    const presses = Array.from({ length: PEOPLE }, async (_, person) => {
      await wait(from + person * 90 * SECOND);
      for (const customerId of [account(900 + 2 * person), account(901 + 2 * person)]) {
        asked.set(customerId, Date.now());
        send({ ...order(customerId), workspaceId: `p${person}`, hour: new Date(Math.floor(Date.now() / HOUR) * HOUR).toISOString() });
      }
    });
    for (let hour = 0; hour < HOURS; hour += 1) {
      await cron(all);
      await vi.advanceTimersByTimeAsync(HOUR);
    }
    await vi.advanceTimersByTimeAsync(HOUR + MINUTE);
    await Promise.all([done, ...presses]);
    const runs = (kind: string, isOf: (customerId: string) => boolean) =>
      world.runs.filter((run) => run.kind === kind && isOf(run.account) && run.status !== 'skipped');
    const rounds = Array.from({ length: HOURS }, (_, hour) => {
      const start = START + hour * HOUR;
      const ends = runs('hourly', (id) => !isNew(id)).filter((run) => run.start >= start && run.start < start + HOUR);
      expect(ends).toHaveLength(OLD);
      return (Math.max(...ends.map(({ end }) => end)) - start) / MINUTE;
    });
    const firsts = [...asked].map(([customerId, at]) => runs('hourly', (id) => id === customerId)[0]!.start - at);
    const daily = runs('daily', isNew);
    const reports = daily.map((run) => (run.end - asked.get(run.account)!) / MINUTE);
    expect(new Set(daily.map((run) => run.account)).size).toBe(daily.length);
    expect(world.waiting).toEqual([]);
    return {
      roundEnd: Math.round(Math.max(...rounds) * 10) / 10,
      firstWait: Math.round(Math.max(...firsts) / SECOND),
      daily: daily.length,
      lastReport: Math.round(Math.max(0, ...reports)),
    };
  }

  it.each([0, 5, 15, 50].flatMap((from) => [false, true].map((slow) => [from, slow] as const)))(
    'leaves the round and the first hourly checks their time, with set-ups that end from minute %i on (one daily check of ten minutes: %s)',
    async (from, slow) => {
      const results = {} as Record<Mode, Awaited<ReturnType<typeof play>>>;
      for (const mode of ['none', 'early, no guard', 'early'] as const) {
        Object.assign(world, { runs: [], open: new Map(), waiting: [], acked: [], sent: 0, busy: 0 });
        vi.setSystemTime(START);
        results[mode] = await play({ mode, from: from * MINUTE, slow });
      }
      const { none, early } = results;
      expect(none).toMatchObject({ roundEnd: 33.5, firstWait: 10, daily: 0 });
      // Each new ad account has its daily check, once, within the hour.
      expect(early.daily).toBe(2 * PEOPLE);
      expect(early.lastReport).toBeLessThanOrEqual(45);
      expect(early.roundEnd - none.roundEnd).toBeLessThanOrEqual(0.5);
      expect(early.firstWait).toBeLessThanOrEqual(70);
      // Without the mark on the message the new people of a full quarter of an hour wait for minutes, and the round is late.
      const free = results['early, no guard'];
      expect(free.firstWait).toBeGreaterThan(early.firstWait);
      if (from < 15) expect([free.firstWait > 270, free.roundEnd - none.roundEnd > 0.5]).toEqual([true, true]);
    },
  );
});
