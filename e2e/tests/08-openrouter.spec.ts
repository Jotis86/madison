import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { usual } from '../lib/fake';
import { keepEnv } from '../lib/onboarding';
import { chatRegion, providerPanel } from '../lib/onboarding-walk';
import { seedSetupDone } from '../lib/seed';
import { compose, freshMadison, ROOT, waitHealthy } from '../lib/stack';
import { expectNoSideScroll, signedIn, textOf } from '../lib/ui';

/**
 * OpenRouter in a self-hosted Madison, as its owner lives it: nothing of it before the switch of `.env`; then the sign-in, the tool test of
 * the model, a chat, a model that can only read, and each error with its own way on. OpenRouter is a fake (.github/fake-model/openrouter.mjs),
 * and Codex is the real one of the image.
 */
test.describe.configure({ mode: 'serial' });

const SCREENS = resolve(import.meta.dirname, '../screens');
const LOOKS = [
  { tag: 'desktop', width: 1440, height: 900 },
  { tag: 'phone-360', width: 360, height: 780 },
] as const;
/** In parts, so that the secret scan does not take a made-up key for a real one. */
const keyOf = (what: string) => ['sk', 'or', 'v1', what, 'of-the-browser-suite-0123456789'].join('-');
/** The start of each model of the fake takes a real Codex, and the test of a model some turns of it. */
const TEST_MS = 240_000;

let page: Page;
let restoreEnv: () => void = () => {};
let shots = 0;

/** A picture in both sizes, light and dark. */
async function shot(name: string): Promise<void> {
  mkdirSync(SCREENS, { recursive: true });
  const number = String(++shots).padStart(2, '0');
  for (const { tag, width, height } of LOOKS)
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(400);
      await expectNoSideScroll(page);
      await page.screenshot({ path: resolve(SCREENS, `08-openrouter-${number}-${name}--${tag}-${scheme}.png`) });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

const panel = () => providerPanel(page);
const tile = (name: string) => panel().getByRole('radio', { name, exact: true });

/** Opens the panel of the model in Settings. It is open by itself while a key is missing. */
async function openModel(): Promise<void> {
  await page.goto('/settings');
  await expect(async () => {
    if (!(await panel().isVisible())) await page.getByRole('button', { name: 'Change the model' }).click({ timeout: 2_000 });
    await expect(panel()).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
}

/** Takes a model by its id, as a person does with one that the list does not have. */
async function takeModel(id: string): Promise<void> {
  await panel().getByRole('combobox', { name: 'Model' }).click();
  await page.getByRole('option', { name: 'Other model…' }).click();
  await panel().getByLabel('Model id').fill(id);
  await panel().getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel().getByLabel('Model id')).toHaveCount(0, { timeout: 30_000 });
}

/** Removes the key of OpenRouter, and saves another one in its field. */
async function useKey(key: string): Promise<void> {
  const answer = await page.evaluate(async () => (await fetch('/api/setup/model/keys/openrouter', { method: 'DELETE' })).status);
  expect(answer).toBe(200);
  await openModel();
  await page.getByRole('button', { name: 'Use an OpenRouter API key' }).first().click();
  const field = page.locator('input#provider-key-openrouter').first();
  await field.fill(key);
  await field.locator('xpath=ancestor::form[1]').getByRole('button', { name: 'Save', exact: true }).click();
}

async function ask(text: string, answer: string | RegExp): Promise<void> {
  await page.goto('/chat');
  await expect(chatRegion(page)).toBeVisible({ timeout: 60_000 });
  await page.getByRole('textbox', { name: 'Message Madison' }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(chatRegion(page).getByText(answer).first()).toBeVisible({ timeout: 180_000 });
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  restoreEnv = keepEnv();
  await freshMadison(usual());
  seedSetupDone();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // The browser finds the fake on this computer, under the name that the containers use and under OpenRouter's own.
  await context.route(/^(http:\/\/fake-openrouter:4030|https:\/\/openrouter\.ai)\//, async (route) => {
    const { pathname, search } = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: `http://127.0.0.1:4030${pathname}${search}` }) });
  });
  page = await context.newPage();
  await signedIn(page);
});
test.afterAll(async () => {
  test.setTimeout(6 * 60_000);
  await page?.context().close();
  restoreEnv();
  waitHealthy();
});

test('without the switch there is no trace of OpenRouter', async () => {
  await openModel();
  await expect(panel().getByRole('radio')).toHaveCount(3);
  expect(await textOf(page)).not.toMatch(/openrouter/i);
  const answers = await page.evaluate(async () => {
    const post = (path: string, body: object) => fetch(path, { method: 'POST', body: JSON.stringify(body) });
    const status = await fetch('/api/setup/model');
    return {
      status: await status.text(),
      codes: [
        (await post('/api/setup/model/openrouter/sign-in', { page: '/settings' })).status,
        (await post('/api/setup/model/openrouter', { action: 'test', model: 'z-ai/glm-5.4' })).status,
        (await fetch('/api/setup/model/openrouter/sign-in/made-up?code=c')).status,
      ],
    };
  });
  expect(answers.codes).toEqual([404, 404, 404]);
  expect(answers.status).not.toMatch(/openrouter/i);
});

test('with the switch on, the owner signs in at OpenRouter; Deny leads back to the same place', async () => {
  test.setTimeout(8 * 60_000);
  const file = join(ROOT, '.env');
  writeFileSync(file, `${readFileSync(file, 'utf8')}MADISON_OPENROUTER=true\n`);
  waitHealthy();
  await openModel();
  await expect(tile('OpenRouter')).toBeEnabled({ timeout: 60_000 });
  await expect(panel().getByRole('radio')).toHaveCount(4);
  await shot('tiles');
  await tile('OpenRouter').click();
  const signIn = page.getByRole('button', { name: 'Sign in with OpenRouter' });
  await expect(signIn).toBeVisible({ timeout: 30_000 });
  await shot('sign-in');

  await signIn.click();
  await expect(page.getByRole('heading', { name: 'Fake OpenRouter' })).toBeVisible({ timeout: 30_000 });
  const asked = new URL(page.url()).searchParams;
  expect(new URL(asked.get('callback_url')!).host).toBe('localhost:3000');
  expect(asked.get('code_challenge_method')).toBe('S256');
  expect(asked.get('limit')).toBe('25');
  await page.getByRole('link', { name: 'Deny' }).click();
  await expect(page).toHaveURL(/\/settings$/, { timeout: 60_000 });
  await expect(page.locator('[data-sonner-toast]').first()).toBeVisible();
  await shot('denied');

  await openModel();
  await page.getByRole('button', { name: 'Sign in with OpenRouter' }).click();
  await page.getByRole('link', { name: 'Authorize' }).click();
  await expect(page.getByText('OpenRouter is connected.')).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/settings$/);
});

test('the model takes its test, and then runs the chats', async () => {
  test.setTimeout(8 * 60_000);
  await openModel();
  await expect(panel().getByText('Ready', { exact: true })).toBeVisible({ timeout: TEST_MS });
  await shot('ready');
  await ask('Hello, Madison, on OpenRouter.', 'Hello from z-ai/glm-5.4.');
  await expect(chatRegion(page).getByRole('button', { name: 'Model: GLM 5.4' })).toBeVisible();
  await shot('chat');
  await chatRegion(page).getByRole('button', { name: 'Model: GLM 5.4' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: resolve(SCREENS, '08-openrouter-chat-models.png') });
  await page.keyboard.press('Escape');
});

test('a model that does not pass can read only, when the owner says so', async () => {
  test.setTimeout(8 * 60_000);
  await openModel();
  await takeModel('test/fails-change');
  await expect(panel().getByText(/cannot change ads: it did not pass the test/)).toBeVisible({ timeout: TEST_MS });
  await shot('did-not-pass');
  await panel().getByRole('button', { name: 'Use it to read only' }).click();
  await expect(panel().getByText(/It reads and answers, but it cannot change ads/)).toBeVisible({ timeout: 60_000 });
  await shot('read-only');
  await ask('Hello, Madison, read only.', 'Hello from test/fails-change.');
});

test('each error of OpenRouter has its own words and its own way on', async () => {
  test.setTimeout(12 * 60_000);
  // A key that OpenRouter does not know is not saved.
  await useKey(keyOf('wrong'));
  await expect(page.getByText('OpenRouter does not accept this key. Check it, and paste it again.').first()).toBeVisible({
    timeout: 60_000,
  });
  await shot('key-refused');

  // No credit: the page of OpenRouter that sells it opens in a tab, and the test runs again after it.
  await useKey(keyOf('empty'));
  await openModel();
  await takeModel('moonshotai/kimi-k3.2-flash');
  const credit = panel().getByRole('link', { name: 'Add credit' });
  await expect(credit).toBeVisible({ timeout: TEST_MS });
  await shot('no-credit');
  const [shop] = await Promise.all([page.context().waitForEvent('page'), credit.click()]);
  await expect(shop.getByText('You have credit now.')).toBeVisible({ timeout: 30_000 });
  await shop.close();
  await page.bringToFront();
  // A headless browser does not hide a page behind a tab, so the return is said by hand.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(panel().getByText('Ready', { exact: true })).toBeVisible({ timeout: TEST_MS });

  // The limit of the key is used up: in the test, and in a chat.
  await useKey(keyOf('limit'));
  await openModel();
  await takeModel('qwen/qwen4-max');
  await expect(panel().getByRole('link', { name: 'Open the key' })).toBeVisible({ timeout: TEST_MS });
  await shot('limit');
  await ask('Hello, Madison, over the limit.', /reached its limit/);
  await expect(chatRegion(page).getByRole('link', { name: 'Open the key' })).toBeVisible();
  await shot('limit-in-the-chat');

  // No key is in a log.
  const logs = compose('logs', '--no-color', 'web', 'agent');
  expect(logs).not.toMatch(/sk-or-v1-(?:wrong|empty|limit|fake)/);
});
