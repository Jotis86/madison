import { expect, test } from '@playwright/test';

import { callTool, TURN_FAILED } from '../cloud-chat/chat';
import { usual } from '../lib/fake';
import { adsRow, chooseAdAccount, finishSetup } from '../lib/flow';
import { askAboutAlert } from '../lib/ask-madison';
import { seedMonitoring } from '../lib/seed';
import { freshMadison, waitHealthy } from '../lib/stack';
import { shot, signedIn, signInWith } from '../lib/ui';

/**
 * "Ask Madison" on an alert of Monitoring: the chat opens with the alert's reference, the person asks why, and Madison reads that alert
 * from the app before she answers. The fake model calls the tool that the note under the message names, and says what it answered.
 */
test('a person asks about an alert, and Madison reads that alert', async ({ page }) => {
  waitHealthy();
  await freshMadison(usual());
  await signInWith(page);
  await expect(page.getByRole('button', { name: /Choose ad account/ }).first()).toBeVisible({ timeout: 60_000 });
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(adsRow(page, 'Google Ads')).toContainText('1234567890', { timeout: 60_000 });
  await finishSetup(page);
  seedMonitoring();
  await askAboutAlert(page);
  await shot(page, 'ask-madison-alert');
});

/** A person asks for a routine in the chat and allows it: the list beside the chat has it at once. */
test('a routine that Madison makes in the chat shows in the open list, without a reload', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  const routine = {
    name: 'Weekly cost per sale',
    prompt: 'Report the cost per sale of each campaign.',
    schedule: { every: 'week', weekdays: [1], hour: 8, timeZone: 'Europe/Madrid' },
  };
  await signedIn(page);
  await page.goto('/chat');
  const list = page.getByRole('region', { name: 'Routines' });
  await expect(list.getByText('No routines yet.')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('textbox', { name: 'Message Madison' }).fill(callTool('mcp__madison__create_routine', routine));
  await page.getByRole('button', { name: 'Send' }).click();
  const chat = page.getByRole('region', { name: 'Chat with Madison' });
  const allow = chat.getByRole('button', { name: 'Allow', exact: true });
  await expect(allow.or(chat.getByText(TURN_FAILED)).first()).toBeVisible({ timeout: 150_000 });
  await expect(list.getByText('No routines yet.')).toBeVisible();
  // The list asks by itself each minute. Right after such a look the next one is a minute away, so it cannot be what shows the routine.
  await page.waitForResponse((response) => new URL(response.url()).pathname === '/api/chat/routines', { timeout: 90_000 });
  await allow.click();
  await expect(list.getByText(routine.name)).toBeVisible({ timeout: 20_000 });
  // No `shot`: it refuses a page with the owner's internal id, and the fake model says the whole answer of the tool, which has it.
});
