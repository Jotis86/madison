// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatApiError } from './chat-api';
import { DraftFiles, mustWait, typeOfFile } from './draft-files';
import { picturesToKeep } from './file-copies';
import { filesOfDraft } from './sent-files';

const file = (name: string, type: string, size = 3) => new File([new Uint8Array(size)], name, { type });
const clip = (n = 1) => file(`clip-${n}.mp4`, 'video/mp4');
const hat = file('hat.png', 'image/png');
const refused = (status: number, details: Record<string, unknown> | null = null) =>
  new ChatApiError({ message: `No (${status})`, status, param: null, details });
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

const made = () => {
  const calls = {
    startUpload: vi.fn(async ({ name }: { name: string }) => ({ id: `up-${name}`, uploadUrl: `https://storage.example.com/${name}` })),
    putFile: vi.fn(async (_url: string, _file: File, _type: string, _onProgress: (part: number) => void, _stop: AbortSignal) => {}),
    completeUpload: vi.fn(async () => {}),
    stillOf: vi.fn(async (): Promise<Blob | null> => new Blob(['still'], { type: 'image/jpeg' })),
  };
  return { calls, files: new DraftFiles(calls) };
};

beforeEach(() => {
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:${++n}`);
  URL.revokeObjectURL = vi.fn();
});

describe('the files of the message box', () => {
  it('go straight to the storage, and say how far they are', async () => {
    const { calls, files } = made();
    let end = () => {};
    calls.putFile.mockImplementation((_url, _file, _type, onProgress) => {
      onProgress(0.4);
      return new Promise<void>((resolve) => (end = resolve));
    });
    expect(files.add([clip()])).toBeNull();
    await settled();
    expect(files.read()[0]).toMatchObject({ name: 'clip-1.mp4', state: 'sending', progress: 0.4 });
    expect(mustWait(files.read())).toBe(true);
    expect(calls.putFile.mock.calls[0]!.slice(0, 3)).toEqual(['https://storage.example.com/clip-1.mp4', expect.any(File), 'video/mp4']);
    end();
    await settled();
    expect(calls.completeUpload).toHaveBeenCalledWith('up-clip-1.mp4');
    expect(files.read()[0]).toMatchObject({ state: 'ready', upload: 'up-clip-1.mp4', still: expect.any(File) });
    expect(mustWait(files.read())).toBe(false);
  });
  it('go three at a time', async () => {
    const { calls, files } = made();
    const ends: (() => void)[] = [];
    calls.putFile.mockImplementation(() => new Promise<void>((resolve) => ends.push(resolve)));
    files.add(Array.from({ length: 5 }, (_, n) => clip(n)));
    await settled();
    expect(ends).toHaveLength(3);
    ends[0]!();
    await settled();
    expect(ends).toHaveLength(4);
  });
  it('a video that fails stops the message until it is tried again or removed', async () => {
    const { calls, files } = made();
    calls.putFile.mockRejectedValueOnce(new Error('This file was not sent. Try again.'));
    files.add([clip()]);
    await settled();
    const [{ id }] = files.read();
    expect(files.read()[0]).toMatchObject({ state: 'failed', canRetry: true, error: 'This file was not sent. Try again.' });
    expect(mustWait(files.read())).toBe(true);
    files.retry(id);
    await settled();
    expect(files.read()[0]).toMatchObject({ state: 'ready', error: null });
  });
  it.each([
    [409, { reason: 'by_rights' }],
    [503, { zernioPage: 'settings' }],
  ])('with a connection that takes no files (%i), a picture goes with no address, and a video says why', async (status, details) => {
    const { calls, files } = made();
    calls.startUpload.mockRejectedValue(refused(status, details));
    files.add([hat, clip()]);
    await settled();
    expect(files.read()).toMatchObject([
      { state: 'ready', upload: null, error: null },
      { state: 'failed', canRetry: true, error: `No (${status})` },
    ]);
    // The rights came: nothing remembers the no.
    calls.startUpload.mockResolvedValue({ id: 'up-2', uploadUrl: 'https://storage.example.com/2' });
    files.retry(files.read()[1]!.id);
    await settled();
    expect(files.read()[1]).toMatchObject({ state: 'ready', upload: 'up-2', error: null });
  });
  it('a removed file stops', async () => {
    const { calls, files } = made();
    let stop: AbortSignal | undefined;
    calls.putFile.mockImplementation((_url, _file, _type, _onProgress, signal) => {
      stop = signal;
      return new Promise(() => {});
    });
    files.add([clip()]);
    await settled();
    files.remove(files.read()[0]!.id);
    expect(stop?.aborted).toBe(true);
    expect(files.read()).toEqual([]);
  });
  it('knows a MOV that the browser gives no type for', () => {
    expect(typeOfFile({ name: 'IMG_1.MOV', type: '' })).toBe('video/quicktime');
    expect(typeOfFile({ name: 'page.html', type: '' })).toBe('');
  });
});

it('a file that Zernio does not take has no Retry', async () => {
  const { calls, files } = made();
  calls.startUpload.mockRejectedValue(refused(400));
  files.add([clip()]);
  await settled();
  expect(files.read()[0]).toMatchObject({ state: 'failed', canRetry: false });
});

describe('what the chat keeps', () => {
  it('has the pictures as they are when they fit, and only the large ones smaller when not', async () => {
    const shrink = vi.fn(async (_picture: Blob, side: number) => new Blob([new Uint8Array(side > 1000 ? 80 : 20)], { type: 'image/jpeg' }));
    const [small, large] = [file('small.png', 'image/png', 10), file('large.png', 'image/png', 100)];
    expect(await picturesToKeep([small, large], 110, shrink)).toEqual([small, large]);
    expect(shrink).not.toHaveBeenCalled();
    const kept = (await picturesToKeep([small, large], 50, shrink))!;
    expect(kept.map(({ name, size }) => [name, size])).toEqual([
      ['small.png', 10],
      ['large.png', 20],
    ]);
    expect(await picturesToKeep([large], 50, async () => null)).toBeNull();
  });
  it('numbers the pictures first and then the stills, as the server does', async () => {
    const { files } = made();
    files.add([clip(1), hat, clip(2)]);
    await settled();
    const list = files.read();
    expect(filesOfDraft({ text: '', images: [hat], files: list }).files!.map(({ image }) => image)).toEqual([1, 0, 2]);
  });
});
