import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { usual } from '../lib/fake';
import { chatRegion } from '../lib/onboarding-walk';
import { ANSWERS, KEYS } from '../lib/provider-keys';
import { seedSetupDone } from '../lib/seed';
import { freshMadison, sql } from '../lib/stack';
import { expectNoSideScroll, signedIn } from '../lib/ui';

/**
 * The model button of the chat box: a person sees what a chat runs on, and changes it there with two presses, for this chat and the next
 * new ones. The workspace's model stays. The models are the fakes, and the key of Gemini is made up.
 */
test.describe.configure({ mode: 'serial' });

const SCREENS = resolve(import.meta.dirname, '../screens');
const LOOKS = [
  { tag: 'desktop', width: 1440, height: 900 },
  { tag: 'phone-360', width: 360, height: 780 },
] as const;
let page: Page;
/** The model that Claude Code uses by default with the login of this run, as the button names it. It depends on the login. */
let usualName = '';

const button = () => chatRegion(page).getByRole('button', { name: /^Model: / });
const menu = () => page.getByRole('menu');
const row = (name: string) => menu().getByRole('menuitemcheckbox', { name, exact: true });

/** A picture in each size, light and dark. `openMenu`: opened anew in each one, as a person sees it there. */
async function shots(name: string, { openMenu = false } = {}) {
  mkdirSync(SCREENS, { recursive: true });
  for (const { tag, width, height } of LOOKS)
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(400);
      // The name is there to read, not only for a screen reader. Before the menu opens: it hides the rest of the page from the roles.
      const words = await button().evaluate((one) => one.querySelector('span.truncate')!.getBoundingClientRect().width);
      expect.soft(words, `the name of the model at ${width} px`).toBeGreaterThan(30);
      if (openMenu) {
        await button().click();
        await expect(menu()).toBeVisible();
        await page.waitForTimeout(300);
        // Every row is in the window, or a scroll away.
        const box = (await menu().boundingBox())!;
        expect.soft(box.x).toBeGreaterThanOrEqual(0);
        expect.soft(box.y).toBeGreaterThanOrEqual(0);
        expect.soft(box.x + box.width).toBeLessThanOrEqual(width);
        expect.soft(box.y + box.height).toBeLessThanOrEqual(height);
      }
      await expectNoSideScroll(page);
      await page.screenshot({ path: resolve(SCREENS, `08-chat-model-${name}--${tag}-${scheme}.png`) });
      if (openMenu) await page.keyboard.press('Escape');
    }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

async function send(text: string, answer: string, times: number) {
  await page.getByRole('textbox', { name: 'Message Madison' }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(chatRegion(page).getByText(answer)).toHaveCount(times, { timeout: 120_000 });
  await expect(page.getByRole('button', { name: 'Interrupt Madison' })).toHaveCount(0, { timeout: 60_000 });
}
/** The model that each turn of the last chat ran on, as its runtime said. */
const ranOn = () =>
  sql(
    `SELECT payload->>'model' FROM madison_chat_events WHERE type = 'session.init' AND session_id = (SELECT id FROM madison_chat_sessions ORDER BY created_at DESC LIMIT 1) ORDER BY seq`,
  )
    .split('\n')
    .filter(Boolean);

test.beforeAll(async ({ browser }) => {
  test.setTimeout(10 * 60_000);
  await freshMadison(usual());
  seedSetupDone();
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signedIn(page);
});
test.afterAll(async () => {
  await page?.context().close();
});

test('a new chat shows its model before the first message, and an owner connects another provider from there', async () => {
  test.setTimeout(5 * 60_000);
  await page.goto('/chat');
  await expect(button()).toHaveAccessibleName(/^Model: (Opus|Sonnet) [\d.]+$/, { timeout: 60_000 });
  usualName = (await button().getAttribute('aria-label'))!.replace('Model: ', '');
  await shots('new-chat-closed');
  await button().click();
  await expect(row(`Default (${usualName})`)).toHaveAttribute('aria-checked', 'true');
  await expect(menu().getByRole('group')).toHaveCount(1);
  await menu().getByRole('menuitem', { name: 'Connect another provider' }).click();
  const panel = page.getByRole('dialog', { name: 'Connect a provider' });
  await panel.getByText('Gemini', { exact: true }).click();
  await expect(panel.getByLabel('Gemini API key').locator('input')).toBeVisible();
  // The colors of the tiles change slowly.
  await page.mouse.move(700, 700);
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(SCREENS, '08-chat-model-connect--desktop-light.png') });
  await panel.locator('input#provider-key-gemini').fill(KEYS.gemini);
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel).toHaveCount(0, { timeout: 60_000 });
  await shots('new-chat-open', { openMenu: true });
  // The workspace still runs on Claude.
  await expect(button()).toHaveAccessibleName(`Model: ${usualName}`);
});

test('two presses change the model, and the next answer comes from it, also in the middle of a chat', async () => {
  test.setTimeout(5 * 60_000);
  // On the default first: the model that answers is the one that the button named before.
  await send('Good morning.', ANSWERS.claude, 1);
  const usualId = `claude-${usualName.toLowerCase().replace(/[ .]/g, '-')}`;
  await expect.poll(ranOn, { timeout: 30_000 }).toEqual([usualId]);
  await expect(button()).toHaveAccessibleName(`Model: ${usualName}`);
  await button().click();
  await row('Sonnet 5.5').click();
  await expect(button()).toHaveAccessibleName('Model: Sonnet 5.5');
  await send('Hello, Madison.', ANSWERS.claude, 2);
  await expect(button()).toHaveAccessibleName('Model: Sonnet 5.5');
  await button().click();
  await row('Haiku 5.5').click();
  await expect(button()).toHaveAccessibleName('Model: Haiku 5.5');
  await send('And once more.', ANSWERS.claude, 3);
  await expect
    .poll(() => [...new Set(ranOn())], { timeout: 30_000 })
    .toEqual([...new Set([usualId, 'claude-sonnet-5-5', 'claude-haiku-5-5'])]);
  await page.reload();
  await expect(button()).toHaveAccessibleName('Model: Haiku 5.5', { timeout: 60_000 });
  await shots('chat-closed');
});

test('a model of another provider starts a new chat, and the menu says so before the press', async () => {
  test.setTimeout(8 * 60_000);
  await button().click();
  await expect(menu().getByText('In a new chat')).toBeVisible();
  await page.keyboard.press('Escape');
  await shots('chat-open', { openMenu: true });
  await button().click();
  await row('Gemini 3.8 Flash').click();
  await expect(chatRegion(page).getByText(ANSWERS.claude)).toHaveCount(0);
  await expect(button()).toHaveAccessibleName('Model: Gemini 3.8 Flash');
  // The first message of the chat waits for Gemini to start, or says that it starts.
  await expect(async () => {
    const field = page.getByRole('textbox', { name: 'Message Madison' });
    if ((await field.innerText()).trim() === '') await field.fill('Hello, Madison, on Gemini.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(chatRegion(page).getByText(ANSWERS.gemini)).toHaveCount(1, { timeout: 60_000 });
  }).toPass({ timeout: 6 * 60_000 });
  await expect(button()).toHaveAccessibleName('Model: Gemini 3.8 Flash');
});

test('the next new chat starts with the last choice, and the workspace keeps its model', async () => {
  await page.goto('/chat');
  await expect(button()).toHaveAccessibleName('Model: Gemini 3.8 Flash', { timeout: 60_000 });
  await page.goto('/settings');
  await expect(page.getByText('Claude', { exact: true }).first()).toBeVisible({ timeout: 60_000 });
  const model = await page.evaluate(async () => (await (await fetch('/api/setup/model')).json()).model);
  expect(model.choice).toEqual({ provider: 'claude', model: null, endpointUrl: null });
  expect(model.agent.running).toBe('claude');
});
