import type { Page, Route } from '@playwright/test';

/** Made-up hosts of pictures and videos: the browser gets their answers from the test, so no request leaves the computer. */

export const MEDIA_HOST = 'https://media.example.com';
/** Where the browser sends the files of a chat in the suite of cloud chats (.github/fake-internet/server.mjs). */
export const STORAGE_NAME = 'storage.example.com';
export const DRIVE_HOST = 'https://drive.google.com';

/** In the place of Google's player. It says of which origin it is, and if it can reach the page around it. */
const DRIVE_PLAYER = `<!doctype html><title>Player</title><p id="origin"></p><p id="reach"></p><script>
  document.getElementById('origin').textContent = window.origin;
  let reach = 'yes';
  try { void parent.document.body.innerHTML; } catch { reach = 'no'; }
  document.getElementById('reach').textContent = 'reaches the page: ' + reach;
</script>`;

/** A real 1x1 PNG. */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** A video of a phone's shape and six seconds, which the browser itself records from a drawing. */
export async function recordVideo(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 180;
    canvas.height = 320;
    const pen = canvas.getContext('2d')!;
    let turn = 0;
    const draw = setInterval(() => {
      turn += 1;
      pen.fillStyle = turn % 2 ? '#222' : '#ddd';
      pen.fillRect(0, 0, canvas.width, canvas.height);
      pen.fillStyle = '#888';
      pen.fillRect(turn % canvas.width, 100, 40, 40);
    }, 100);
    const recorder = new MediaRecorder(canvas.captureStream(10), { mimeType: 'video/webm;codecs=vp8' });
    const parts: Blob[] = [];
    recorder.ondataavailable = ({ data }) => parts.push(data);
    const stopped = new Promise((done) => {
      recorder.onstop = done;
    });
    recorder.start();
    await new Promise((done) => setTimeout(done, 6_000));
    recorder.stop();
    await stopped;
    clearInterval(draw);
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text);
  });
  return Buffer.from(base64, 'base64');
}

/** The file or the part of it that the request names, as a server with ranges answers. */
function answerFile(route: Route, body: Buffer, contentType: string) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers()['range'] ?? '');
  if (!range) return route.fulfill({ body, contentType, headers: { 'accept-ranges': 'bytes' } });
  const start = Number(range[1]);
  const end = Math.min(range[2] ? Number(range[2]) : body.length - 1, body.length - 1);
  return route.fulfill({
    status: 206,
    body: body.subarray(start, end + 1),
    contentType,
    headers: { 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${body.length}` },
  });
}

/**
 * Answers for the made-up host: a video at `*.webm` and `/temp/*.mp4`, a picture at `*.png`, a web page at `/page`, and 404 for the rest. And for
 * Google Drive: a picture and a player of the test, never Google's own. Gives the list of every request of the page to another host than its own, in the order they came.
 */
export async function answerMedia(page: Page): Promise<{ url: string; referrer: string | undefined }[]> {
  const video = await recordVideo(page);
  const asked: { url: string; referrer: string | undefined }[] = [];
  const own = new URL(page.url()).host;
  await page.route(
    (url) => url.protocol === 'https:' && url.host !== own && url.host !== STORAGE_NAME,
    async (route) => {
      const url = route.request().url();
      asked.push({ url, referrer: (await route.request().allHeaders())['referer'] });
      const { origin, pathname } = new URL(url);
      if (origin === DRIVE_HOST && pathname === '/thumbnail') return answerFile(route, PNG, 'image/png');
      if (origin === DRIVE_HOST && pathname.endsWith('/preview')) return route.fulfill({ contentType: 'text/html', body: DRIVE_PLAYER });
      if (origin !== MEDIA_HOST) return route.abort();
      // The files of `/temp/` are those that a person added in the chat (.github/fake-zernio/server.mjs).
      if (pathname.endsWith('.webm') || (pathname.startsWith('/temp/') && pathname.endsWith('.mp4')))
        return answerFile(route, video, 'video/webm');
      if (pathname.endsWith('.png')) return answerFile(route, PNG, 'image/png');
      if (pathname === '/page') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><p>Not a video</p>' });
      return route.fulfill({ status: 404, body: '' });
    },
  );
  return asked;
}
