// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { rememberLogin, startedLogin } from './started-login';

const LOGIN = { state: 'a'.repeat(32), platform: 'meta', again: false, hasLogin: true } as const;
const THREE_HOURS = 3 * 60 * 60 * 1000;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => void vi.useRealTimers());

it('the browser knows the login that it started for 3 hours, as the server does, and not after that', () => {
  const start = Date.now();
  rememberLogin(LOGIN);
  vi.setSystemTime(start + THREE_HOURS - 1);
  expect(startedLogin()).toEqual({ ...LOGIN, told: false });
  vi.setSystemTime(start + THREE_HOURS + 1);
  expect(startedLogin()).toBeNull();
});

it('a login that an older version of the page kept says nothing of a login before it: it reads as none', () => {
  const { hasLogin: _, ...old } = LOGIN;
  localStorage.setItem('madison-ads-login', JSON.stringify({ ...old, at: Date.now() }));
  expect(startedLogin()).toEqual({ ...old, hasLogin: false, told: false });
});
