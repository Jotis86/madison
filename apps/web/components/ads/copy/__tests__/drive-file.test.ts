import { describe, expect, it } from 'vitest';

import { driveFileOf } from '../drive-file';

const ID = 'Example-id_of-a-file-0123456789';
const FILE = {
  player: `https://drive.google.com/file/d/${ID}/preview`,
  picture: `https://drive.google.com/thumbnail?id=${ID}&sz=w600`,
  page: `https://drive.google.com/file/d/${ID}/view`,
};

describe('driveFileOf', () => {
  it.each([
    `https://drive.google.com/file/d/${ID}`,
    `https://drive.google.com/file/d/${ID}/`,
    `https://drive.google.com/file/d/${ID}/view?usp=sharing#x`,
    `https://drive.google.com/file/u/1/d/${ID}/view`,
    `https://drive.google.com/u/1/file/d/${ID}/preview`,
    `https://drive.google.com/open?id=${ID}`,
    `https://drive.google.com/uc?export=download&id=${ID}`,
    `https://drive.usercontent.google.com/download?id=${ID}&export=download&confirm=t`,
    `https://drive.usercontent.google.com/u/0/uc?id=${ID}&export=download`,
  ])('makes the same addresses from %s', (link) => {
    expect(driveFileOf(link)).toEqual(FILE);
  });

  it('keeps the key that an old shared file needs, and nothing else of the link', () => {
    const file = driveFileOf(`https://drive.google.com/file/d/${ID}/view?resourcekey=0-ab_C&usp=sharing&next=https://example.com`);
    expect(file).toEqual({
      player: `${FILE.player}?resourcekey=0-ab_C`,
      picture: `${FILE.picture}&resourcekey=0-ab_C`,
      page: `${FILE.page}?resourcekey=0-ab_C`,
    });
  });

  it.each([
    ['another host that ends the same way', `https://evil-drive.google.com/file/d/${ID}/view`],
    ['another host that starts the same way', `https://drive.google.com.example.com/file/d/${ID}/view`],
    ['a host that has it as its last part', `https://example.com/drive.google.com/file/d/${ID}/view`],
    ['another host of Google', `https://docs.google.com/file/d/${ID}/view`],
    ['the host with a dot at its end', `https://drive.google.com./file/d/${ID}/view`],
    ['no https', `http://drive.google.com/file/d/${ID}/view`],
    ['a port', `https://drive.google.com:8443/file/d/${ID}/view`],
    ['a user name', `https://a@drive.google.com/file/d/${ID}/view`],
    ['the host as a user name', `https://drive.google.com@example.com/file/d/${ID}/view`],
    ['a backslash', `https://drive.google.com\\@example.com/file/d/${ID}/view`],
    ['an id in the path and in the query', `https://drive.google.com/file/d/${ID}/view?id=${ID}`],
    ['two ids', `https://drive.google.com/uc?id=${ID}&id=Another-id-of-a-file`],
    ['no id', 'https://drive.google.com/uc?export=download'],
    ['an empty id', 'https://drive.google.com/uc?id='],
    ['a short id', 'https://drive.google.com/uc?id=abc'],
    ['a long id', `https://drive.google.com/uc?id=${'a'.repeat(129)}`],
    ['an id with a path in it', `https://drive.google.com/uc?id=${ID}/../../x`],
    ['an id with a coded slash', `https://drive.google.com/file/d/${ID}%2F..%2Fx/view`],
    ['an id with a question mark', `https://drive.google.com/uc?id=${ID}%3Fa=b`],
    ['an id with a line end', `https://drive.google.com/uc?id=${ID}%0A`],
    ['more after the page of the file', `https://drive.google.com/file/d/${ID}/view/x`],
    ['a folder', `https://drive.google.com/drive/folders/${ID}`],
    ['a folder with an id in the query', `https://drive.google.com/drive/folders?id=${ID}`],
    ['two keys', `https://drive.google.com/uc?id=${ID}&resourcekey=0-a&resourcekey=0-b`],
    ['a strange key', `https://drive.google.com/uc?id=${ID}&resourcekey=0-a%26x=y`],
  ])('is not a file of Drive for us: %s', (_what, link) => {
    expect(driveFileOf(link)).toBeNull();
  });

  // The frame has `allow-same-origin`. That is safe only because its address can have no other host, and never our own.
  it('no link brings another host or another page into the frame', () => {
    const parts = ['..', '/', '\\', '?', '#', '@', '%2f', '%5c', ':', '.example.com', '//example.com', '\n', ' ', '&', '=', ID, 'é'];
    const seen = new Set<string>();
    let made = 0;
    for (const one of parts)
      for (const two of parts)
        for (const link of [
          `https://drive.google.com${one}${two}/file/d/${ID}/view`,
          `https://drive.google.com/file/d/${one}${two}/view`,
          `https://drive.google.com/file/d/${ID}${one}${two}`,
          `https://drive.google.com/uc?id=${one}${two}`,
          `https://drive.google.com/uc?id=${ID}&resourcekey=${one}${two}`,
        ]) {
          seen.add(link);
          const file = driveFileOf(link);
          if (!file) continue;
          made += 1;
          expect(file.player).toMatch(
            /^https:\/\/drive\.google\.com\/file\/d\/[A-Za-z0-9_-]{10,128}\/preview(?:\?resourcekey=[A-Za-z0-9_-]+)?$/,
          );
          const player = new URL(file.player);
          expect([player.origin, player.username, player.hash]).toEqual(['https://drive.google.com', '', '']);
        }
    // Without different links, and without some that make a frame, this proves nothing.
    expect(seen.size).toBeGreaterThan(1_000);
    expect(made).toBeGreaterThan(20);
  });
});
