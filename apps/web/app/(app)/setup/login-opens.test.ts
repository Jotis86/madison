import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { loginOpens, loginOpensNoMore, refreshAfterLogin, someLoginOpens } from './login-opens';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  loginOpensNoMore('google');
  loginOpensNoMore('meta');
  vi.useRealTimers();
});

it('makes a refresh at once while no login opens', () => {
  const refresh = vi.fn();
  refreshAfterLogin(refresh);
  expect(refresh).toHaveBeenCalledOnce();
});

it('with two logins that open, makes one refresh, after the last one', () => {
  const refresh = vi.fn();
  loginOpens('google');
  loginOpens('meta', 30_000);
  refreshAfterLogin(refresh);
  refreshAfterLogin(refresh);
  loginOpensNoMore('google');
  expect(someLoginOpens()).toBe(true);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(30_000);
  expect(someLoginOpens()).toBe(false);
  expect(refresh).toHaveBeenCalledOnce();
});

it('a new press ends the time of the one before it', () => {
  loginOpens('google', 30_000);
  vi.advanceTimersByTime(29_000);
  loginOpens('google');
  vi.advanceTimersByTime(60_000);
  expect(someLoginOpens()).toBe(true);
  loginOpens('google', 30_000);
  vi.advanceTimersByTime(29_000);
  expect(someLoginOpens()).toBe(true);
  vi.advanceTimersByTime(1000);
  expect(someLoginOpens()).toBe(false);
});
