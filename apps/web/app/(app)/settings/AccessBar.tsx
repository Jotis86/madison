'use client';

import { isValidElement, type ReactNode, useMemo } from 'react';
import { usePathname } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';

import type { MadisonPlatform } from '@madison/core/madison/config';
import type { FacebookCheck } from '@madison/core/madison/setup/contract';
import { TO_ALLOW, type ZernioConnectFrom, zernioConnectFromOf } from '@madison/core/madison/setup/cloud-keys-contract';

import { NoticeBar } from '@/components/shell/NoticeBar';
import { ZernioMark } from '@/components/shell/ZernioLogo';
import { Button } from '@/components/ui/button';
import { useWait } from '@/hooks/use-wait';
import { PlatformTile } from '@/libs/platform-icons';

import { MADISON_PLATFORM_ICONS, MADISON_PLATFORM_LABELS } from '../platform';
import { ASK_FACEBOOK_CHECK, FACEBOOK_CHECK } from '../setup/connection-text';
import { ElsewhereActions } from '../setup/OpenElsewhere';
import { useConnectAds } from '../setup/use-connect-ads';
import { useSetup } from '../setup/use-setup';
import { useZernioWay } from '../setup/zernio-way';
import { type AccessNeed, AccessNeedContext, accessNeedOf } from './access-need';
import { CLOUD_KEYS_KEY, closeRightBar, useCloudKeys } from './cloud-keys-api';
import { AskOwner } from './CloudKeysNotice';
import { STILL_VIEWS, ToZernio, useCloseResult, useResult, VIEWS_ONLY, ZernioConnectNotice } from './ZernioLoginField';

/**
 * The one bar over every page of a hosted workspace: what came of the way to Zernio, else what Madison needs from a person there. Not in the
 * set-up, which has its own rows. The pages under it learn what the bar says (`useAccessNeed`).
 */
export function AccessBar({ children }: { children: ReactNode }) {
  const path = usePathname() ?? '/';
  const { data: keys } = useCloudKeys();
  const { data: setup } = useSetup();
  const result = useResult();
  const from = zernioConnectFromOf(path);
  const inSetup = from === 'setup';
  const still = result === 'still-read-only';
  const login = keys?.zernioLogin;
  // Settings has the right in its rows, so there the bar is only for a person who comes back from Zernio without it.
  const rightIsSaid =
    (from === 'settings' && !still) || (path === '/' && setup?.attention === true) || (login?.barClosed === true && !still);
  const found = inSetup ? null : accessNeedOf(keys, setup, { rightIsSaid });
  const kind = found?.kind ?? null;
  const platform = found?.kind === 'ads' ? found.platform : null;
  const facebookCheck = found?.kind === 'ads' ? found.facebookCheck : undefined;
  const saysResult = result !== null && !(still && kind === 'right');
  const saysStep = !saysResult && keys?.canChange === true;
  const need = useMemo<AccessNeed | null>(() => {
    if (kind !== 'ads') return kind && { kind };
    return platform && { kind, platform, ...(facebookCheck && { facebookCheck, ...(saysStep && { saysStep }) }) };
  }, [kind, platform, facebookCheck, saysStep]);
  return (
    <AccessNeedContext value={need}>
      {inSetup ? null : saysResult ? (
        <ZernioConnectNotice ended={login?.state === 'reconnect'} from={from} />
      ) : need?.kind === 'zernio' ? (
        <ZernioEnded isOwner={keys?.canChange === true} from={from} />
      ) : need?.kind === 'ads' ? (
        <AdsLoginEnded key={need.platform} isOwner={keys?.canChange === true} platform={need.platform} facebookCheck={need.facebookCheck} />
      ) : need?.kind === 'right' ? (
        <NoRight isOwner={keys?.canChange === true} still={still} from={from} />
      ) : null}
      {children}
    </AccessNeedContext>
  );
}

/** The logo of whose connection it is, before the words. */
const Of = ({ logo, children }: { logo: ReactNode; children: ReactNode }) => (
  <span className="flex items-center gap-2">
    {logo}
    <span className="min-w-0">{children}</span>
  </span>
);

function ZernioEnded({ isOwner, from }: { isOwner: boolean; from: ZernioConnectFrom }) {
  return (
    <NoticeBar
      tone="warning"
      title={
        <Of logo={<PlatformTile platform="zernio" glyph={ZernioMark} size="sm" />}>
          Your Zernio connection has ended. Madison can’t see your ads.
        </Of>
      }
      action={
        isOwner ? (
          <ToZernio from={from} wish="connect">
            Connect again
          </ToZernio>
        ) : undefined
      }
    >
      {isOwner ? null : <AskOwner to="connect it again" />}
    </NoticeBar>
  );
}

/**
 * Its login comes back to Ad accounts, where the row says how it ended. In the browser inside another app, the ways on take the place of the
 * button until a login starts.
 */
function AdsLoginEnded({
  isOwner,
  platform,
  facebookCheck,
}: {
  isOwner: boolean;
  platform: MadisonPlatform;
  /** With it, a new login alone can fail. */
  facebookCheck: FacebookCheck | undefined;
}) {
  const { step, problem, connect } = useConnectAds({ platform, from: 'accounts', onSaveEnd: () => undefined });
  const refused = useZernioWay(problem);
  return (
    <NoticeBar
      tone="warning"
      title={
        <Of logo={<PlatformTile platform={MADISON_PLATFORM_ICONS[platform]} size="sm" />}>
          {`Your ${MADISON_PLATFORM_LABELS[platform]} connection has ended. Madison can’t check these ads.`}
        </Of>
      }
      action={
        isOwner ? (
          <>
            {isValidElement(refused.way) ? (
              refused.way
            ) : refused.way ? (
              <Button asChild size="sm" variant="outline">
                <a href={refused.way.href} {...(refused.way.href.startsWith('/') ? {} : { target: '_blank', rel: 'noopener noreferrer' })}>
                  {refused.way.text}
                </a>
              </Button>
            ) : null}
            {problem?.address ? (
              <ElsewhereActions address={problem.address} onConnect={problem.retry} takesFocus />
            ) : (
              // After a login that did not open, the same login again: one that the person started here all the same stays here.
              <Button type="button" size="sm" loading={step.kind === 'opening'} onClick={problem?.retry ?? (() => void connect(true))}>
                Connect again
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      {!isOwner ? (
        <AskOwner to={facebookCheck ? ASK_FACEBOOK_CHECK[facebookCheck] : 'connect it again'} />
      ) : (
        <>
          {/* The step stays: a login that did not open changes nothing at Meta. */}
          {facebookCheck ? `${FACEBOOK_CHECK[facebookCheck]} ` : null}
          {problem ? <span role="alert">{refused.text}</span> : null}
        </>
      )}
    </NoticeBar>
  );
}

function NoRight({ isOwner, still, from }: { isOwner: boolean; still: boolean; from: ZernioConnectFrom }) {
  const queryClient = useQueryClient();
  const { waiting, problem, run } = useWait();
  const closeResult = useCloseResult();
  const close = () =>
    run(async () => {
      queryClient.setQueryData(CLOUD_KEYS_KEY, await closeRightBar());
      if (still) closeResult();
    }, 'The bar is not closed. Try again.');
  return (
    <NoticeBar
      tone="warning"
      title={still ? STILL_VIEWS : VIEWS_ONLY}
      action={
        isOwner ? (
          <>
            <ToZernio from={from} wish="allow">
              Allow changes
            </ToZernio>
            <Button type="button" size="sm" variant="ghost" loading={waiting} onClick={() => void close()}>
              Close
            </Button>
          </>
        ) : undefined
      }
    >
      {!isOwner ? <AskOwner to="allow it" /> : problem ? <span role="alert">{problem}</span> : still ? TO_ALLOW : null}
    </NoticeBar>
  );
}
