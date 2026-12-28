import { expect, it } from 'vitest';

import { overHttp } from './https';

const OWN = 'https://app.example';
/** A request as Cloudflare gives it to the Worker: its own headers beside those of the browser. `proto`: null for no such header. */
const ask = (address: string, { proto, method = 'GET' }: { proto: string | null; method?: string }) => {
  const headers = new Headers({ host: new URL(address).host, 'cf-ray': '230b030023ae2822-SJC', 'cf-connecting-ip': '198.51.100.7' });
  headers.set('cf-visitor', JSON.stringify({ scheme: new URL(address).protocol.slice(0, -1) }));
  if (proto !== null) headers.set('x-forwarded-proto', proto);
  return new Request(address, { method, headers });
};
const locationOf = (answer: Response | null) => answer && [answer.status, answer.headers.get('location')];

it.each([
  '/',
  '/chat?ask=a%20b&x=1&x=2',
  '/join?invite=abc&next=%2Frules%3Fa%3D1',
  '//other.example/x?y=https://other.example',
  '/%2e%2e/a%2Fb?',
])('sends a page that was opened over http to the same page over https: %s', (page) => {
  for (const method of ['GET', 'HEAD']) {
    const answer = overHttp(ask(`http://app.example${page}`, { proto: 'http', method }), OWN);
    const { pathname, search } = new URL(`http://app.example${page}`);
    expect(locationOf(answer)).toEqual([301, `https://app.example${pathname}${search}`]);
    // The browser follows it once: the next request is over https.
    expect(overHttp(ask(answer!.headers.get('location')!, { proto: 'https', method }), OWN)).toBeNull();
  }
});

it('leaves the request as it is when one sign alone says http, or the header is not one clear word', () => {
  expect(overHttp(ask('https://app.example/', { proto: 'https' }), OWN)).toBeNull();
  expect(overHttp(ask('https://app.example/', { proto: 'http' }), OWN)).toBeNull();
  for (const proto of ['https', null, '', 'http, https', 'https, http', 'http, http', 'HTTP', 'ftp'])
    expect(overHttp(ask('http://app.example/', { proto }), OWN), String(proto)).toBeNull();
});

it('refuses what changes something over http, and sends it nowhere', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const answer = overHttp(ask('http://app.example/api/rules', { proto: 'http', method }), OWN);
    expect(locationOf(answer), method).toEqual([403, null]);
    expect(await answer!.text()).toBe('Use https.\n');
  }
});

it('is for the hosted address only', () => {
  const http = { proto: 'http' };
  for (const host of [
    'localhost:3000',
    '127.0.0.1:3100',
    'other.example',
    'x.app.example',
    'app.example.other.example',
    'preview-app.example',
  ])
    expect(overHttp(ask(`http://${host}/`, http), OWN), host).toBeNull();
  // Madison's own address is http, is not there, or cannot be read.
  expect(overHttp(ask('http://127.0.0.1:3100/', http), 'http://127.0.0.1:3100')).toBeNull();
  expect(overHttp(ask('http://app.example/', http), 'http://app.example')).toBeNull();
  for (const own of [undefined, '', 'app.example']) expect(overHttp(ask('http://app.example/', http), own)).toBeNull();
  // Another port of the same host goes to the one address.
  expect(locationOf(overHttp(ask('http://app.example:8080/chat', http), OWN))).toEqual([301, 'https://app.example/chat']);
});
