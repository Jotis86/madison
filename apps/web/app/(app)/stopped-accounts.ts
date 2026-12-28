import { useQuery } from '@tanstack/react-query';

import type { FeedResponse } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';

import { MADISON_QUERY_KEY } from './paged-list';
import { ALL_PLATFORMS } from './platform';

export const FEED_KEY = [...MADISON_QUERY_KEY, 'feed'];

/** The ad accounts that Monitoring says are stopped, as it read them last: it reads nothing itself. */
export function useStoppedPlatforms(): MadisonPlatform[] {
  const { data } = useQuery<FeedResponse>({ queryKey: [...FEED_KEY, ALL_PLATFORMS], enabled: false });
  return data?.accounts.flatMap(({ platform, message }) => (message?.kind === 'stopped' ? [platform] : [])) ?? [];
}
