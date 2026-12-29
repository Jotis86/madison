import type { MadisonPlatform } from '@madison/core/madison/config';

/** The platforms whose login opens, each with the timer that ends it. Not the state of a row: the row can go while the browser is on its way. */
const opens = new Map<MadisonPlatform, ReturnType<typeof setTimeout> | undefined>();
/** The refresh that waits. One is enough: each of them asks for the whole page. */
let waits: (() => void) | null = null;

/** From the press. `forMs`: the browser has the address of the login page, and leaves in this time or not at all. */
export function loginOpens(platform: MadisonPlatform, forMs?: number): void {
  clearTimeout(opens.get(platform));
  opens.set(platform, forMs === undefined ? undefined : setTimeout(() => loginOpensNoMore(platform), forMs));
}
/** The login could not open, or the person is back from it. After the last one the refresh that waits is made. */
export function loginOpensNoMore(platform: MadisonPlatform): void {
  clearTimeout(opens.get(platform));
  opens.delete(platform);
  if (someLoginOpens()) return;
  const refresh = waits;
  waits = null;
  refresh?.();
}
/** Then the page starts no refresh of the router: one that is cut loads the page again, and the browser drops the login page. */
export const someLoginOpens = (): boolean => opens.size > 0;
/** Now, or once no login opens any more. */
export function refreshAfterLogin(refresh: () => void): void {
  if (someLoginOpens()) waits = refresh;
  else refresh();
}
