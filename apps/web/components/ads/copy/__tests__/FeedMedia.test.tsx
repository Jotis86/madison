// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AdMedia } from '../ad-copy';
import { FeedMedia } from '../FeedMedia';

const VIDEO: AdMedia = { kind: 'video', url: 'https://cdn.example.com/a.mp4' };
const OTHER: AdMedia = { kind: 'video', url: 'https://cdn.example.com/b.mp4' };
const IMAGE: AdMedia = { kind: 'image', url: 'https://cdn.example.com/a.png' };

const pause = vi.fn<(address: string | null) => void>();
const load = vi.fn<(address: string | null) => void>();
const play = vi.fn<(address: string | null) => Promise<void>>();
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    pause(this.getAttribute('src'));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
    load(this.getAttribute('src'));
  });
  play.mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    return play(this.getAttribute('src'));
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  pause.mockClear();
  load.mockClear();
  play.mockReset();
});

const playButton = (of = '') => screen.queryByRole('button', { name: `Play the video of the ad${of}` });

it('a video: the player of the browser, which loads and plays nothing by itself, and a link to the file', () => {
  render(<FeedMedia media={[VIDEO]} />);
  const player = screen.getByLabelText<HTMLVideoElement>('Video of the ad');
  expect(player.getAttribute('src')).toBe(VIDEO.url);
  expect(player.getAttribute('preload')).toBe('none');
  expect([player.controls, player.autoplay, player.loop]).toEqual([false, false, false]);
  expect(playButton()).toBeTruthy();
  expect(play).not.toHaveBeenCalled();
  const link = screen.getByRole('link', { name: 'Open the video' });
  expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual([
    VIDEO.url,
    '_blank',
    'noopener noreferrer',
  ]);
});

it('the press on play starts the file, and the browser has its own controls from then on', () => {
  render(<FeedMedia media={[VIDEO]} />);
  fireEvent.click(playButton()!);
  expect(play.mock.calls).toEqual([[VIDEO.url]]);
  const player = screen.getByLabelText<HTMLVideoElement>('Video of the ad');
  expect(player.controls).toBe(true);
  expect(playButton()).toBeNull();
  expect(document.activeElement).toBe(player);
});

it('a play that the browser refuses for the file says so', async () => {
  play.mockRejectedValue(new DOMException('no source', 'NotSupportedError'));
  render(<FeedMedia media={[VIDEO]} />);
  fireEvent.click(playButton()!);
  expect(await screen.findByText('This video does not play here.')).toBeTruthy();
});

it.each(['AbortError', 'NotAllowedError'])('a play that ends with %s leaves the player as it is', async (name) => {
  play.mockRejectedValue(new DOMException('not now', name));
  render(<FeedMedia media={[VIDEO]} />);
  fireEvent.click(playButton()!);
  await act(async () => {});
  expect(screen.getByLabelText<HTMLVideoElement>('Video of the ad').controls).toBe(true);
  expect(screen.queryByText('This video does not play here.')).toBeNull();
});

it('a video that fails says so, with no reason and with the link', () => {
  render(<FeedMedia media={[VIDEO]} />);
  fireEvent.error(screen.getByLabelText('Video of the ad'));
  expect(screen.getByText('This video does not play here.')).toBeTruthy();
  expect(screen.queryByLabelText('Video of the ad')).toBeNull();
  expect(screen.getByRole('link', { name: 'Open the video' }).getAttribute('href')).toBe(VIDEO.url);
});

it('a video with sound and no picture does not play here', () => {
  render(<FeedMedia media={[VIDEO, OTHER]} />);
  const [first, second] = [screen.getByLabelText('Video of the ad, 1 of 2'), screen.getByLabelText('Video of the ad, 2 of 2')];
  Object.defineProperty(first, 'videoWidth', { value: 0 });
  Object.defineProperty(second, 'videoWidth', { value: 1080 });
  fireEvent.loadedMetadata(first);
  fireEvent.loadedMetadata(second);
  expect(screen.getAllByText('This video does not play here.')).toHaveLength(1);
  expect(second.isConnected).toBe(true);
});

it('several: each in its place, and the video that starts stops the one before it', () => {
  render(<FeedMedia media={[VIDEO, IMAGE, null, OTHER]} />);
  const places = within(screen.getByRole('list', { name: 'Pictures and videos' })).getAllByRole('listitem');
  expect(places).toHaveLength(4);
  expect(within(places[1]!).getByRole('img', { name: 'Picture of the ad, 2 of 4' }).getAttribute('src')).toBe(IMAGE.url);
  expect(within(places[2]!).getByText('Image or video')).toBeTruthy();
  const [first, last] = [screen.getByLabelText('Video of the ad, 1 of 4'), screen.getByLabelText('Video of the ad, 4 of 4')];
  fireEvent.play(first);
  fireEvent.play(first);
  expect(pause).not.toHaveBeenCalled();
  fireEvent.play(last);
  expect(pause.mock.calls).toEqual([[VIDEO.url]]);
  fireEvent.play(first);
  expect(pause.mock.calls).toEqual([[VIDEO.url], [OTHER.url]]);
});

it('a player that goes away stops its download, and another address gets a player of its own', () => {
  const { rerender, unmount } = render(<FeedMedia media={[VIDEO]} />);
  fireEvent.error(screen.getByLabelText('Video of the ad'));
  rerender(<FeedMedia media={[OTHER]} />);
  expect(screen.getByLabelText('Video of the ad').getAttribute('src')).toBe(OTHER.url);
  load.mockClear();
  unmount();
  expect(load.mock.calls).toEqual([[null]]);
});

it('a picture hears no referrer, and one that fails has the link', () => {
  render(<FeedMedia media={[IMAGE]} />);
  const picture = screen.getByRole('img', { name: 'Picture of the ad' });
  expect(picture.getAttribute('referrerpolicy')).toBe('no-referrer');
  fireEvent.error(picture);
  expect(screen.getByText('The picture did not load')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Open the image' }).getAttribute('href')).toBe(IMAGE.url);
});

it('an id says what it is, and a refused address is a text: no link, and nothing to load', () => {
  const refused = 'javascript:alert(1)';
  const { container } = render(
    <FeedMedia
      media={[
        { kind: 'video', id: '9' },
        { kind: 'image', id: 'ab12' },
        { kind: 'video', text: refused },
      ]}
    />,
  );
  expect(screen.getByText('Video 9 of the ad account')).toBeTruthy();
  expect(screen.getByText('Image ab12 of the ad account')).toBeTruthy();
  expect(screen.getByText(refused)).toBeTruthy();
  expect(container.querySelector('a, img, video, iframe, [src], [href]')).toBeNull();
});

const ID = 'Example-id_of-a-file-0123456789';
const DRIVE: AdMedia = { kind: 'video', url: `https://drive.usercontent.google.com/download?id=${ID}&export=download&confirm=t` };
const frameOf = (container: HTMLElement) => container.querySelector('iframe');

it('a video of Google Drive: its picture first, and Google in a frame only after the press on play', () => {
  const { container } = render(<FeedMedia media={[DRIVE]} />);
  expect(container.querySelector('iframe, video')).toBeNull();
  const picture = container.querySelector('img');
  expect([picture?.getAttribute('src'), picture?.getAttribute('referrerpolicy'), picture?.getAttribute('loading')]).toEqual([
    `https://drive.google.com/thumbnail?id=${ID}&sz=w600`,
    'no-referrer',
    'lazy',
  ]);

  fireEvent.click(screen.getByRole('button', { name: 'Play the video of the ad' }));
  const frame = screen.getByTitle('Video of the ad');
  expect(Object.fromEntries([...frame.attributes].filter(({ name }) => name !== 'class').map(({ name, value }) => [name, value]))).toEqual({
    title: 'Video of the ad',
    src: `https://drive.google.com/file/d/${ID}/preview`,
    sandbox: 'allow-scripts allow-same-origin',
    allow: 'fullscreen; autoplay',
    referrerpolicy: 'no-referrer',
  });
  expect(document.activeElement).toBe(frame);
  const link = screen.getByRole('link', { name: 'Open in Google Drive' });
  expect(link.getAttribute('href')).toBe(`https://drive.google.com/file/d/${ID}/view`);
});

it('the picture gives the box the shape of the video, and one that does not load leaves the button on black', () => {
  const { container } = render(<FeedMedia media={[DRIVE]} />);
  const picture = container.querySelector('img')!;
  Object.defineProperty(picture, 'naturalWidth', { value: 360 });
  Object.defineProperty(picture, 'naturalHeight', { value: 640 });
  fireEvent.load(picture);
  expect(Number.parseFloat(picture.parentElement!.style.aspectRatio)).toBeCloseTo(9 / 16);
  fireEvent.error(picture);
  expect(container.querySelector('img')).toBeNull();
  expect(screen.getByRole('button', { name: 'Play the video of the ad' })).toBeTruthy();
});

it('the frame goes away when another video plays, and with its card', () => {
  const { container, unmount } = render(<FeedMedia media={[DRIVE, VIDEO, DRIVE]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Play the video of the ad, 1 of 3' }));
  expect(frameOf(container)?.title).toBe('Video of the ad, 1 of 3');
  fireEvent.click(screen.getByRole('button', { name: 'Play the video of the ad, 3 of 3' }));
  expect(container.querySelectorAll('iframe')).toHaveLength(1);
  expect(frameOf(container)?.title).toBe('Video of the ad, 3 of 3');
  fireEvent.play(screen.getByLabelText('Video of the ad, 2 of 3'));
  expect(frameOf(container)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Play the video of the ad, 1 of 3' }));
  expect(pause.mock.calls).toEqual([[VIDEO.url]]);
  unmount();
  expect(frameOf(document.body)).toBeNull();
});

it('no other host ever gets a frame', () => {
  const links = [
    VIDEO.url!,
    `https://drive.google.com.example.com/file/d/${ID}/view`,
    `https://evil-drive.google.com/file/d/${ID}/view`,
    `https://drive.google.com:8443/file/d/${ID}/view`,
    `https://drive.google.com/file/d/${ID}/view?id=${ID}`,
  ];
  const { container } = render(<FeedMedia media={links.map((url) => ({ kind: 'video', url }))} />);
  expect(container.querySelectorAll('video')).toHaveLength(links.length);
  for (const button of screen.getAllByRole('button')) fireEvent.click(button);
  expect(play.mock.calls).toEqual(links.map((url) => [url]));
  expect(frameOf(container)).toBeNull();
});

it('a picture of Google Drive: the smaller one that Google gives to each page', () => {
  render(<FeedMedia media={[{ kind: 'image', url: `https://drive.google.com/file/d/${ID}/view` }]} />);
  const picture = screen.getByRole('img', { name: 'Picture of the ad' });
  expect(picture.getAttribute('src')).toBe(`https://drive.google.com/thumbnail?id=${ID}&sz=w600`);
  fireEvent.error(picture);
  expect(screen.getByRole('link', { name: 'Open in Google Drive' })).toBeTruthy();
});
