import { CHAT_IMAGES_MAX_TOTAL_BYTES } from '@madison/chat-tools';

/** What the chat keeps of a file: a picture as it is or smaller, and one still of a video. The file itself goes to Zernio. */

const STILL_SIDE = 640;
/** The longest side of a smaller copy: tried from the first on, until all copies of the message fit. */
const SIDES = [2000, 1568, 1024, 768, 512];
const STILL_WAIT_MS = 8000;

async function drawn(
  source: CanvasImageSource,
  { width, height, side }: { width: number; height: number; side: number },
): Promise<Blob | null> {
  if (!width || !height) return null;
  const scale = Math.min(1, side / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) return null;
  // A JPEG has no transparent part: it would be black.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
}

/** A copy of the picture with no side longer than `side`; null when the browser cannot read it. */
async function smaller(picture: Blob, side: number): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(picture);
    try {
      return await drawn(bitmap, { width: bitmap.width, height: bitmap.height, side });
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

/**
 * The pictures of a message for the chat to keep: as they are when all fit in `room`. Else the large ones become smaller. Null when they do
 * not fit then either.
 */
export async function picturesToKeep(
  pictures: File[],
  room = CHAT_IMAGES_MAX_TOTAL_BYTES,
  shrink: typeof smaller = smaller,
): Promise<File[] | null> {
  const fits = (list: Blob[]) => list.reduce((total, { size }) => total + size, 0) <= room;
  if (fits(pictures)) return pictures;
  const share = room / pictures.length;
  let copies = pictures;
  for (const side of SIDES) {
    const next: File[] = [];
    // One after the other: twenty large pictures at the same time are too much for a phone.
    for (const picture of copies) {
      const copy = picture.size > share ? await shrink(picture, side) : null;
      next.push(copy && copy.size < picture.size ? new File([copy], picture.name, { type: copy.type }) : picture);
    }
    copies = next;
    if (fits(copies)) return copies;
  }
  return null;
}

/** One picture of a video, from near its start. Null when this browser cannot show the video: not each one reads each MOV. */
export async function stillOf(video: Blob): Promise<Blob | null> {
  const url = URL.createObjectURL(video);
  const player = document.createElement('video');
  try {
    player.muted = true;
    player.playsInline = true;
    player.preload = 'auto';
    const heard = (event: string) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('late')), STILL_WAIT_MS);
        const end = (done: () => void) => () => (clearTimeout(timer), done());
        player.addEventListener(event, end(resolve), { once: true });
        player.addEventListener(
          'error',
          end(() => reject(new Error('not read'))),
          { once: true },
        );
      });
    const loaded = heard('loadeddata');
    player.src = url;
    // A phone can load no picture of a video that never played.
    void player.play()?.catch(() => {});
    await loaded;
    player.pause();
    // The first picture is often black.
    const seeked = heard('seeked');
    player.currentTime = Number.isFinite(player.duration) ? Math.min(0.5, player.duration / 2) : 0.1;
    await seeked;
    return await drawn(player, { width: player.videoWidth, height: player.videoHeight, side: STILL_SIDE });
  } catch {
    return null;
  } finally {
    player.removeAttribute('src');
    player.load?.();
    URL.revokeObjectURL(url);
  }
}
