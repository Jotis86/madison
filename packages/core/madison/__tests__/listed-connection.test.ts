import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ get: vi.fn(), v2: vi.fn(), key: 'key-of-the-test' as string | undefined }));
vi.mock('../../zernio-api', async (original) => ({
  ...(await original<object>()),
  zernioApiKey: () => h.key,
  zernioV2: (...input: unknown[]) => {
    h.v2(...input);
    return { get: h.get };
  },
}));

import { isConnectionListed } from '../setup/listed-connection';

const page = (ids: string[], nextCursor: string | null = null) => ({ data: ids.map((id) => ({ id })), pagination: { nextCursor } });
const google = { platform: 'google', socialAccountId: 'mine' } as const;
const meta = { platform: 'meta', socialAccountId: 'mine' } as const;
const asked = () => h.get.mock.calls.map(([path, { platform, cursor }]) => [path, platform, cursor]);

beforeEach(() => {
  h.key = 'key-of-the-test';
  h.get.mockReset().mockResolvedValue(page([]));
  h.v2.mockReset();
});

describe('isConnectionListed', () => {
  it('finds the connection on a later page, and reads no page after it', async () => {
    h.get.mockResolvedValueOnce(page(['other'], 'p2')).mockResolvedValueOnce(page(['mine'], 'p3'));
    expect(await isConnectionListed(google)).toBe(true);
    expect(asked()).toEqual([
      ['/account-health', 'googleads', undefined],
      ['/account-health', 'googleads', 'p2'],
    ]);
    expect(h.v2.mock.calls[0][0]).toBe('key-of-the-test');
  });

  it('says no only after the whole list, for Meta also of the Facebook and Instagram logins', async () => {
    expect(await isConnectionListed(google)).toBe(false);
    h.get.mockClear();
    expect(await isConnectionListed(meta)).toBe(false);
    expect(asked().map(([, platform]) => platform)).toEqual(['metaads', 'facebook', 'instagram']);
    h.get
      .mockReset()
      .mockResolvedValueOnce(page(['other']))
      .mockResolvedValueOnce(page(['mine']));
    expect(await isConnectionListed(meta)).toBe(true);
  });

  it('asks with the key that it gets, also when the checks have none', async () => {
    h.key = undefined;
    const rules = { get: vi.fn().mockResolvedValue(page(['mine'])) };
    expect(await isConnectionListed(google, rules)).toBe(true);
    expect(h.v2).not.toHaveBeenCalled();
    expect(h.get).not.toHaveBeenCalled();
  });

  it('gives no answer when a page fails, the list goes on too long, or there is no key', async () => {
    h.get.mockRejectedValueOnce(new Error('answer 503'));
    await expect(isConnectionListed(google)).rejects.toThrow('answer 503');
    h.get.mockResolvedValueOnce(page(['other'], 'p2')).mockRejectedValueOnce(new Error('answer 401'));
    await expect(isConnectionListed(google)).rejects.toThrow('answer 401');
    h.get.mockReset().mockResolvedValue(page(['other'], 'more'));
    await expect(isConnectionListed(google)).rejects.toThrow('more pages than Madison reads');
    h.key = undefined;
    await expect(isConnectionListed(google)).rejects.toThrow('no Zernio login or key');
  });
});
