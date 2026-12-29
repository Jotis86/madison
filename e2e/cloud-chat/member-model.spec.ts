import { expect, type Page, test } from '@playwright/test';

import { fakeTurnstile, type Person } from '../lib/google';
import { shot } from '../lib/ui';
import { invite, newOwner, openApp } from './people';

// The owner turns off the choice of the model for the members: a member then has the name of the workspace's model and no menu. The people
// are made up, and no other spec has them.
const OWEN: Person = { sub: 'g-owen', email: 'owen@example.org', email_verified: true, name: 'Owen Example' };
const MIRA: Person = { sub: 'g-mira', email: 'mira@example.org', email_verified: true, name: 'Mira Example' };

const box = (page: Page) => page.getByRole('region', { name: 'Chat with Madison' });
const button = (page: Page) => box(page).getByRole('button', { name: /^Model: / });

test('an owner turns off the choice of the model for the members', async ({ page, browser }) => {
  await fakeTurnstile(page.context());
  await newOwner(page, OWEN);
  const link = await invite(page, MIRA);
  const context = await browser.newContext();
  try {
    await fakeTurnstile(context);
    const member = await context.newPage();
    await openApp(member, MIRA, link);
    await member.goto('/chat');
    await button(member).click({ timeout: 60_000 });
    await member.getByRole('menuitemcheckbox', { name: 'Haiku 5.5', exact: true }).click();
    await expect(button(member)).toHaveAccessibleName('Model: Haiku 5.5');

    await page.goto('/settings');
    const choice = page.getByRole('switch', { name: 'Members can choose the model' });
    await expect(choice).toBeChecked({ timeout: 60_000 });
    await choice.click();
    await expect(choice).not.toBeChecked();
    await expect(choice).toBeEnabled();
    await shot(page, 'switch', { show: choice });
    await page.reload();
    await expect(choice).not.toBeChecked({ timeout: 60_000 });

    await member.goto('/chat');
    await expect(box(member).getByRole('group', { name: 'Model: Claude' })).toBeVisible({ timeout: 60_000 });
    await expect(button(member)).toHaveCount(0);
    await shot(member, 'member');
    const refused = await member.evaluate(async () => {
      const body = JSON.stringify({ provider: 'claude', model: 'claude-haiku-5-5' });
      return (await fetch('/api/chat/model', { method: 'PUT', headers: { 'content-type': 'application/json' }, body })).status;
    });
    expect(refused).toBe(403);
    // The owner still chooses.
    await page.goto('/chat');
    await expect(button(page)).toBeVisible({ timeout: 60_000 });
  } finally {
    await context.close();
  }
});
