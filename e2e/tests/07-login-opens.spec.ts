import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { type BrowserContext, devices, expect, test } from '@playwright/test';

import { fake, usual } from '../lib/fake';
import { adsRow, step } from '../lib/flow';
import { freshMadison } from '../lib/stack';
import { signedIn } from '../lib/ui';

/**
 * The first set-up on a phone, from the press on an ad platform to its login page. Each request of the page for its own data that goes on
 * is cut while the login page is asked for: the browser must still end there. The login page is a server of this file, which answers late.
 */
test.describe.configure({ mode: 'serial' });

const LOGIN_MS = 1500;
let server: Server;
let loginPage: string;
/** The browser asked for the login page. */
let asked: Promise<void>;
let wasAsked: () => void;
let cookies: Awaited<ReturnType<BrowserContext['storageState']>>['cookies'];

const isSetup = (url: URL) => url.pathname === '/setup';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  server = createServer((_, response) => {
    wasAsked();
    setTimeout(() => response.writeHead(200, { 'content-type': 'text/html' }).end('<title>Login page</title>'), LOGIN_MS);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  loginPage = `http://127.0.0.1:${(server.address() as AddressInfo).port}/login`;
  await freshMadison({ ...usual(), connections: [], adAccounts: {} });
  const page = await (await browser.newContext()).newPage();
  await signedIn(page);
  await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
  ({ cookies } = await page.context().storageState());
  await page.context().close();
});

test.beforeEach(() => {
  asked = new Promise((resolve) => (wasAsked = resolve));
});

test.afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await fake.scenario(usual());
});

for (const platform of ['Google Ads', 'Meta Ads'] as const)
  for (const { when, before = false, finished = false } of [
    { when: 'the window gets the focus just before the press', before: true },
    { when: 'the window gets the focus after the press' },
    { when: 'the window gets the focus after the press, and the set-up was finished in another one', finished: true },
  ])
    test(`${platform}: the login page opens when ${when}`, async ({ browser }) => {
      const context = await browser.newContext({ ...devices['Pixel 7'], storageState: { cookies, origins: [] } });
      const page = await context.newPage();
      await page.goto('/setup');
      const connect = adsRow(page, platform).getByRole('button', { name: `Connect ${platform}` });
      await expect(connect).toBeEnabled({ timeout: 60_000 });

      const loads: string[] = [];
      page.on('request', (request) => {
        if (request.isNavigationRequest() && isSetup(new URL(request.url()))) loads.push(request.url());
      });
      await page.route(
        (url) => isSetup(url) && url.searchParams.has('_rsc'),
        async (route) => {
          await asked;
          await new Promise((resolve) => setTimeout(resolve, 100));
          await route.abort('connectionreset').catch(() => undefined);
        },
      );
      await page.route('**/api/setup/connect', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        return route.fulfill({ response, json: { ...((await response.json()) as object), url: loginPage } });
      });
      if (finished)
        await page.route('**/api/setup', async (route) => {
          const response = await route.fetch().catch(() => null);
          // The page can be gone already.
          if (response)
            await route.fulfill({ response, json: { ...((await response.json()) as object), finished } }).catch(() => undefined);
        });

      await page.evaluate((isBefore) => {
        const focus = () => window.dispatchEvent(new Event('focus'));
        if (isBefore) focus();
        else addEventListener('click', () => setInterval(focus, 100), { capture: true, once: true });
      }, before);
      await connect.tap();
      await expect(page).toHaveURL(loginPage, { timeout: 30_000 });
      expect(loads).toEqual([]);
      await context.close();
    });
