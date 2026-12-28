import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceDeletedError } from '@madison/core/db/workspace-deleted';
import { NoAnswerError, poolPurge, purgeDeleted, purgesDeletedChats, purgesPastFailedChats, type PurgePorts } from './purge-deleted';

const NOW = new Date('2026-12-22T04:00:00Z');
const DAY = 24 * 60 * 60_000;
const none = { copies: 0, bytes: 0 };

/** w1 has the chats a, b and c, and w2 has d. */
const portsOf = (over: Partial<PurgePorts> = {}): PurgePorts => ({
  now: async () => NOW,
  listIds: async () => ['w1', 'w2'],
  hasExpired: async () => true,
  expiredChats: async (id, _olderThan, limit, skip = []) =>
    (id === 'w1' ? ['a', 'b', 'c'] : ['d']).filter((chatId) => !skip.includes(chatId)).slice(0, limit),
  purgeChat: async () => ({ ok: true }),
  purgeRows: async () => true,
  countRoutines: async () => 0,
  purgeRoutines: async () => 0,
  savedHomes: async () => null,
  deleteOldHomes: async () => null,
  logger: { info: vi.fn(), warn: vi.fn() },
  ...over,
});

describe('purgeDeleted', () => {
  it('purges the object first and then the rows; what fails or was restored does not stop the others', async () => {
    const steps: string[] = [];
    const warn = vi.fn();
    const ports = portsOf({
      purgeChat: async (_, chatId) => {
        steps.push(`object ${chatId}`);
        if (chatId === 'a') throw new Error('text of a person');
        return chatId === 'b' ? { ok: false, status: 503, message: 'text' } : { ok: true };
      },
      purgeRows: async (_, chatId) => {
        steps.push(`rows ${chatId}`);
        return chatId !== 'd';
      },
      purgeRoutines: async (id) => (id === 'w1' ? 2 : 0),
      logger: { info: vi.fn(), warn },
    });
    expect(await purgeDeleted(ports, true)).toEqual({ chats: 1, routines: 2, kept: 1, failed: 2, left: 0, notAsked: 0 });
    // The rows of a chat stay while the object has it: the next day finds it again.
    for (const chatId of ['a', 'b']) expect(steps).not.toContain(`rows ${chatId}`);
    for (const chatId of ['c', 'd']) expect(steps.indexOf(`object ${chatId}`)).toBeLessThan(steps.indexOf(`rows ${chatId}`));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('text');
  });

  it('without the setting only counts: nothing is purged, and a line says how many', async () => {
    const info = vi.fn();
    const purge = vi.fn();
    const ports = portsOf({
      purgeChat: purge,
      purgeRows: purge,
      purgeRoutines: purge,
      countRoutines: async (id) => (id === 'w1' ? 2 : 0),
      logger: { info, warn: vi.fn() },
    });
    expect(await purgeDeleted(ports, false)).toEqual({ chats: 4, routines: 2, kept: 0, failed: 0, left: 0, notAsked: 0 });
    expect(purge).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith('Would purge deleted chats and routines', { workspaceId: 'w1', chats: 3, routines: 2 });
    expect(info).toHaveBeenCalledWith('Deleted chats and routines counted, none purged', expect.objectContaining({ chats: 4 }));
  });

  it('counts the 30 days, and an hour more, on the clock of the database; 50 chats of a workspace at most', async () => {
    const seen: Date[] = [];
    const limits: number[] = [];
    let purged = 0;
    await purgeDeleted(
      portsOf({
        expiredChats: async (_, olderThan, limit, skip = []) => (
          seen.push(olderThan),
          limits.push(limit),
          Array.from({ length: 200 }, (_c, i) => `chat ${i}`)
            .filter((chatId) => !skip.includes(chatId))
            .slice(0, limit)
        ),
        purgeChat: async () => (purged++, { ok: true }),
        purgeRoutines: async (_, olderThan) => (seen.push(olderThan), 0),
        purgeRows: async (_, _chat, olderThan) => (seen.push(olderThan), true),
      }),
      true,
    );
    expect(new Set(seen.map((at) => at.toISOString()))).toEqual(new Set(['2026-11-22T03:00:00.000Z']));
    expect(limits).toEqual([50, 50]);
    expect(purged).toBe(100);
  });

  it('chats that fail each day do not keep the ones after them for ever; 500 of a workspace are tried at most', async () => {
    const info = vi.fn();
    const run = async (broken: number, all: number, pastFailed = true) => {
      const tried: string[] = [];
      const count = await purgeDeleted(
        portsOf({
          listIds: async () => ['w1'],
          expiredChats: async (_, _olderThan, limit, skip = []) =>
            Array.from({ length: all }, (_c, i) => `chat ${i}`)
              .filter((chatId) => !skip.includes(chatId))
              .slice(0, limit),
          purgeChat: async (_, chatId) => {
            tried.push(chatId);
            return Number(chatId.slice(5)) < broken ? { ok: false, status: 503, message: 'text' } : { ok: true };
          },
          logger: { info, warn: vi.fn() },
        }),
        true,
        Date.now,
        pastFailed,
      );
      expect(new Set(tried).size).toBe(tried.length);
      return { tried: tried.length, chats: count.chats, failed: count.failed };
    };
    expect(await run(60, 70)).toEqual({ tried: 70, chats: 10, failed: 60 });
    expect(await run(60, 300)).toEqual({ tried: 110, chats: 50, failed: 60 });
    expect(await run(900, 900)).toEqual({ tried: 500, chats: 0, failed: 500 });
    // With its own switch off, the run stops where it did, and says how many wait, and how many of the first ones failed.
    const line = 'Deleted chats wait after ones that failed';
    expect(info.mock.calls.some(([said]) => said === line)).toBe(false);
    expect(await run(40, 300, false)).toEqual({ tried: 50, chats: 10, failed: 40 });
    expect(info.mock.calls.filter(([said]) => said === line)).toEqual([
      [line, { workspaceId: 'w1', chats: 250, more: false, failed: 40, of: 50 }],
    ]);
    info.mockClear();
    expect(await run(900, 2000, false)).toEqual({ tried: 50, chats: 0, failed: 50 });
    expect(info).toHaveBeenCalledWith(line, { workspaceId: 'w1', chats: 1000, more: true, failed: 50, of: 50 });
    // Nothing failed, or nothing comes after: no line.
    info.mockClear();
    expect(await run(0, 300, false)).toEqual({ tried: 50, chats: 50, failed: 0 });
    expect(await run(30, 40, false)).toEqual({ tried: 40, chats: 10, failed: 30 });
    expect(info.mock.calls.some(([said]) => said === line)).toBe(false);
  });

  it('counts the chats that wait also when the object gives no answer; a count that fails is no failed purge', async () => {
    const all = Array.from({ length: 80 }, (_c, i) => `chat ${i}`);
    const run = async (counts: boolean) => {
      const logger = { info: vi.fn(), warn: vi.fn() };
      const count = await purgeDeleted(
        portsOf({
          listIds: async () => ['w1'],
          expiredChats: async (_, _olderThan, limit, skip = []) => {
            if (skip.length > 0 && !counts) throw new Error('no database');
            return all.filter((chatId) => !skip.includes(chatId)).slice(0, limit);
          },
          purgeChat: async () => {
            throw new NoAnswerError();
          },
          logger,
        }),
        true,
      );
      expect(count).toMatchObject({ chats: 0, failed: 1 });
      return logger;
    };
    expect((await run(true)).info).toHaveBeenCalledWith('Deleted chats wait after ones that failed', {
      workspaceId: 'w1',
      chats: 30,
      more: false,
      failed: 1,
      of: 50,
    });
    expect((await run(false)).warn).toHaveBeenCalledWith('The deleted chats that wait were not counted, and none of them was deleted', {
      workspaceId: 'w1',
      error: 'Error',
    });
  });

  it('an object that does not answer is left after one try, and the next workspace is purged', async () => {
    const tried: string[] = [];
    const counted: string[] = [];
    const count = await purgeDeleted(
      portsOf({
        purgeChat: async (id, chatId) => {
          tried.push(chatId);
          if (id === 'w1') throw new NoAnswerError();
          return { ok: true };
        },
        savedHomes: async (id) => (counted.push(id), null),
      }),
      true,
    );
    expect(tried).toHaveLength(2);
    expect(tried).toContain('d');
    expect(counted).toEqual(['w2']);
    expect(count).toMatchObject({ chats: 1, failed: 1 });
  });

  it('each day has another order of workspaces and chats, and counts the saved sessions after all purges', async () => {
    const days: string[][] = [];
    for (let day = 0; day < 30; day++) {
      const order: string[] = [];
      await purgeDeleted(
        portsOf({
          now: async () => new Date(NOW.getTime() + day * DAY),
          purgeChat: async (_, chatId) => (order.push(chatId), { ok: true }),
          savedHomes: async (id) => (order.push(id), null),
        }),
        true,
      );
      expect(order.slice(4).sort()).toEqual(['w1', 'w2']);
      days.push(order);
    }
    expect(new Set(days.map((order) => order[4]))).toEqual(new Set(['w1', 'w2']));
    expect(new Set(days.map((order) => order.find((step) => step !== 'd')))).toEqual(new Set(['a', 'b', 'c']));
  });

  it('workspaces that do not answer do not keep the others waiting for weeks', async () => {
    const ids = Array.from({ length: 300 }, (_, i) => `w${String(i).padStart(3, '0')}`);
    const last = new Map<string, number>();
    let longest = 0;
    for (let day = 1; day <= 200; day++) {
      let at = 0;
      const ports = portsOf({
        now: async () => new Date(NOW.getTime() + day * DAY),
        listIds: async () => ids,
        purgeRoutines: async (id) => {
          longest = Math.max(longest, day - (last.get(id) ?? 0));
          last.set(id, day);
          return 0;
        },
        // The first 12 take 30 s each: more than the run has.
        purgeChat: async (id) => {
          if (ids.indexOf(id) >= 12) return { ok: true };
          at += 30_000;
          throw new NoAnswerError();
        },
      });
      await purgeDeleted(ports, true, () => at);
    }
    expect(last.size).toBe(300);
    expect(longest).toBeLessThan(21);
  });

  it('starts nothing after its time, and says how many workspaces wait for the next day', async () => {
    let at = 0;
    const purgeChat = vi.fn(async () => ((at += 5 * 60_000), { ok: true as const }));
    const savedHomes = vi.fn();
    expect(await purgeDeleted(portsOf({ purgeChat, savedHomes }), true, () => at)).toMatchObject({ chats: 1, left: 1 });
    expect(purgeChat).toHaveBeenCalledTimes(1);
    expect(savedHomes).not.toHaveBeenCalled();
  });

  it('asks each workspace first, and goes only to those that have something: all of them in one run, also when each step is slow', async () => {
    const ids = Array.from({ length: 500 }, (_, i) => `w${i}`);
    const has = new Set(['w7', 'w250', 'w499']);
    let at = 0;
    const slow = <T>(ms: number, answer: T) => ((at += ms), answer);
    const asked: string[] = [];
    const visited = new Set<string>();
    const purged: string[] = [];
    const info = vi.fn();
    const count = await purgeDeleted(
      portsOf({
        listIds: async () => ids,
        hasExpired: async (id) => (asked.push(id), slow(200, has.has(id))),
        purgeRoutines: async (id) => (visited.add(id), slow(1000, 1)),
        expiredChats: async (id, _olderThan, _limit, skip = []) => (
          visited.add(id),
          slow(1000, has.has(id) && skip.length === 0 ? [`chat of ${id}`] : [])
        ),
        purgeChat: async (_, chatId) => (purged.push(chatId), slow(1000, { ok: true as const })),
        logger: { info, warn: vi.fn() },
      }),
      true,
      () => at,
    );
    expect(count).toEqual({ chats: 3, routines: 3, kept: 0, failed: 0, left: 0, notAsked: 0 });
    expect([...asked].sort()).toEqual([...ids].sort());
    expect(visited).toEqual(has);
    expect(purged.sort()).toEqual(['chat of w250', 'chat of w499', 'chat of w7']);
    expect(info.mock.calls.at(-1)).toEqual([
      'The daily purge ended',
      { asked: 500, withExpired: 3, notAsked: 0, questionSeconds: 100, seconds: 109 },
    ]);
  });

  it('the questions end in time for the purges; the log says how many workspaces were not asked, and the ones that said yes are purged', async () => {
    let at = 0;
    const info = vi.fn();
    const order: string[] = [];
    const ports = portsOf({
      listIds: async () => Array.from({ length: 100 }, (_, i) => `w${i}`),
      hasExpired: async (id) => ((at += 5_000), order.push(id), order.length === 1),
      expiredChats: async (_id, _olderThan, _limit, skip = []) => (skip.length > 0 ? [] : ['a']),
      logger: { info, warn: vi.fn() },
    });
    expect(await purgeDeleted(ports, true, () => at)).toEqual({ chats: 1, routines: 0, kept: 0, failed: 0, left: 0, notAsked: 70 });
    expect(info).toHaveBeenCalledWith('Deleted chats and routines purged', expect.objectContaining({ left: 0, notAsked: 70 }));
    expect(info.mock.calls.at(-1)![1]).toMatchObject({ asked: 30, withExpired: 1, notAsked: 70, questionSeconds: 150 });
    // The next day another part of them comes first.
    const first = [...order];
    order.length = 0;
    at = 0;
    await purgeDeleted({ ...ports, now: async () => new Date(NOW.getTime() + DAY) }, true, () => at);
    expect(order.slice(0, 10)).not.toEqual(first.slice(0, 10));
  });

  it('asks two at a time; a question that fails counts as failed and stops no other', async () => {
    let open = 0;
    let most = 0;
    const visited: string[] = [];
    const warn = vi.fn();
    const count = await purgeDeleted(
      portsOf({
        listIds: async () => Array.from({ length: 20 }, (_, i) => `w${i}`),
        hasExpired: async (id) => {
          most = Math.max(most, ++open);
          await new Promise((resolve) => setTimeout(resolve, 1));
          open--;
          if (id === 'w3') throw new Error('no database');
          if (id === 'w4') throw new WorkspaceDeletedError();
          return id === 'w5';
        },
        purgeRoutines: async (id) => (visited.push(id), 1),
        expiredChats: async () => [],
        logger: { info: vi.fn(), warn },
      }),
      true,
    );
    expect(most).toBe(2);
    expect(visited).toEqual(['w5']);
    expect(count).toEqual({ chats: 0, routines: 1, kept: 0, failed: 1, left: 0, notAsked: 0 });
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), { workspaceId: 'w3', error: 'Error' });
  });

  it('never throws, and says nothing of a workspace that is deleted meanwhile', async () => {
    const warn = vi.fn();
    const logger = { info: vi.fn(), warn };
    const broken = async () => {
      throw new Error('no database');
    };
    expect(await purgeDeleted(portsOf({ listIds: broken, logger }), true)).toMatchObject({ failed: 1 });
    expect(await purgeDeleted(portsOf({ now: broken, logger }), true)).toMatchObject({ failed: 1 });
    expect(warn).toHaveBeenCalledTimes(2);
    const gone = async () => {
      throw new WorkspaceDeletedError();
    };
    const count = await purgeDeleted(portsOf({ purgeRoutines: gone, savedHomes: gone, logger }), true);
    expect(count).toEqual({ chats: 0, routines: 0, kept: 0, failed: 0, left: 0, notAsked: 0 });
    // The object says it with a plain error, or in its answer.
    const answers = vi.fn(async () => ({ ok: false as const, status: 409 as const, message: 'This workspace is being deleted.' }));
    expect(await purgeDeleted(portsOf({ purgeChat: answers, logger }), true)).toEqual(count);
    expect(answers).toHaveBeenCalledTimes(2);
    const purgeChat = vi.fn(async () => {
      throw new Error('This workspace is being deleted.');
    });
    expect(await purgeDeleted(portsOf({ purgeChat, logger }), true)).toEqual(count);
    expect(purgeChat).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('one line for each workspace says how much the saved sessions take; a count that fails stops nothing', async () => {
    const info = vi.fn();
    const warn = vi.fn();
    const mb = 1024 * 1024;
    await purgeDeleted(
      portsOf({
        listIds: async () => ['w0', 'w1', 'w2'],
        expiredChats: async () => [],
        savedHomes: async (id) => {
          if (id === 'w0') throw new Error('no answer');
          return id === 'w1' ? { all: { copies: 3, bytes: 5.25 * mb }, toRemove: none, unrecorded: { copies: 1, bytes: mb } } : null;
        },
        logger: { info, warn },
      }),
      true,
    );
    expect(info.mock.calls).toEqual([
      ['Deleted chats and routines purged', { chats: 0, routines: 0, kept: 0, failed: 0, left: 0, notAsked: 0 }],
      ['Saved chat sessions', { workspaceId: 'w1', copies: 3, mb: 5.3, toRemove: 0, unrecorded: 1, unrecordedMb: 1 }],
      ['The daily purge ended', { asked: 3, withExpired: 3, notAsked: 0, questionSeconds: 0, seconds: 0 }],
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

it('the settings in the repo have the purge on, and only exactly "on" starts it', () => {
  expect(readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8')).toMatch(/"PURGE_DELETED_CHATS": "on"/);
  for (const value of [undefined, '', 'off', 'On', 'ON', 'on ', 'true', '1']) expect(purgesDeletedChats(value)).toBe(false);
  expect(purgesDeletedChats('on')).toBe(true);
  // The chats after the ones that failed have a switch of their own, and it is off.
  expect(readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8')).toMatch(/"PURGE_PAST_FAILED_CHATS": "off"/);
  for (const value of [undefined, '', 'off', 'On', 'true']) expect(purgesPastFailedChats(value)).toBe(false);
  expect(purgesPastFailedChats('on')).toBe(true);
});

it('an old shared session is only asked for; a line comes when the switch of the object is on', async () => {
  const info = vi.fn();
  const deleteOldHomes = vi.fn(async (id: string) => ({ on: id === 'w2', deleted: id === 'w2' ? 3 : 0, done: id === 'w2' }));
  await purgeDeleted(portsOf({ expiredChats: async () => [], deleteOldHomes, logger: { info, warn: vi.fn() } }), false);
  expect(deleteOldHomes).toHaveBeenCalledTimes(2);
  expect(info.mock.calls.filter(([line]) => line === 'Old shared chat sessions deleted')).toEqual([
    ['Old shared chat sessions deleted', { workspaceId: 'w2', files: 3, done: true }],
  ]);
});

it('a workspace with no saved session does not wake its object', async () => {
  const savedHomes = vi.fn(async () => ({ all: none, toRemove: none, unrecorded: none }));
  const deleteOldHomes = vi.fn(async () => ({ on: false, deleted: 0, done: false }));
  const list = vi.fn(async ({ prefix }: { prefix: string }) => ({ objects: prefix === 'ws/w1/chat-homes/' ? [{}] : [], truncated: false }));
  const ports = poolPurge({}, { list } as never, () => ({ savedHomes, purgeChat: vi.fn(), deleteOldHomes }), {
    info: vi.fn(),
    warn: vi.fn(),
  });
  expect(await ports.savedHomes('w2')).toBeNull();
  expect(savedHomes).not.toHaveBeenCalled();
  expect(await ports.savedHomes('w1')).not.toBeNull();
  expect(savedHomes).toHaveBeenCalledWith('w1');
  // Nor does one without old shared sessions.
  expect(await ports.deleteOldHomes('w1')).toBeNull();
  expect(deleteOldHomes).not.toHaveBeenCalled();
});
