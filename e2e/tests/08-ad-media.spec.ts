import { expect, test, type Page } from '@playwright/test';

import { usual } from '../lib/fake';
import { longChat, openLongChat, stageAds } from '../lib/long-chat';
import { answerMedia, DRIVE_HOST, MEDIA_HOST } from '../lib/media-host';
import { freshMadison } from '../lib/stack';
import { expectNoSideScroll, signedIn } from '../lib/ui';

/** A staged ad shows its real picture or a video that plays, and no file is asked for before a person presses play. Every host is made up. */

const ad = (name: string, media: Record<string, unknown>) => ({
  name,
  headline: 'Receipts, sorted',
  body: `The text of ${name}.`,
  ...media,
});
const ID = 'Example-id_of-a-file-0123456789';
const REFUSED_DRIVE = [
  `https://drive.google.com.example.com/file/d/${ID}/view`,
  `https://evil-drive.google.com/file/d/${ID}/view`,
  `https://drive.google.com:8443/file/d/${ID}/view`,
  `https://drive.google.com/file/d/${ID}/view?id=${ID}`,
  `https://drive.google.com/drive/folders/${ID}`,
];
const ADS = [
  ad('A picture', { imageUrl: `${MEDIA_HOST}/a.png` }),
  ad('A video', { video: { url: `${MEDIA_HOST}/a.webm` } }),
  ad('Another video', { videoUrl: `${MEDIA_HOST}/b.webm` }),
  ad('A page in place of a video', { videoUrl: `${MEDIA_HOST}/page` }),
  ad('No file', { videoUrl: `${MEDIA_HOST}/gone.mp4` }),
  ad('Cards', {
    carouselCards: [{ imageUrl: `${MEDIA_HOST}/card.png` }, { video: { url: `${MEDIA_HOST}/card.webm` } }, { video: { id: '9001' } }],
  }),
  ad('An id', { video: { id: '9002' } }),
  ad('Not https', { imageUrl: 'http://media.example.com/plain.png' }),
  ad('A script', { videoUrl: 'javascript:alert(1)' }),
  ad('A video of Drive', { video: { url: `https://drive.usercontent.google.com/download?id=${ID}&export=download&confirm=t` } }),
  ...REFUSED_DRIVE.map((url, index) => ad(`Refused link ${index + 1}`, { videoUrl: url })),
  ad('Own network', { videoUrl: 'https://192.168.0.1/a.webm' }),
];

let page: Page;
let session = '';
let asked: Awaited<ReturnType<typeof answerMedia>>;

test.beforeAll(async ({ browser }) => {
  await freshMadison(usual());
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signedIn(page);
  session = await longChat(page);
  asked = await answerMedia(page);
  await stageAds(page, session, ADS);
});
test.beforeEach(async () => {
  asked.length = 0;
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLongChat(page, session);
});
test.afterAll(async () => {
  await page.context().close();
});

const cardOf = (name: string) =>
  page
    .getByRole('list', { name: 'Ads this change makes' })
    .filter({ visible: true })
    .locator(':scope > li')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
const playerOf = (name: string) => cardOf(name).locator('video');
/** What a person presses: the button in the middle of the video. */
const playIn = (name: string) => cardOf(name).getByRole('button', { name: 'Play the video of the ad' });
const timeOf = (name: string) => playerOf(name).evaluate((video: HTMLVideoElement) => video.currentTime);
const filesAsked = () => asked.map(({ url }) => url).filter((url) => !url.endsWith('.png') && !url.includes('/thumbnail?'));

test('each ad shows what it names, and asks for no video by itself', async () => {
  for (const { name } of ADS) await cardOf(name).scrollIntoViewIfNeeded();
  const picture = cardOf('A picture').getByRole('img', { name: 'Picture of the ad' });
  await picture.scrollIntoViewIfNeeded();
  await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);

  const cards = cardOf('Cards').getByRole('list', { name: 'Pictures and videos' }).getByRole('listitem');
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(1).locator('video')).toBeAttached();
  await expect(cards.nth(2).getByText('Video 9001 of the ad account')).toBeAttached();
  await expect(cardOf('An id').getByText('Video 9002 of the ad account')).toBeVisible();

  for (const name of ['Not https', 'A script', 'Own network']) {
    await expect(cardOf(name)).toBeVisible();
    await expect(cardOf(name).locator('img, video, iframe')).toHaveCount(0);
  }

  // Time for a request that must not come.
  await page.waitForTimeout(2_000);
  expect(filesAsked()).toEqual([]);
  // The host of a picture does not hear where the person comes from.
  expect(asked.map(({ referrer }) => referrer).filter(Boolean)).toEqual([]);
  expect(asked.map(({ url }) => new URL(url).origin).filter((origin) => origin !== MEDIA_HOST && origin !== DRIVE_HOST)).toEqual([]);
});

test('a video plays after the press, and a second one stops the first', async () => {
  await playIn('A video').click();
  await expect.poll(() => new Set(filesAsked())).toEqual(new Set([`${MEDIA_HOST}/a.webm`]));
  await expect.poll(() => timeOf('A video')).toBeGreaterThan(0);
  await expect(playIn('A video')).toHaveCount(0);
  await expect(playerOf('A video')).toHaveAttribute('controls', '');
  // The host of a video hears at most the address of Madison, with no path.
  for (const { referrer } of asked.filter(({ url }) => url.endsWith('.webm')))
    expect([undefined, `${new URL(page.url()).origin}/`]).toContain(referrer);

  await playIn('Another video').click();
  await expect.poll(() => timeOf('Another video')).toBeGreaterThan(0);
  expect(await playerOf('A video').evaluate((video: HTMLVideoElement) => video.paused && !video.ended)).toBe(true);
});

for (const [name, address] of [
  ['A page in place of a video', `${MEDIA_HOST}/page`],
  ['No file', `${MEDIA_HOST}/gone.mp4`],
] as const)
  test(`${name}: the card says that it does not play here, with the link`, async () => {
    await playIn(name).click();
    await expect.poll(filesAsked).toContain(address);
    await expect(cardOf(name).getByText('This video does not play here.')).toBeVisible();
    await expect(cardOf(name).getByRole('link', { name: 'Open the video' })).toHaveAttribute('href', address);
    await expect(playerOf(name)).toHaveCount(0);
  });

test('a video of Google Drive opens the player of Google in a frame, only after the press, and only until another video plays', async () => {
  const card = cardOf('A video of Drive');
  const play = playIn('A video of Drive');
  await play.scrollIntoViewIfNeeded();
  await expect.poll(() => asked.map(({ url }) => url)).toContain(`${DRIVE_HOST}/thumbnail?id=${ID}&sz=w600`);
  await expect(page.locator('iframe[title^="Video of the ad"]')).toHaveCount(0);
  expect(filesAsked()).toEqual([]);

  // With the keyboard, one step back from the link: the ring around the round sign shows on black and on a light picture.
  for (const [name, link] of [
    ['A video of Drive', 'Open in Google Drive'],
    ['A video', 'Open the video'],
  ] as const) {
    await cardOf(name).getByRole('link', { name: link }).focus();
    await page.keyboard.press('Shift+Tab');
    await expect(playIn(name)).toBeFocused();
    await expect(playIn(name).locator('span')).toHaveCSS(
      'box-shadow',
      /rgb\(0, 0, 0\) 0px 0px 0px 2px, rgb\(255, 255, 255\) 0px 0px 0px 5px, rgb\(0, 0, 0\) 0px 0px 0px 7px/,
    );
  }

  await play.click();
  const frame = card.locator('iframe');
  await expect(frame).toHaveAttribute('src', `${DRIVE_HOST}/file/d/${ID}/preview`);
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin');
  await expect(frame).toHaveAttribute('allow', 'fullscreen; autoplay');
  await expect(frame.contentFrame().getByText(DRIVE_HOST, { exact: true })).toBeVisible();
  await expect(frame.contentFrame().getByText('reaches the page: no')).toBeVisible();
  expect(asked.filter(({ url }) => url.endsWith('/preview'))).toEqual([{ url: `${DRIVE_HOST}/file/d/${ID}/preview`, referrer: undefined }]);
  await expect(card.getByRole('link', { name: 'Open in Google Drive' })).toHaveAttribute('href', `${DRIVE_HOST}/file/d/${ID}/view`);

  await playIn('A video').click();
  await expect.poll(() => timeOf('A video')).toBeGreaterThan(0);
  await expect(frame).toHaveCount(0);
  await expect(play).toBeVisible();
});

test('a link that is not surely one file of Google Drive gets no frame', async () => {
  for (const [index] of REFUSED_DRIVE.entries()) {
    const card = cardOf(`Refused link ${index + 1}`);
    await card.scrollIntoViewIfNeeded();
    await expect(card.locator('video')).toBeAttached();
    await playIn(`Refused link ${index + 1}`).click();
    // The made-up network ends each of these requests, so the browser's own player had the address.
    await expect(card.getByText('This video does not play here.')).toBeVisible();
    await expect(card.locator('iframe')).toHaveCount(0);
  }
});

test('on a phone a high video keeps its shape and the height limit of the card', async () => {
  await page.setViewportSize({ width: 360, height: 780 });
  await openLongChat(page, session);
  await page.getByRole('region', { name: 'Waiting for approval' }).getByRole('button', { name: 'Review' }).click();
  await playIn('A video').click();
  await expect.poll(() => timeOf('A video')).toBeGreaterThan(0);
  const box = await playerOf('A video').boundingBox();
  expect(box?.height).toBeLessThanOrEqual(384.5);
  expect(box?.width).toBeLessThanOrEqual(360);
  await expectNoSideScroll(page);
});
