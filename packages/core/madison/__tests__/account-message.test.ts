import { describe, expect, it } from 'vitest';
import { type AccountMessage, firstMessage, messageWords } from '../feed/account-message';

const NOW = new Date('2026-12-25T07:10:00Z');
const MADRID = 'Europe/Madrid';
const noReport = (over: object = {}): AccountMessage => ({
  kind: 'no-report',
  since: '2026-12-25T05:00:00.000Z',
  nextAt: '2026-12-26T05:00:00.000Z',
  tooMuch: true,
  ...over,
});
const notActive: AccountMessage = { kind: 'not-active' };
const part: AccountMessage = { kind: 'missing-days', missing: { from: '2026-08-28', to: '2026-10-05' } };
const stopped: AccountMessage = { kind: 'stopped', nextAt: '2026-12-25T08:07:00.000Z' };
const words = (message: AccountMessage, platform: 'google' | 'meta' = 'meta', timeZone = MADRID) => {
  const { title, text } = messageWords(message, { platform, now: NOW, timeZone });
  return [title, text];
};

describe('the words of a message', () => {
  it('say that there is no daily report today, why, and when Madison tries again in the time of the reader', () => {
    expect(words(noReport())).toEqual([
      'No daily report of Meta Ads today',
      'Meta has too much data to send at once. Madison tries again tomorrow at 06:00.',
    ]);
    expect(words(noReport(), 'meta', 'America/New_York')[1]).toBe(
      'Meta has too much data to send at once. Madison tries again tomorrow at 00:00.',
    );
  });

  it('name the first day without a report from the second one on', () => {
    expect(words(noReport({ since: '2026-12-23T05:00:00.000Z' }))[0]).toBe('No daily report of Meta Ads since 23 Dec');
  });

  it('say another reason in their own words, the second try of the same day, and no time when none is planned', () => {
    const other = (nextAt: string | null) => words(noReport({ tooMuch: false, nextAt }), 'google')[1];
    expect(other('2026-12-25T10:00:00.000Z')).toBe('Madison could not read the numbers of Google Ads. Madison tries again at 11:00.');
    expect(other('2026-12-25T07:00:00.000Z')).toBe('Madison could not read the numbers of Google Ads. Madison tries again soon.');
    expect(other(null)).toBe('Madison could not read the numbers of Google Ads.');
  });

  it('say that the ad account is not active at Google, and which days are missing', () => {
    expect(words(notActive, 'google')).toEqual([
      'Google says that this ad account is not active',
      'Madison gets no new numbers until it is active again in Google Ads.',
    ]);
    expect(words(part)).toEqual(['The numbers of 28 Aug to 5 Oct are missing: Meta had too much data to send.', null]);
  });
});

describe('the words of the stopped checks', () => {
  const say = (over: object) => {
    const { title, text } = messageWords(stopped, { platform: 'meta', now: NOW, timeZone: MADRID, ...over });
    return [title, text];
  };
  it('say why and what to do, and to a person who may not connect whom to ask', () => {
    expect(say({})).toEqual([
      'Madison stopped the checks of Meta Ads, because it no longer finds this connection in Zernio.',
      'Connect it again to start the checks.',
    ]);
    expect(say({ mayConnect: false })[1]).toBe('Ask an owner to connect it again.');
    expect(say({ mayConnect: null })[1]).toBeNull();
  });
  it('say when the checks start, once the connection is back', () => {
    expect(say({ isBack: true })).toEqual(['Meta Ads is connected again', 'The checks start at 09:07.']);
    expect(say({ isBack: true, now: new Date('2026-12-25T08:08:00Z') })[1]).toBe('The checks start soon.');
  });
});

describe('the one message of an ad account', () => {
  it.each([
    ['stopped before not active', [notActive, stopped], stopped],
    ['stopped before no report', [noReport(), stopped], stopped],
    ['stopped before missing days', [part, stopped], stopped],
    ['not active before no report', [noReport(), notActive], notActive],
    ['not active before missing days', [part, notActive], notActive],
    ['no report before missing days', [part, noReport()], noReport()],
    ['all three', [part, noReport(), notActive], notActive],
    ['one alone', [null, part], part],
    ['none', [null, null], null],
  ])('is the first in the order: %s', (_, all, first) => {
    expect(firstMessage(all)).toEqual(first);
  });
});
