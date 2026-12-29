'use client';

import Link from 'next/link';

import type { FeedResponse } from '@madison/core/madison';
import type { MadisonPlatform } from '@madison/core/madison/config';
import { type AccountMessage, firstReview, messageWords, type NoReview, reviewFix } from '@madison/core/madison/feed/account-message';
import { openRouterPageOf } from '@madison/core/madison/providers/openrouter';
import { CLOUD_PROVIDER_KEYS } from '@madison/core/madison/setup/cloud-keys-contract';
import { hasModel, settingsNeedAttention, type SetupStatus } from '@madison/core/madison/setup/contract';

import { Button } from '@/components/ui/button';
import { PlatformTile } from '@/libs/platform-icons';

import { MADISON_PLATFORM_ICONS, MADISON_PLATFORM_LABELS } from './platform';
import { useAccessNeed } from './settings/access-need';
import { keyHref } from './settings/cloud-keys-api';
import { useWorkspacePeople } from './settings/workspace-people';
import { useSetup } from './setup/use-setup';

interface ShownMessage {
  platform: MadisonPlatform;
  message: AccountMessage;
  title: string;
  text: string | null;
  /** This person can start the checks again: they connect the ad account. */
  connects: boolean;
  /** Where an owner ends the reason of a failed review. */
  fix?: { label: string; href: string } | null;
  /** It is of each ad account in view, so it names none. */
  isOfAll?: boolean;
  /** A stopped ad account whose connection is there again: nothing is wrong any more. */
  isBack: boolean;
}

const FIX_LABELS = { 'add-key': 'Add key', key: 'Change key', login: 'Open Settings', model: 'Change model' } as const;

function fixOf({ reason, provider }: NoReview, { cloud }: { cloud: boolean }): ShownMessage['fix'] {
  const page = provider === 'openrouter' ? openRouterPageOf(reason) : null;
  if (page) return page;
  const fix = reviewFix(reason);
  if (!fix) return null;
  const ofKey = fix === 'key' || fix === 'add-key';
  const href = !cloud
    ? '/settings'
    : ofKey && provider && provider !== 'openrouter'
      ? keyHref(CLOUD_PROVIDER_KEYS[provider])
      : '/settings#keys';
  return { label: FIX_LABELS[fix], href };
}

/** The ad accounts whose login ended: a bar over the page says so, and that Madison cannot check these ads. */
export const useEndedLogins = (): MadisonPlatform[] => endedLogins(useSetup().data);
const endedLogins = (setup: SetupStatus | undefined): MadisonPlatform[] =>
  setup?.attention ? setup.ads.flatMap(({ platform, state }) => (state === 'reconnect' ? [platform] : [])) : [];

/**
 * The message of each ad account in view, in words, with one for all failed reviews. An ad account never has two: a login that has ended,
 * which has a bar of its own, and alerts that are not set up (`useUnwatched`) need a person, so they go first and the message waits. A
 * failed review also waits for the bar of a model or a login that is missing.
 */
export function useAccountMessages({ accounts, status: { unwatched } }: Pick<FeedResponse, 'accounts' | 'status'>): ShownMessage[] {
  const need = useAccessNeed();
  const { data: setup, isError } = useSetup();
  const isAsked = accounts.some(({ message }) => message?.kind === 'stopped' || message?.kind === 'no-review');
  const { data: people, isLoadingError } = useWorkspacePeople({ enabled: isAsked && setup?.cloud === true });
  // A member never sees the button come and go. Where the people cannot be read it shows, so an owner is not left without it.
  const isOwner = setup !== undefined && (!setup.cloud || people?.you === 'owner' || isLoadingError);
  const mayConnect = isOwner ? true : people ? false : null;
  if (need?.kind === 'zernio') return [];
  const ended = endedLogins(setup);
  const hasEnded = (platform: MadisonPlatform) =>
    (setup?.attention === true && (setup.zernio === 'no_key' || setup.zernio === 'wrong_key')) || ended.includes(platform);
  const isBackInZernio = (platform: MadisonPlatform) =>
    setup?.ads.some((one) => one.platform === platform && one.state === 'connected') === true;
  const shown = accounts.filter(({ platform }) => !hasEnded(platform) && !unwatched?.platforms.includes(platform));
  // The person logged in again: nothing in the database says so on a self-hosted Madison.
  const isOver = ({ reason }: NoReview) => reason === 'login' && setup !== undefined && hasModel(setup);
  const failed = shown.flatMap(({ platform, message }) =>
    message?.kind === 'no-review' && !isOver(message) ? [{ platform, message }] : [],
  );
  const review = firstReview(failed.map(({ message }) => message));
  const hasBar = setup?.modelNone === true || (setup?.attention === true && settingsNeedAttention(setup));
  // Nobody is told to do what only an owner can before the page knows who looks. Where the set-up cannot be read, it names the owner.
  const showsReview = !hasBar && (mayConnect !== null || isError);
  const isOfAll = accounts.length > 1 && failed.length === accounts.length;
  return shown.flatMap(({ platform, message }): ShownMessage[] => {
    if (!message) return [];
    if (message.kind === 'no-review') {
      if (!review || !showsReview || platform !== failed[0].platform) return [];
      const words = messageWords(review, { platform, mayConnect, isOnly: failed.length === accounts.length });
      const fix = mayConnect ? fixOf(review, { cloud: setup?.cloud === true }) : null;
      return [{ platform, message: review, connects: false, isBack: false, isOfAll, fix, ...words }];
    }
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

/** The page where a person ends it: the one of the ad accounts, whose row has the login and says how it went, or Settings. */
export const messageAction = ({ platform, connects, fix }: ShownMessage) =>
  fix ? (
    <Button asChild size="sm" variant="outline">
      <Link href={fix.href}>{fix.label}</Link>
    </Button>
  ) : connects ? (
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
