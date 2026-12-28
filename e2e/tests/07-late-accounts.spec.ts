import { expect, test, type Page } from '@playwright/test';

import { adAccounts, type Scenario } from '../lib/fake';
import { adsRow, LOADING_ACCOUNTS, picker, step } from '../lib/flow';
import { freshMadison } from '../lib/stack';
import { expectNoSideScroll, shot, signedIn } from '../lib/ui';

// A new person connects Google Ads, and Zernio has the ad accounts of that login only later, or never. The panel looks again by itself. The
// clock is the real one, but in the tests of "never": there only the clock of the browser jumps over the five minutes.
test.describe.configure({ mode: 'serial' });

const NONE = 'Your Google Ads login has no ad account.';
const ACCOUNTS = adAccounts(35);
const SIZES = [
  { size: 'mobile', viewport: { width: 390, height: 844 } },
  { size: 'desktop', viewport: { width: 1440, height: 900 } },
] as const;

for (const { size, viewport } of SIZES) {
  test.describe(size, () => {
    /** A new Madison with no login of an ad platform, the login of Google Ads, and the way back to the open panel. */
    async function connect(page: Page, newAdAccounts: Scenario['newAdAccounts'], beforeLogin?: () => Promise<void>) {
      await freshMadison({ connections: [], adAccounts: {}, newAdAccounts, keep: true });
      await signedIn(page);
      await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
      await page.setViewportSize(viewport);
      await beforeLogin?.();
      await adsRow(page, 'Google Ads').getByRole('button', { name: 'Connect Google Ads' }).click({ timeout: 60_000 });
      const dialog = picker(page);
      await expect(dialog.getByText(LOADING_ACCOUNTS)).toBeVisible({ timeout: 60_000 });
      return dialog;
    }

    test('3 seconds: the ad accounts show by themselves, and more come while the person looks', async ({ page }) => {
      const dialog = await connect(page, [
        { afterMs: 3_000, adAccounts: ACCOUNTS.slice(5) },
        { afterMs: 25_000, adAccounts: ACCOUNTS.slice(0, 5) },
      ]);
      await expect(dialog.getByRole('option')).toHaveCount(30, { timeout: 15_000 });
      await expect(dialog.getByText(LOADING_ACCOUNTS)).toHaveCount(0);
      // A mouse that rests on a row marks it.
      await page.mouse.move(0, 0);
      const search = dialog.getByRole('combobox');
      await expect(search).toBeFocused();
      await search.fill('example');
      await search.press('ArrowDown');
      const marked = dialog.getByRole('option', { selected: true });
      await expect(marked).toContainText('Example account 7');
      const list = dialog.getByRole('listbox');
      await list.evaluate((element) => element.scrollTo(0, 500));
      const before = await list.evaluate((element) => element.scrollTop);
      expect(before).toBeGreaterThan(0);

      await expect(dialog.getByRole('option')).toHaveCount(35, { timeout: 45_000 });
      await expect(marked).toContainText('Example account 7');
      await expect(search).toHaveValue('example');
      await expect(search).toBeFocused();
      expect(await list.evaluate((element) => element.scrollTop)).toBe(before);
      await expectNoSideScroll(page);

      await dialog.getByRole('option', { name: /^Example account 3 / }).click();
      await expect(dialog).toHaveCount(0);
      await expect(adsRow(page, 'Google Ads')).toContainText('2000000002', { timeout: 60_000 });
    });

    test('60 seconds: the panel waits, also over a reload, and then shows them', async ({ page }) => {
      test.setTimeout(5 * 60_000);
      const dialog = await connect(page, [{ afterMs: 60_000, adAccounts: ACCOUNTS.slice(0, 3) }]);
      const start = Date.now();
      await expect(dialog.getByRole('button', { name: 'Connect another account' })).toBeVisible();
      // The line of a long wait is there too.
      await expect(dialog.getByText('This takes longer than usual.')).toBeVisible();
      await expectNoSideScroll(page);
      await shot(page, `while-it-looks-${size}`, { only: size });
      await page.reload();
      await expect(dialog.getByText(LOADING_ACCOUNTS)).toBeVisible({ timeout: 30_000 });
      await expect(dialog.getByText(NONE)).toHaveCount(0);
      expect(Date.now() - start, 'the reload came before the ad accounts').toBeLessThan(60_000);
      await expect(dialog.getByRole('option')).toHaveCount(3, { timeout: 90_000 });
      expect(Date.now() - start).toBeGreaterThan(50_000);
      await expect(dialog.getByRole('button', { name: 'Close' })).toBeVisible();
      await shot(page, `accounts-are-there-${size}`, { only: size });
    });

    test('never: after five minutes the panel says so, with its two buttons', async ({ page }) => {
      const dialog = await connect(page, [], () => page.clock.install());
      /** Between two reads: with a jump of the clock, a read that is on its way would end as one that took minutes. */
      const afterRead = async () => {
        const answer = await page.waitForResponse((response) => response.url().includes('/api/setup/ad-accounts?'));
        await answer.finished();
        await new Promise((resolve) => setTimeout(resolve, 500));
      };
      await afterRead();
      await page.clock.fastForward('04:00');
      // The read after the jump, with nothing in it: the panel still waits.
      await afterRead();
      await expect(dialog.getByText(LOADING_ACCOUNTS)).toBeVisible();
      await expect(dialog.getByText(NONE)).toHaveCount(0);
      await page.clock.fastForward('01:05');
      await expect(dialog.getByText(NONE)).toBeVisible({ timeout: 30_000 });
      await expect(dialog.getByText(LOADING_ACCOUNTS)).toHaveCount(0);
      await expect(dialog.getByRole('button', { name: 'Look again' })).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Connect another account' })).toBeVisible();
      await expectNoSideScroll(page);
      await shot(page, `no-ad-account-${size}`, { only: size });
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toHaveCount(0);
    });
  });
}
