/**
 * The answer to a request that came over http to the hosted address, or null for every other request. `own` is the app's address
 * (`BETTER_AUTH_URL`): only the host of an https address counts, so a local server, a test and every other host are left as they are.
 *
 * Two signs must say http. Cloudflare documents the header: `X-Forwarded-Proto` is the protocol that the client used, and a value that the
 * client sent is written over (developers.cloudflare.com/fundamentals/reference/http-headers). It does not document which scheme
 * `request.url` has in a Worker for such a request. So with one sign alone nothing happens: a person on https is never sent on again.
 */
export function overHttp(request: Request, own: string | undefined): Response | null {
  if (!own || !URL.canParse(own)) return null;
  const { protocol, hostname, origin } = new URL(own);
  const url = new URL(request.url);
  if (protocol !== 'https:' || url.hostname !== hostname) return null;
  if (url.protocol !== 'http:' || request.headers.get('x-forwarded-proto') !== 'http') return null;
  if (request.method === 'GET' || request.method === 'HEAD')
    return new Response(null, { status: 301, headers: { Location: `${origin}${url.pathname}${url.search}` } });
  // Its body came over http already: the program that sent it must change its address.
  return new Response('Use https.\n', {
    status: 403,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
