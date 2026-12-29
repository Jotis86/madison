import { expect, it, vi } from 'vitest';
import type { ZernioApi } from '../../zernio-api/client';
import type { MadisonConfig } from '../config';
import { hasAdNumbers } from '../services/ad-numbers';

const NOW = new Date('2026-12-21T02:00:00Z');
const config = {
  platform: 'google',
  customerId: '1234567890',
  socialAccountId: 'login1',
  timeZone: 'America/New_York',
  conversionLagDays: 2,
  baselineWeeks: 8,
} as MadisonConfig;

it('asks Zernio for one campaign that ran in the days of the daily check, in the time zone of the ad account', async () => {
  const request = vi.fn(async ({ schema }: { schema: { parse(value: unknown): unknown } }) =>
    schema.parse({ campaigns: [{ platformCampaignId: '7' }], pagination: { page: 1, pages: 9 } }),
  );
  const client = { request } as unknown as ZernioApi;
  const stop = new AbortController().signal;
  expect(await hasAdNumbers({ client, config, now: NOW, stop })).toBe(true);
  expect(request).toHaveBeenCalledWith({
    method: 'GET',
    path: '/api/v1/ads/campaigns',
    query: {
      accountId: 'login1',
      platform: 'google',
      hasDelivery: 'true',
      fromDate: '2026-10-17',
      toDate: '2026-12-19',
      limit: '1',
      page: '1',
    },
    schema: expect.anything(),
    stop,
  });
  request.mockImplementation(async ({ schema }) => schema.parse({ campaigns: [] }));
  expect(await hasAdNumbers({ client, config, now: NOW })).toBe(false);
  // An answer that is no list is an error, and never "no numbers".
  request.mockImplementation(async ({ schema }) => schema.parse({}));
  await expect(hasAdNumbers({ client, config, now: NOW })).rejects.toThrow();
});

it('asks nothing for Meta, whose numbers come from Meta itself', async () => {
  const request = vi.fn();
  expect(await hasAdNumbers({ client: { request } as unknown as ZernioApi, config: { ...config, platform: 'meta' }, now: NOW })).toBe(true);
  expect(request).not.toHaveBeenCalled();
});
