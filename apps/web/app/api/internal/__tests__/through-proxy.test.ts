import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The internal routes are for the programs of the same install. In somebody's own install a request that came through a proxy gets a
 * 403 from each of them, before its secret is looked at. The list comes from the folder, so a new route is here from its first day.
 */

vi.setConfig({ testTimeout: 30_000 });
vi.mock('@madison/core/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
const h = vi.hoisted(() => ({ asked: 0 }));
vi.mock('@/libs/api/bearer', async (original) => {
  const { requireBearerSecret } = await original<typeof import('@/libs/api/bearer')>();
  return {
    requireBearerSecret: (...args: Parameters<typeof requireBearerSecret>) => {
      h.asked += 1;
      requireBearerSecret(...args);
    },
  };
});

const ROUTES = [
  'madison/agent-actions/route.ts',
  'madison/agent-events/route.ts',
  'madison/agent-result/route.ts',
  'madison/anthropic-key/route.ts',
  'madison/jobs/[kind]/input/route.ts',
  'madison/mcp-servers/route.ts',
  'madison/model-choice/route.ts',
  'madison/provider-key/[name]/route.ts',
  'madison/purge-deleted-chats/route.ts',
  'madison/zernio-key/route.ts',
  'setup/earlier-data/route.ts',
];
const FOLDER = join(__dirname, '..');
const files = readdirSync(FOLDER, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split(sep).join('/'))
  .filter((file) => /(^|\/)route\.[jt]sx?$/.test(file))
  .sort();

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
type Route = Partial<Record<(typeof METHODS)[number], (request: Request, context: unknown) => Promise<Response>>>;
const params = Promise.resolve({ kind: 'daily-review', name: 'openai' });

async function answers(file: string, headers: Record<string, string>) {
  const route = (await import(join(FOLDER, file))) as Route;
  const methods = METHODS.filter((method) => method in route);
  expect(methods.length).toBeGreaterThan(0);
  h.asked = 0;
  const statuses = await Promise.all(
    methods.map(async (method) => {
      const request = new NextRequest(`http://web:3000/api/internal/${file.replace(/\/route\.[jt]sx?$/, '')}`, {
        method,
        headers: { authorization: 'Bearer made-up', ...headers },
        ...(method === 'GET' || method === 'HEAD' ? {} : { body: '{}' }),
      });
      return (await route[method]!(request, { params })).status;
    }),
  );
  return { statuses: [...new Set(statuses)], asked: h.asked, methods: methods.length };
}

/** What Next writes on a request that no proxy passed on. */
const filled = (host: string, sender: string) => ({
  host,
  'x-forwarded-host': host,
  'x-forwarded-port': '3000',
  'x-forwarded-proto': 'http',
  'x-forwarded-for': sender,
});
const CALLERS = {
  'no header of a proxy at all': {},
  'the agent service in the next container': filled('web:3000', '::ffff:172.18.0.5'),
  'the agent service without Docker, or setup': filled('127.0.0.1:3000', '127.0.0.1'),
  'setup, through the port of the container': filled('127.0.0.1:3100', '::ffff:172.18.0.1'),
};
const SIGNS: Record<string, Record<string, string>> = {
  https: { 'x-forwarded-proto': 'https' },
  'a name of the visitor': { 'tailscale-user-login': 'ana@example.com' },
  'a sender in 100.64.0.0/10': { 'x-forwarded-for': '100.64.0.1' },
  'the same, as IPv4 in IPv6': { 'x-forwarded-for': '::ffff:100.64.0.1' },
  'a sender in fd7a:115c:a1e0::/48': { 'x-forwarded-for': 'fd7a:115c:a1e0::1' },
};
const install = (auth: string) => {
  vi.stubEnv('MADISON_AUTH', auth);
  vi.stubEnv('MADISON_MODE', '');
};
afterEach(() => vi.unstubAllEnvs());

it('names every internal route, and each one has the shared step', () => {
  expect(files).toEqual(ROUTES);
  for (const file of files) expect(readFileSync(join(FOLDER, file), 'utf8')).toMatch(/withServiceErrors\(/);
});

describe.each(files)('%s', (file) => {
  it.each(Object.entries(CALLERS))('asks %s for its secret', async (_name, headers) => {
    install('local');
    const { statuses, asked, methods } = await answers(file, headers);
    expect([statuses, asked]).toEqual([[401], methods]);
  });

  it.each(Object.entries(SIGNS))('refuses %s, whatever address the request names', async (_name, sign) => {
    install('local');
    for (const host of ['web:3000', '127.0.0.1:3000', 'madison.example.com', 'made-up.example'])
      expect(await answers(file, { ...filled(host, '127.0.0.1'), ...sign })).toMatchObject({ statuses: [403], asked: 0 });
  });

  it('answers a hosted Madison by https as before', async () => {
    const byHttps = { ...filled('madison.example.com', '203.0.113.9'), 'x-forwarded-proto': 'https' };
    install('');
    const { statuses, asked, methods } = await answers(file, byHttps);
    expect([statuses, asked]).toEqual([[401], methods]);
  });
});
