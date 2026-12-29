import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, type Locator, type Page, test } from '@playwright/test';

import { fake, usual } from '../lib/fake';
import { fakeTurnstile } from '../lib/google';
import { answerMedia, MEDIA_HOST, recordVideo, STORAGE_NAME } from '../lib/media-host';
import { expectNoSideScroll } from '../lib/ui';
import { TURN_FAILED } from './chat';
import { newOwner } from './people';

/**
 * A person adds videos and pictures to a message, asks for one ad for each video, and sees the ads play in Changes: through the real app,
 * the workspace object and the agent, with a made-up Zernio and its storage. The files are in the chat again after a reload, and after
 * Zernio removed them the chat has a still and a name. Each step has pictures: `screens/chat-files-<number>-<what>--<size>-<scheme>.png`.
 */

const SCREENS = resolve(import.meta.dirname, '../screens');
const LOOKS = [
  { tag: 'desktop', width: 1440, height: 900 },
  { tag: 'phone-360', width: 360, height: 780 },
] as const;
const LATER = { timeout: 45_000 };
const VIDEOS = ['unboxing.mp4', 'summer-sale.mp4', 'founder-story-with-a-long-name-of-the-file-final-v3.mp4'];
const [FAILS, FAST, SLOW] = VIDEOS as [string, string, string];
const ASKED = 'Make one ad for each video. The pictures are for later.';

let count = 0;
/** The page in both sizes, light and dark. `only`: a panel is beside the chat in one size, and in a drawer in the other. */
async function shot(page: Page, name: string, only?: 'desktop' | 'phone-360'): Promise<void> {
  mkdirSync(SCREENS, { recursive: true });
  const number = String(++count).padStart(2, '0');
  for (const { tag, width, height } of LOOKS.filter((look) => !only || look.tag === only))
    for (const scheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForTimeout(400);
      await expectNoSideScroll(page);
      await page.screenshot({ path: resolve(SCREENS, `chat-files-${number}-${name}--${tag}-${scheme}.png`) });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
}

/** Two pictures of the size of a photo, which the browser draws. */
const drawPicture = async (page: Page, from: string, to: string) =>
  Buffer.from(
    await page.evaluate(
      ([from, to]) => {
        const canvas = document.createElement('canvas');
        canvas.width = 1200;
        canvas.height = 900;
        const pen = canvas.getContext('2d')!;
        const colors = pen.createLinearGradient(0, 0, 1200, 900);
        colors.addColorStop(0, from!);
        colors.addColorStop(1, to!);
        pen.fillStyle = colors;
        pen.fillRect(0, 0, 1200, 900);
        return canvas.toDataURL('image/png').split(',')[1]!;
      },
      [from, to],
    ),
    'base64',
  );

const box = (page: Page) => page.getByRole('textbox', { name: 'Message Madison' });
const files = (page: Page) => page.getByRole('list', { name: 'Files' }).getByRole('listitem');
const timeOf = (video: Locator) => video.evaluate((element: HTMLVideoElement) => element.currentTime);
const widthOf = (image: Locator) => image.evaluate((element: HTMLImageElement) => element.naturalWidth);

/** Three videos and two pictures, in the order of the person; a video starts only after the press. */
async function expectFiles(page: Page): Promise<void> {
  await expect(files(page)).toHaveCount(5, LATER);
  for (const [index, name] of [...VIDEOS, 'hat.png', 'shoe.png'].entries()) await expect(files(page).nth(index)).toContainText(name);
  for (const name of ['hat.png', 'shoe.png']) await expect.poll(() => widthOf(files(page).getByRole('img', { name })), LATER).toBe(1200);
  for (const index of [0, 1, 2]) await expect(files(page).nth(index).locator('video')).toHaveAttribute('poster', /./);
  await files(page)
    .nth(1)
    .getByRole('button', { name: `Play ${FAST}` })
    .click();
  await expect.poll(() => timeOf(files(page).nth(1).locator('video')), LATER).toBeGreaterThan(0);
}

test.describe.configure({ timeout: 10 * 60_000 });
// The address of the fake Internet (start.sh). Only the Workers trust its certificate.
test.use({ launchOptions: { args: [`--host-resolver-rules=MAP ${STORAGE_NAME} 127.77.0.3`] } });

test('videos and pictures in a message become staged ads that play, and are in the chat after a reload', async ({ browser }) => {
  await fake.reset();
  await fake.scenario({ ...usual(), uploadFails: FAILS });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await fakeTurnstile(page);
  await newOwner(page, { sub: 'g-lina', email: 'lina@example.org', email_verified: true, name: 'Lina Example' });
  await answerMedia(page);
  await page.goto('/chat');
  await expect(box(page)).toBeVisible({ timeout: 60_000 });

  // The files go up while the person writes. One goes slowly, and one fails.
  const video = await recordVideo(page);
  const line = await context.newCDPSession(page);
  await line.send('Network.enable');
  const speed = (uploadThroughput: number) =>
    line.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput });
  await speed(1_000_000);
  // Zeros after the end of a video: it plays as before, and it is large.
  const large = Buffer.concat([video, Buffer.alloc(24_000_000)]);
  await page.locator('input[aria-label="Upload files"]').setInputFiles([
    { name: FAILS, mimeType: 'video/mp4', buffer: video },
    { name: FAST, mimeType: 'video/mp4', buffer: video },
    { name: SLOW, mimeType: 'video/mp4', buffer: large },
    { name: 'hat.png', mimeType: 'image/png', buffer: await drawPicture(page, '#264653', '#e9c46a') },
    { name: 'shoe.png', mimeType: 'image/png', buffer: await drawPicture(page, '#6d597a', '#e56b6f') },
  ]);
  await box(page).fill(ASKED);
  const added = page.getByRole('group', { name: 'Assets' });
  await expect(added.getByRole('button', { name: /^Remove / })).toHaveCount(5);
  await expect(added.getByRole('button', { name: `Retry ${FAILS}` })).toBeVisible(LATER);
  await expect
    .poll(async () => Number(await added.getByRole('progressbar', { name: SLOW }).getAttribute('aria-valuenow')), LATER)
    .toBeGreaterThan(5);
  const send = page.getByRole('button', { name: 'Send' });
  await expect(send).toBeDisabled();
  await expect(send).toBeInViewport({ ratio: 1 });
  await shot(page, 'one-goes-up-and-one-failed');

  await speed(-1);
  await added.getByRole('button', { name: `Retry ${FAILS}` }).click();
  await expect(added.getByRole('progressbar')).toHaveCount(0, LATER);
  await expect(added.getByRole('alert')).toHaveCount(0);
  await shot(page, 'all-files-are-there');

  // Madison stages one ad for each video. Nothing goes to the ad account.
  await expect(send).toBeEnabled();
  await send.click();
  const chat = page.locator('#app-content');
  await expect(chat.getByText('I staged 3 ads, one for each video.').or(chat.getByText(TURN_FAILED)).first()).toBeVisible({
    timeout: 150_000,
  });
  await expect(chat.getByText('I staged 3 ads, one for each video.')).toBeVisible();
  await page.waitForURL(/conversation=/);
  expect((await fake.adChanges()).map(({ status }) => status)).toEqual(['staged', 'staged', 'staged']);

  // After a reload no tab has the files any more.
  await page.reload();
  await expectFiles(page);
  await shot(page, 'the-files-after-a-reload');

  const changes = page.getByRole('complementary', { name: 'Changes', exact: true });
  await page.getByRole('tablist', { name: 'Kinds of changes' }).getByRole('tab', { name: /^Ads/ }).click(LATER);
  for (const name of VIDEOS) await expect(changes.getByText(name).filter({ visible: true }).first()).toBeVisible(LATER);
  const ad = changes.locator('video').first();
  if (!(await ad.isVisible()))
    await changes
      .getByRole('button', { name: new RegExp(FAILS) })
      .first()
      .click();
  await changes.getByRole('button', { name: 'Play the video of the ad' }).first().click(LATER);
  await expect.poll(() => timeOf(ad), LATER).toBeGreaterThan(0);
  await shot(page, 'the-staged-ads-play', 'desktop');
  await page.setViewportSize({ width: 360, height: 780 });
  await page.getByRole('button', { name: /^(?:Review|View)$/ }).click(LATER);
  await expect(page.getByRole('dialog', { name: 'Changes', exact: true })).toBeVisible();
  await shot(page, 'the-staged-ads', 'phone-360');

  // Eight days later Zernio has the files no more: a still and a name, and no player.
  await page.clock.setFixedTime(new Date(Date.now() + 8 * 24 * 3600_000));
  await page.route(`${MEDIA_HOST}/temp/**`, (route) => route.fulfill({ status: 404, body: '' }));
  await page.reload();
  await expect(files(page).getByText('No longer available')).toHaveCount(3, LATER);
  await expect(files(page).locator('video')).toHaveCount(0);
  await expect.poll(() => widthOf(files(page).nth(0).locator('img')), LATER).toBeGreaterThan(0);
  await expect.poll(() => widthOf(files(page).getByRole('img', { name: 'hat.png' })), LATER).toBe(1200);
  await shot(page, 'the-videos-are-gone-at-zernio');
  await context.close();
});
