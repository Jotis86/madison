import { expect, test, type Page } from '@playwright/test';

import { fake, GOOGLE_CONNECTION, usual } from '../lib/fake';
import { adsRow, chooseAdAccount, finishSetup, step } from '../lib/flow';
import { keepEnv, withEarlierDataToken } from '../lib/onboarding';
import { freshMadison, waitHealthy } from '../lib/stack';
import { signInWith } from '../lib/ui';

/**
 * The rules in Zernio in the window of "Start fresh": the ones that change ads without asking are turned off before the data goes, and
 * nothing goes while one of them can be on. The test asks for the choice as `scripts/setup --web` does, and deletes nothing itself
 * (08-install-in-browser.spec.ts has the delete).
 */
test.describe.configure({ mode: 'serial', timeout: 10 * 60_000 });

const CUSTOMER = '1234567890';
const CHANGE = { id: 'change', type: 'ads.set_status', status: 'paused' };
const ASK = { id: 'ask', type: 'approval.request', expiresIn: '1d', approvers: ['owner@example.com'] };
const rule = (letter: string, name: string, steps: object[]) => ({
  id: letter.repeat(24),
  name,
  version: 'v1',
  status: 'active',
  lastCheckAt: null,
  trigger: { type: 'schedule', every: '1h' },
  subjects: { each: 'campaign', adAccounts: [{ accountId: GOOGLE_CONNECTION, adAccountId: CUSTOMER }] },
  conditions: { all: [{ metric: 'cpc', window: 'last_7d', op: '>', value: 3 }] },
  steps,
});
const NIGHT = 'Example Brand: night stop';
const COSTLY = 'Example Brand: costly clicks';
const ASKS = 'Example Brand: asks first';

let page: Page;
let restoreEnv: () => void = () => {};
let asking: NodeJS.Timeout | undefined;
/** The choice that the page has for setup now. Each question also says that setup waits. */
let choiceNow: () => Promise<unknown> = async () => undefined;

const earlier = () => page.getByRole('group', { name: 'Earlier data' });
const modal = () => page.getByRole('dialog', { name: 'Delete the earlier data?' });
const go = () => modal().getByRole('button', { name: 'Delete', exact: true });
const turnOff = () => modal().getByRole('radio', { name: 'Turn them off in Zernio too' });
const keep = () => modal().getByRole('radio', { name: 'Keep them running' });
/** The names of our rules that are on in Zernio. */
const on = async () =>
  (await fake.automations())
    .filter(({ name, status }) => [NIGHT, COSTLY, ASKS].includes(String(name)) && status === 'active')
    .map(({ name }) => name);

async function openWindow(): Promise<void> {
  await expect(earlier()).toContainText('kept it', { timeout: 60_000 });
  await earlier().getByRole('button', { name: 'Start fresh' }).click();
  await expect(modal()).toBeVisible();
  await modal().getByLabel('Type delete to confirm').fill('delete');
}

test.beforeAll(async ({ browser }) => {
  // The containers start again twice here: more than the time of a hook.
  test.setTimeout(10 * 60_000);
  restoreEnv = keepEnv();
  await freshMadison(usual());
  page = await (await browser.newContext()).newPage();
  await signInWith(page);
  await expect(step(page, 2)).toBeVisible({ timeout: 60_000 });
  await chooseAdAccount(page, 'Google Ads', /Example Shop/);
  await expect(adsRow(page, 'Google Ads')).toContainText(CUSTOMER, { timeout: 60_000 });
  await finishSetup(page);
  const token = withEarlierDataToken();
  waitHealthy();
  const site = new URL(page.url()).origin;
  choiceNow = async () => {
    const answer = await fetch(`${site}/api/internal/setup/earlier-data`, { headers: { authorization: `Bearer ${token}` } });
    expect(answer.status).toBe(200);
    return ((await answer.json()) as { choice: unknown }).choice;
  };
  expect(await choiceNow()).toBeNull();
  // One question that fails is asked again 2 seconds later, as setup does.
  asking = setInterval(() => void choiceNow().catch(() => {}), 2_000);
  await fake.scenario({ userRules: [rule('a', NIGHT, [CHANGE]), rule('b', COSTLY, [CHANGE]), rule('c', ASKS, [ASK, CHANGE])] });
});

test.afterAll(async () => {
  test.setTimeout(6 * 60_000);
  clearInterval(asking);
  await page?.context().close();
  restoreEnv();
  waitHealthy();
});

test('a rule that stays on is named, and nothing is deleted', async () => {
  await page.goto('/');
  await openWindow();
  await expect(modal()).toContainText('2 rules change your ads without asking. They run in Zernio, also without Madison.', {
    timeout: 60_000,
  });
  await expect(turnOff()).toBeChecked();
  await fake.scenario({ refuseNextWrite: { message: 'made-up words of Zernio' } });
  await go().click();
  const alert = modal().getByRole('alert');
  await expect(alert).toContainText('Nothing was deleted. Turned off 1 automatic rule.', { timeout: 120_000 });
  const left = await on();
  expect(left).toHaveLength(2);
  expect(left).toContain(ASKS);
  await expect(alert).toContainText(String(left.find((name) => name !== ASKS)));
  await expect(modal()).not.toContainText('made-up words');
  expect(await choiceNow()).toBeNull();
});

test('while Madison cannot read the rules, only a person who chooses to keep them can go on', async () => {
  // A reload in the middle deletes nothing.
  await page.reload();
  await fake.scenario({ down: true });
  await openWindow();
  await expect(modal()).toContainText(/Madison cannot read (all )?your rules in Zernio\./, { timeout: 120_000 });
  await expect(turnOff()).toHaveCount(0);
  await expect(keep()).not.toBeChecked();
  await expect(go()).toBeDisabled();
  await keep().check();
  await expect(go()).toBeEnabled();
  expect(await choiceNow()).toBeNull();
  await fake.scenario({ down: false });
  await modal().getByRole('button', { name: 'Try again' }).click();
  await expect(modal()).toContainText('1 rule changes your ads without asking.', { timeout: 120_000 });
});

test('the rules are off before setup hears of the fresh start, and the rule that asks first stays on', async () => {
  await expect(turnOff()).toBeChecked();
  await go().click();
  await expect(modal()).toHaveCount(0, { timeout: 120_000 });
  await expect(earlier()).toContainText('deletes the earlier data now', { timeout: 30_000 });
  expect(await on()).toEqual([ASKS]);
  expect(await choiceNow()).toBe('fresh');
});
