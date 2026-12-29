import { describe, expect, it } from 'vitest';

import { lateText, waitsText } from './unwatched';

describe('when the daily check judges the alerts that wait', () => {
  const say = (nextAt: string | null, timeZone: string, { running = false, next = null as string | null } = {}) =>
    waitsText({ waits: { running, nextAt }, next, now: new Date('2026-12-27T21:30:00Z'), timeZone });

  it('is said in the time of the reader, with the day when it is not today there', () => {
    expect(say('2026-12-27T22:20:00Z', 'UTC')).toBe('The daily check runs at 22:20.');
    // Half past ten in the evening in Madrid, and already the day after in Tokyo.
    expect(say('2026-12-28T06:20:00Z', 'Europe/Madrid')).toBe('The daily check runs tomorrow at 07:20.');
    expect(say('2026-12-28T06:20:00Z', 'Asia/Tokyo')).toBe('The daily check runs at 15:20.');
    expect(say('2026-12-29T06:20:00Z', 'UTC')).toMatch(/^The daily check runs on Tue,? 29 Dec at 06:20\.$/);
  });

  it('is now or soon when it runs or waits for its turn, and names no time that has passed', () => {
    expect(say('2026-12-28T06:20:00Z', 'UTC', { running: true })).toBe('The daily check is running.');
    expect(say('2026-12-27T21:00:00Z', 'UTC')).toBe('The daily check runs soon.');
  });

  it('leaves the time of the next check to the hourly alerts when only they wait', () => {
    expect(say(null, 'UTC', { next: 'The next check is at 22:07.' })).toBe('The next check is at 22:07.');
    expect(say(null, 'UTC')).toBeNull();
  });
});

describe('the time of the last check, while the next one is late', () => {
  const google = { platform: 'google' as const, firstCheck: 'done' as const };
  const meta = { platform: 'meta' as const, firstCheck: 'done' as const };
  const say = (accounts: Parameters<typeof lateText>[0]['accounts'], timeZone = 'UTC') =>
    lateText({ accounts, now: new Date('2026-12-27T21:30:00Z'), timeZone });

  it('is said in the time of the reader, with the day when it is not today there', () => {
    expect(say([{ ...google, lastCheckAt: '2026-12-27T16:08:00Z' }])).toBe('The last check was at 16:08.');
    expect(say([{ ...google, lastCheckAt: '2026-12-24T16:08:00Z' }], 'Europe/Madrid')).toMatch(
      /^The last check was on Thu,? 24 Dec at 17:08\.$/,
    );
  });

  it('is of the older one of two, and has the name of the one that is late alone', () => {
    const both = [
      { ...google, lastCheckAt: '2026-12-27T16:08:00Z' },
      { ...meta, lastCheckAt: '2026-12-27T16:09:00Z' },
    ];
    expect(say(both)).toBe('The last check was at 16:08.');
    expect(say([...both].reverse())).toBe('The last check was at 16:08.');
    expect(say([google, both[1]!])).toBe('The last check of Meta Ads was at 16:09.');
    // Nobody waits for a check of one that is switched off.
    expect(say([{ ...google, firstCheck: 'off' }, both[1]!])).toBe('The last check was at 16:09.');
  });

  it('is not said while the checks come', () => {
    expect(say([google, meta])).toBeNull();
  });
});
