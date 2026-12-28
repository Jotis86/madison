import type { MadisonPlatform } from '@madison/core/madison/config';

/**
 * The login of an ad platform that ended well in this tab a moment ago. Zernio has its ad accounts only some seconds or minutes later: for
 * that time the picker looks again by itself (follow-ad-accounts.ts), also after a reload. It holds no secret and decides nothing.
 */
export interface NewLogin {
  platform: MadisonPlatform;
  endedAt: number;
  /** The connections of this login in Zernio. Empty when Zernio did not name them. */
  connectionIds: string[];
  /** The page where the picker is open. A reload of it opens the picker again. */
  openOn: string | null;
}

const KEY = 'madison-new-ads-login';
/** The longest wait for the ad accounts of a login. In live logins the last ones came after 260 seconds. */
export const COMES_MS = 5 * 60 * 1000;

function put(login: NewLogin | null): void {
  try {
    if (login) sessionStorage.setItem(KEY, JSON.stringify(login));
    else sessionStorage.removeItem(KEY);
  } catch {
    // A browser that stores nothing: the list is read once, and "Look again" reads it again.
  }
}

function kept(): NewLogin | null {
  try {
    const login = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Partial<NewLogin> | null;
    if (!login || (login.platform !== 'google' && login.platform !== 'meta') || typeof login.endedAt !== 'number') return null;
    const age = Date.now() - login.endedAt;
    if (age < 0 || age >= COMES_MS) return null;
    return {
      platform: login.platform,
      endedAt: login.endedAt,
      connectionIds: Array.isArray(login.connectionIds) ? login.connectionIds : [],
      openOn: login.openOn ?? null,
    };
  } catch {
    return null;
  }
}

export const rememberNewLogin = (platform: MadisonPlatform, connectionIds: string[] = []): void =>
  put({ platform, endedAt: Date.now(), connectionIds, openOn: null });

/** The login of this platform whose ad accounts can still come. */
export function newLoginOf(platform: MadisonPlatform): NewLogin | null {
  const login = kept();
  return login?.platform === platform ? login : null;
}

/** An ad account of the platform is chosen, or (with no platform) the person logs out: nobody waits for the others. */
export function forgetNewLogin(platform?: MadisonPlatform): void {
  if (!platform || newLoginOf(platform)) put(null);
}

/** The picker of the platform opened on this page, or it closed. */
export function notePicker(platform: MadisonPlatform, isOpen: boolean): void {
  const login = newLoginOf(platform);
  if (login) put({ ...login, openOn: isOpen ? window.location.pathname : null });
}

/** The platform whose picker was open on this page when the page went away. */
export function pickerToOpenAgain(): MadisonPlatform | null {
  const login = kept();
  return login && login.openOn === window.location.pathname ? login.platform : null;
}
