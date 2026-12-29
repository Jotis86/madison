'use client';

import type { ReactElement } from 'react';
import { usePathname } from 'next/navigation';

import { zernioConnectFromOf } from '@madison/core/madison/setup/cloud-keys-contract';
import { rightsAgain, ZERNIO_PAGES, type ZernioPage } from '@madison/core/madison/setup/connect-contract';

import { Button } from '@/components/ui/button';
import { useWait } from '@/hooks/use-wait';
import { signInErrorMessage } from '@/libs/auth/sign-in-errors';
import { startZernioLogin } from '@/libs/auth/start-zernio-login';

import { ToZernio } from '../settings/ZernioLoginField';

/** A link to the page where the person does what is missing, or the button that does it here. */
export type ZernioWay = { text: string; href: string } | ReactElement;

/**
 * The text of a refusal and its link. Settings is closed until the set-up is finished: there, the page itself has the connection with Zernio.
 * A refusal by rights has no link there: the connection works, so the page would come back as it is. `again`: the button over the ad accounts
 * that connects Zernio again, where the set-up shows one. Without it the text names no such way. A login that may only read has a button
 * here, unless `again` is that same button: another one, as "Change", asks for no right.
 */
export function useZernioWay(
  refusal: { text: string; page?: ZernioPage } | null | undefined,
  again?: string,
): { text: string; way?: ZernioWay } {
  const path = usePathname() ?? '/';
  const inSetup = path === '/setup';
  const text = refusal?.text ?? '';
  if (!refusal?.page) return { text };
  const { text: name, href } = ZERNIO_PAGES[refusal.page];
  if (refusal.page === 'allow') {
    if (inSetup && again === name) return { text };
    return {
      text,
      way: (
        <ToZernio from={zernioConnectFromOf(path)} wish="allow" variant="outline">
          {name}
        </ToZernio>
      ),
    };
  }
  if (refusal.page === 'settingsAllow') return { text, way: inSetup ? <LogInAgain /> : { text: name, href } };
  if (refusal.page === 'rights' || refusal.page === 'settingsRights') {
    if (!inSetup) return { text: `${text} ${rightsAgain()}`, way: { text: name, href } };
    return { text: again ? `${text} ${rightsAgain(again)}` : text };
  }
  return { text, way: inSetup && href.startsWith('/') ? { text: ZERNIO_PAGES.connection.text, href: '/setup' } : { text: name, href } };
}

/** The Zernio login of a self-hosted Madison again, from the set-up: it shows no row of Zernio while the login works. */
function LogInAgain() {
  const { waiting, problem, run } = useWait();
  const connect = () =>
    run(async () => {
      const failure = await startZernioLogin('setup');
      if (failure) throw new Error(signInErrorMessage(failure) ?? undefined);
      // As in useConnectZernio: busy until the person comes back with the browser's Back button.
      await new Promise((back) => window.addEventListener('pageshow', back, { once: true }));
    }, 'Madison could not open Zernio. Try again.');
  return (
    <>
      {problem ? (
        <span role="alert" className="text-sm">
          {problem}
        </span>
      ) : null}
      <Button type="button" size="sm" variant="outline" loading={waiting} onClick={() => void connect()}>
        Connect again
      </Button>
    </>
  );
}
