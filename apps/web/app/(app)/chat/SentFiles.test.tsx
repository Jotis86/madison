// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ChatFile } from '@madison/core/madison';
import { SentFiles } from './SentFiles';

const video: ChatFile = {
  name: 'summer.mp4',
  type: 'video/mp4',
  size: 9,
  url: 'https://media.example.com/temp/1.mp4',
  until: '2099-01-01T00:00:00.000Z',
  image: 1,
};
const show = (file: Partial<ChatFile>) => render(<SentFiles files={[{ ...video, ...file }]} imageUrl={(index) => `/image/${index}`} />);

beforeEach(() => {
  HTMLMediaElement.prototype.play = vi.fn(async () => {});
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
});
afterEach(cleanup);

it('plays a video, with its still before the press', () => {
  const { container } = show({});
  const player = container.querySelector('video')!;
  expect(player.getAttribute('poster')).toBe('/image/1');
  expect(player.getAttribute('preload')).toBe('none');
  fireEvent.click(screen.getByRole('button', { name: 'Play summer.mp4' }));
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
});
it('shows the still, the name and "No longer available" after the end, and no player', () => {
  const { container } = show({ until: '2020-01-01T00:00:00.000Z' });
  expect(container.querySelector('video')).toBeNull();
  expect(container.querySelector('img')!.getAttribute('src')).toBe('/image/1');
  expect(screen.getByText('summer.mp4')).toBeTruthy();
  expect(screen.getByText('No longer available')).toBeTruthy();
});
it('has no broken player for a video that this browser cannot play', () => {
  const { container } = show({});
  fireEvent.error(container.querySelector('video')!);
  expect(container.querySelector('video')).toBeNull();
  expect(screen.getByRole('link', { name: 'Open the video' }).getAttribute('href')).toBe(video.url);
});
it('never loads an address that is not a public https one', () => {
  const { container } = show({ url: 'http://127.0.0.1/x.mp4' });
  expect(container.querySelector('video')).toBeNull();
});
it('shows a picture with its name', () => {
  show({ name: 'hat.png', type: 'image/png', image: 0 });
  expect(screen.getByRole('img', { name: 'hat.png' }).getAttribute('src')).toBe('/image/0');
});
