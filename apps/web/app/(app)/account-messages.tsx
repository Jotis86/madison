'use client';

import Link from 'next/link';

import type { FeedResponse } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
import { type AccountMessage, messageWords } from '@madison/core/madison/feed/account-message';

import { Button } from '@/components/ui/button';
import { PlatformTile } from '@/libs/platform-icons';

import { MADISON_PLATFORM_ICONS, MADISON_PLATFORM_LABELS } from './platform';
import { useAccessNeed } from './settings/access-need';
import { useWorkspacePeople } from './settings/workspace-people';
import { useSetup } from './setup/use-setup';

interface ShownMessage {
  platform: MadisonPlatform;
  message: AccountMessage;
  title: string;
  text: string | null;
  /** This person can start the checks again: they connect the ad account. */
  connects: boolean;
  /** A stopped ad account whose connection is there again: nothing is wrong any more. */
  isBack: boolean;
}

/**
 * The message of each ad account in view, in words. An ad account never has two: a login that has ended, which has a bar of its own, and
 * alerts that are not set up (`useUnwatched`) need a person, so they go first and the message waits.
 */
export function useAccountMessages({ accounts, status: { unwatched } }: Pick<FeedResponse, 'accounts' | 'status'>): ShownMessage[] {
  const need = useAccessNeed();
  const { data: setup } = useSetup();
  const isStopped = accounts.some(({ message }) => message?.kind === 'stopped');
  const { data: people, isLoadingError } = useWorkspacePeople({ enabled: isStopped && setup?.cloud === true });
  // A member never sees the button come and go. Where the people cannot be read it shows, so an owner is not left without it.
  const isOwner = setup !== undefined && (!setup.cloud || people?.you === 'owner' || isLoadingError);
  const mayConnect = isOwner ? true : people ? false : null;
  if (need?.kind === 'zernio') return [];
  const hasEnded = (platform: MadisonPlatform) =>
    setup?.attention === true &&
    (setup.zernio === 'no_key' ||
      setup.zernio === 'wrong_key' ||
      setup.ads.some((one) => one.platform === platform && one.state === 'reconnect'));
  const isBackInZernio = (platform: MadisonPlatform) =>
    setup?.ads.some((one) => one.platform === platform && one.state === 'connected') === true;
  return accounts.flatMap(({ platform, message }): ShownMessage[] => {
    if (!message || hasEnded(platform) || unwatched?.platforms.includes(platform)) return [];
    if (message.kind !== 'stopped') return [{ platform, message, connects: false, isBack: false, ...messageWords(message, { platform }) }];
    const back = isBackInZernio(platform);
    return [
      {
        platform,
        message,
        connects: mayConnect === true && !back,
        isBack: back,
        ...messageWords(message, { platform, isBack: back, mayConnect }),
      },
    ];
  });
}

/** The page where an ad account is connected: its row has the login, and says how it went. */
export const messageAction = ({ platform, connects }: ShownMessage) =>
  connects ? (
    <Button asChild size="sm" variant="outline">
      <Link href="/ad-accounts" aria-label={`Connect ${MADISON_PLATFORM_LABELS[platform]}`}>
        Connect
      </Link>
    </Button>
  ) : null;

/** The logo says which ad account a message is of, where Madison watches two. */
export function MessageLogo({ platform }: { platform: MadisonPlatform }) {
  return <PlatformTile platform={MADISON_PLATFORM_ICONS[platform]} size="sm" />;
}
