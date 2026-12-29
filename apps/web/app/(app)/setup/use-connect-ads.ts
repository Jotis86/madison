'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import type { MadisonPlatform } from '@madison/core/madison/config';
import {
  type AdAccountChoice,
  CONNECT_RETURN_PATHS,
  type ConnectReturn,
  isReadyToChoose,
  type MissingAdAccounts,
  type ZernioPage,
} from '@madison/core/madison/setup/connect-contract';

import { toast } from '@/components/ui/sonner';
import { NoAnswerError } from '@/libs/timed-fetch';

import { MADISON_PLATFORM_LABELS } from '../platform';

import { chooseAdAccount, DoInZernioFirst, forgetAdAccount, makeUsualAlerts, startConnect, ZernioChanged } from './connect-api';
import { followAdAccounts } from './follow-ad-accounts';
import { browserInstead } from './in-app-browser';
import { loginOpens, loginOpensNoMore } from './login-opens';
import { forgetNewLogin, newLoginOf, notePicker } from './new-login';
import { rememberLogin } from './started-login';

/** What the person does or waits for on the row. */
export type ConnectStep =
  | { kind: 'idle' }
  /** The login page opens. It stays so until the page leaves. */
  | { kind: 'opening' }
  | { kind: 'saving' }
  | { kind: 'remove' }
  /** Another ad account is picked, and takes the place of the one of now once the person confirms it. */
  | { kind: 'change'; to: AdAccountChoice }
  /**
   * The picker is open. `accounts` is null while Zernio is asked, and when that failed (`problem`). `afterLogin`: it opened after a login
   * that just ended, whose ad accounts can come later.
   */
  | {
      kind: 'accounts';
      accounts: AdAccountChoice[] | null;
      problem: string | null;
      missing: MissingAdAccounts;
      afterLogin: boolean;
    };

/** A step that failed: why, and what Try again does. It stays on the row until the person does something. */
export interface RowProblem {
  text: string;
  retry: () => void;
  /** The name of the button, where it does another thing than the step that failed. */
  retryText?: string;
  /** What shows that it is over: a login of the platform, or another ad account (a save with no answer that was done). */
  overWith: 'login' | 'account' | null;
  /** The page of Zernio where the person does what is missing. The row's own button starts the login again. */
  page?: ZernioPage;
  /** No login started, because this browser is inside another app: the address to open in the real one. `retry` starts the login here. */
  address?: string;
}

/**
 * The address of the row in another browser. The set-up opens the step that the server keeps, which can be a later one, so its address names
 * the step of the row.
 */
const ROW_PAGES: Record<ConnectReturn, string> = { ...CONNECT_RETURN_PATHS, setup: `${CONNECT_RETURN_PATHS.setup}?step=connect` };

/** A toast that holds a sentence of advice is on the screen long enough to read it. */
const LONG_MS = 9 * 1000;
/** "… is chosen." says what the person just did: it goes soon, and the set-up closes it at the next step. */
const SAVED_MS = 4 * 1000;
/** The browser has the address of the login page, and this page is still here after so long: it did not open. */
const LEAVES_MS = 30 * 1000;

const reasonOf = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.');

/** Keeps the row and its page in view; what it answers lets go. */
export type HoldPage = () => () => void;

/**
 * The steps to the ad account that Madison works on: choose one that the Zernio key reaches, connect a new login in Zernio's own
 * page (which sends the person back to `from`), or stop the work on it. `onSaveEnd` runs after each save, also after one that failed.
 */
export function useConnectAds({
  platform,
  from,
  onSaveEnd,
  holdPage,
  hasLogin = false,
}: {
  platform: MadisonPlatform;
  from: ConnectReturn;
  onSaveEnd: (saved: boolean) => void;
  holdPage?: HoldPage;
  /** The platform has a login, or can have one: a refused login is then only the new one. */
  hasLogin?: boolean;
}) {
  const [step, setStep] = useState<ConnectStep>({ kind: 'idle' });
  const [problem, setProblem] = useState<RowProblem | null>(null);
  // From a save until it has its answer: the new account is in madison.yaml before the save has its answer, so the page can look
  // complete too early.
  const [holds, setHolds] = useState(false);
  if (holds && step.kind === 'idle') setHolds(false);
  useEffect(() => (holds ? holdPage?.() : undefined), [holds, holdPage]);

  /** From the press until the login could not open: a second press, before the button is off, starts no second login. */
  const starts = useRef(false);
  // The page comes back from the browser's cache when the person presses Back from the login: it must not still say that it opens it.
  useEffect(() => {
    const back = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      starts.current = false;
      loginOpensNoMore(platform);
      setStep((now) => (now.kind === 'opening' ? { kind: 'idle' } : now));
    };
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, [platform]);

  const label = MADISON_PLATFORM_LABELS[platform];
  /** The number of the last look at the list of ad accounts. */
  const looks = useRef(0);
  // Closed, an account chosen, another login, or the row is gone: nothing looks any more.
  const picks = step.kind === 'accounts';
  useEffect(() => {
    if (!picks) return undefined;
    return () => {
      looks.current += 1;
      notePicker(platform, false);
    };
  }, [picks, platform]);

  /**
   * Opens Zernio's login page in this tab. `again`: a new sign-in for the ad account that is chosen already. In the browser inside another
   * app it only says where to open Madison, unless the person asks for the login `here`.
   */
  const connect = async (again = false, here = false) => {
    if (starts.current) return;
    const browser = here ? null : browserInstead(window.navigator.userAgent);
    if (browser) {
      setStep({ kind: 'idle' });
      setProblem({
        text: `Open Madison in ${browser} to connect ${label}.`,
        address: new URL(ROW_PAGES[from], window.location.origin).href,
        retry: () => void connect(again, true),
        overWith: 'login',
      });
      return;
    }
    starts.current = true;
    loginOpens(platform);
    setProblem(null);
    setStep({ kind: 'opening' });
    try {
      const { url, state } = await startConnect(platform, from, again || hasLogin);
      rememberLogin({ state, platform, again, hasLogin });
      loginOpens(platform, LEAVES_MS);
      window.location.assign(url);
    } catch (error) {
      starts.current = false;
      loginOpensNoMore(platform);
      setStep({ kind: 'idle' });
      const page = error instanceof DoInZernioFirst ? error.page : undefined;
      setProblem({ text: reasonOf(error), retry: () => void connect(again, here), overWith: 'login', page });
      return;
    }
    setLeaving({ again, here });
  };
  const [leaving, setLeaving] = useState<{ again: boolean; here: boolean } | null>(null);
  const opening = step.kind === 'opening';
  if (leaving && !opening) setLeaving(null);
  const connectNow = useRef(connect);
  useEffect(() => {
    connectNow.current = connect;
  });
  useEffect(() => {
    if (!leaving) return undefined;
    const timer = setTimeout(() => {
      starts.current = false;
      setStep({ kind: 'idle' });
      setProblem({
        text: `The ${label} login did not open. Try again.`,
        retry: () => void connectNow.current(leaving.again, leaving.here),
        overWith: 'login',
      });
    }, LEAVES_MS);
    return () => clearTimeout(timer);
  }, [leaving, label]);

  const save = async (work: () => Promise<{ agentKnows: boolean }>, said: string) => {
    setHolds(true);
    setProblem(null);
    setStep({ kind: 'saving' });
    let saved = false;
    try {
      const { agentKnows } = await work();
      saved = true;
      if (agentKnows) toast.success(said, { duration: SAVED_MS });
      else
        toast.warning(
          `${said} But Madison could not change the table of ad accounts in your company notes, where its agent reads them. Change it there by hand.`,
          { duration: LONG_MS },
        );
    } catch (error) {
      setProblem({
        text: reasonOf(error),
        ...(error instanceof ZernioChanged
          ? { retry: () => void showAccounts(), retryText: 'Load again' }
          : { retry: () => void save(work, said) }),
        overWith: error instanceof NoAnswerError ? 'account' : null,
      });
    } finally {
      setStep({ kind: 'idle' });
      onSaveEnd(saved);
    }
  };

  const choose = (account: AdAccountChoice) =>
    save(
      async () => {
        const saved = await chooseAdAccount(platform, account);
        // Only now: after a save that failed, the other ad accounts of the login can still come.
        forgetNewLogin(platform);
        return saved;
      },
      `${label}: ${account.name ?? account.customerId} is chosen.`,
    );

  /**
   * The picker opens at once, with its list loading; a failed read says so in the picker. After a login that just ended, the list is read
   * again until its ad accounts are there. `same`: the ad account that is chosen with no
   * question once the list has it.
   */
  const showAccounts = async (same?: () => string | null) => {
    // Only the last look counts: a slow answer of an earlier look, after the person cancelled and opened the picker again, is dropped.
    const look = ++looks.current;
    const isOn = () => look === looks.current;
    const login = newLoginOf(platform);
    const afterLogin = login !== null;
    setProblem(null);
    setStep({ kind: 'accounts', accounts: null, problem: null, missing: null, afterLogin });
    notePicker(platform, true);
    const show = (accounts: AdAccountChoice[] | null, failed: string | null, missing: MissingAdAccounts = null) => {
      if (!isOn()) return;
      const wanted = same?.() ?? null;
      const found = accounts?.filter((one) => one.customerId === wanted && isReadyToChoose(one)) ?? [];
      if (found.length > 0) {
        looks.current++;
        // The connection of the settings itself can be back: then nothing is left to choose.
        if (found.some(({ inUse }) => inUse)) {
          forgetNewLogin(platform);
          setStep({ kind: 'idle' });
        } else void choose(found[0]);
        return;
      }
      setStep((now) => (now.kind === 'accounts' ? { kind: 'accounts', accounts, problem: failed, missing, afterLogin } : now));
    };
    try {
      await followAdAccounts({ platform, login, isOn, show: (accounts, missing) => show(accounts, null, missing) });
    } catch (error) {
      if (!(error instanceof DoInZernioFirst)) return show(null, reasonOf(error));
      // No list will come before the person did something elsewhere: the row says it, with the button to that page.
      if (!isOn()) return;
      setStep({ kind: 'idle' });
      setProblem({ text: error.message, retry: () => void showAccounts(), overWith: null, page: error.page });
    }
  };

  return {
    step,
    problem,
    endProblem: useCallback((seen: 'login' | 'account') => setProblem((now) => (now?.overWith === seen ? null : now)), []),
    cancel: () => {
      looks.current++;
      setStep({ kind: 'idle' });
    },
    showAccounts,
    connect,
    choose,
    makeUsual: (account: Pick<AdAccountChoice, 'connectionId' | 'customerId'>) =>
      save(() => makeUsualAlerts(platform, account), `${label}: Madison makes the usual alerts now.`),
    askChange: (to: AdAccountChoice) => setStep({ kind: 'change', to }),
    askRemove: () => setStep({ kind: 'remove' }),
    forget: () => save(() => forgetAdAccount(platform), `${label}: the ad account is removed.`),
  };
}
