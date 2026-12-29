/** Names of a person's own network or computer. */
const OWN_NETWORK = /(?:^|\.)(?:localhost|localdomain|local|internal|intranet|corp|lan|home|home\.arpa|fritz\.box)$/;
/** An address of numbers. The browser writes each form of it (hexadecimal, one number) as four numbers, and a longer one in brackets. */
const NUMBERS = /^(?:\d+\.\d+\.\d+\.\d+|\[.*\])$/;

/**
 * The address of a picture or a video that a page may load and link, or null. It is a text of another party, and the browser of the person
 * asks it. So only https, with no user name or password in it, and only a public name: never a computer of the person's own network.
 */
export function mediaAddress(value: unknown): string | null {
  if (typeof value !== 'string' || !/^https:\/\/[^\s\\]+$/i.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/\.+$/, '');
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (!host.includes('.') || NUMBERS.test(host) || OWN_NETWORK.test(host)) return null;
  return url.href;
}
