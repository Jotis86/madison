import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { toastWith } from '../lib/flow';
import { seedSetupDone } from '../lib/seed';
import { freshMadison, ROOT } from '../lib/stack';
import { shot, signedIn } from '../lib/ui';

/**
 * Export and Import of the company brain on the Brain page: the zip of the export, imported back with Merge, changes nothing;
 * the same zip with one file edited (unzipped and zipped again, as a person does it) is one change, one commit in company/.
 */
test.describe.configure({ mode: 'serial' });

const COMPANY = join(ROOT, 'company');
const git = (...args: string[]) => execFileSync('git', ['-c', 'safe.directory=*', '-C', COMPANY, ...args], { encoding: 'utf8' }).trim();
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Import the brain' });
const chooseZip = (page: Page, path: string) => page.getByLabel('Zip of a brain to import').setInputFiles(path);

let page: Page;
let exported: string;
test.beforeAll(async ({ browser }) => {
  await freshMadison();
  page = await (await browser.newContext()).newPage();
  await signedIn(page);
  seedSetupDone();
});
test.afterAll(async () => {
  await page.context().close();
});

test('Export downloads the files of the brain: no git history, no hidden file', async () => {
  await page.goto('/brain');
  const button = page.getByRole('button', { name: 'Export' });
  await expect(button).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Import' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await shot(page, 'brain-transfer-header');
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(download.suggestedFilename()).toMatch(/^[a-z0-9_-]+-brain\.zip$/);
  exported = test.info().outputPath('brain.zip');
  await download.saveAs(exported);
  const names = execFileSync('unzip', ['-Z1', exported], { encoding: 'utf8' }).trim().split('\n');
  expect(names).toContain('madison.yaml');
  expect(names).toContain('CLAUDE.md');
  expect(names.filter((name) => name.split('/').some((part) => part.startsWith('.')))).toEqual([]);
});

test('the same zip with Merge changes nothing', async () => {
  const head = git('rev-parse', 'HEAD');
  await chooseZip(page, exported);
  await expect(dialog(page)).toContainText('Nothing changes: the brain already has these files', { timeout: 60_000 });
  await expect(dialog(page).getByRole('radio', { name: 'Merge' })).toHaveAttribute('aria-checked', 'true');
  await expect(dialog(page).getByRole('button', { name: 'Import' })).toBeDisabled();
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(git('rev-parse', 'HEAD')).toBe(head);
});

test('the zip with one file edited is one change: one commit, which Undo takes back', async () => {
  const head = git('rev-parse', 'HEAD');
  const folder = test.info().outputPath('unzipped');
  mkdirSync(folder, { recursive: true });
  execFileSync('unzip', ['-q', exported, '-d', folder]);
  const edited = `${readFileSync(join(folder, 'CLAUDE.md'), 'utf8')}\nA line from the import.\n`;
  writeFileSync(join(folder, 'CLAUDE.md'), edited);
  const zip = test.info().outputPath('edited.zip');
  execFileSync('zip', ['-q', '-r', '-X', zip, '.'], { cwd: folder });

  await chooseZip(page, zip);
  await expect(dialog(page)).toContainText(/files\. 1 changed, \d+ the same\./, { timeout: 60_000 });
  await dialog(page).locator('summary', { hasText: 'Changed' }).click();
  await expect(dialog(page).getByText('CLAUDE.md', { exact: true })).toBeVisible();
  await shot(page, 'brain-import-confirm');
  await dialog(page).getByRole('button', { name: 'Import' }).click();
  await expect(toastWith(page, 'Imported: 0 new, 1 changed, 0 removed')).toBeVisible({ timeout: 60_000 });
  await expect(dialog(page)).toHaveCount(0);
  await shot(page, 'brain-import-toast');

  expect(readFileSync(join(COMPANY, 'CLAUDE.md'), 'utf8')).toBe(edited);
  expect(git('rev-parse', 'HEAD^')).toBe(head);
  expect(git('log', '-1', '--format=%s')).toBe('brain: import of a zip (merge): 0 new, 1 changed, 0 removed');
  expect(git('diff', '--name-only', 'HEAD^', 'HEAD')).toBe('CLAUDE.md');
  expect(git('status', '--porcelain', '--untracked-files=no')).toBe('');

  const imported = git('rev-parse', 'HEAD');
  await toastWith(page, 'Imported: 0 new, 1 changed, 0 removed').getByRole('button', { name: 'Undo' }).click();
  await expect(toastWith(page, 'Import undone')).toBeVisible({ timeout: 60_000 });
  expect(git('rev-parse', 'HEAD^')).toBe(imported);
  expect(git('log', '-1', '--format=%s')).toBe(`brain: undo the import ${imported.slice(0, 7)}`);
  expect(git('diff', '--name-only', head, 'HEAD')).toBe('');
  expect(git('status', '--porcelain', '--untracked-files=no')).toBe('');
});

test('Merge of a zip with a product takes the unchanged example product away, and Undo brings it back', async () => {
  const head = git('rev-parse', 'HEAD');
  const example = 'knowledge/products/example-product.md';
  const folder = test.info().outputPath('product');
  mkdirSync(join(folder, 'knowledge/products'), { recursive: true });
  writeFileSync(join(folder, 'knowledge/products/city-bike.md'), '# City bike\n');
  const zip = test.info().outputPath('product.zip');
  execFileSync('zip', ['-q', '-r', '-X', zip, '.'], { cwd: folder });

  await chooseZip(page, zip);
  await expect(dialog(page)).toContainText('removes the unchanged example product and its row in the index', { timeout: 60_000 });
  await expect(dialog(page)).toContainText('1 file in the zip. 1 new, 1 changed, 1 removed.');
  await dialog(page).locator('summary', { hasText: 'Removed' }).click();
  await expect(dialog(page).getByText(example, { exact: true })).toBeVisible();
  await shot(page, 'brain-import-example');
  await dialog(page).getByRole('button', { name: 'Import' }).click();
  await expect(toastWith(page, 'Imported: 1 new, 1 changed, 1 removed')).toBeVisible({ timeout: 60_000 });
  expect(git('ls-files', example)).toBe('');
  expect(readFileSync(join(COMPANY, 'knowledge/products/INDEX.md'), 'utf8')).not.toContain('example-product');

  await toastWith(page, 'Imported: 1 new, 1 changed, 1 removed').getByRole('button', { name: 'Undo' }).click();
  await expect(toastWith(page, 'Import undone').last()).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => git('diff', '--name-only', head, 'HEAD')).toBe('');
  expect(git('ls-files', example)).toBe(example);
});
