import { describe, expect, it } from 'vitest';

import { mediaAddress } from '../media-address';

describe('mediaAddress', () => {
  it.each([
    'https://cdn.example.com/a.mp4',
    'https://home.example.com/a.mp4',
    'https://notfritz.box/a.mp4',
    'https://cdn.example.com:8443/a.mp4?part=1&size=2#t=3',
    'https://drive.usercontent.google.com/download?id=example&export=download&confirm=t',
  ])('takes %s as it is', (address) => {
    expect(mediaAddress(address)).toBe(address);
  });

  it.each([
    ['no https', 'http://cdn.example.com/a.mp4'],
    ['a script', 'javascript:alert(1)'],
    ['data', 'data:video/mp4;base64,AAAA'],
    ['a blob', 'blob:https://cdn.example.com/1'],
    ['a file', 'file:///a.mp4'],
    ['a path of our own page', '/api/brain/asset?path=assets/a.png'],
    ['no scheme', '//cdn.example.com/a.mp4'],
    ['a user name', 'https://a@cdn.example.com/a.mp4'],
    ['a password', 'https://a:b@cdn.example.com/a.mp4'],
    ['a space before it', ' https://cdn.example.com/a.mp4'],
    ['a line end in it', 'https://cdn.example.com/a\n.mp4'],
    ['a backslash', 'https:\\\\cdn.example.com\\a.mp4'],
    ['a backslash in the host', 'https://cdn.example.com\\@example.net/a.mp4'],
    ['this computer', 'https://localhost/a.mp4'],
    ['a name below localhost', 'https://a.localhost/a.mp4'],
    ['a name with no dot', 'https://printer/a.mp4'],
    ['a name with only a dot at its end', 'https://printer./a.mp4'],
    ['a name of the own network', 'https://nas.local/a.mp4'],
    ['the same with a dot at its end', 'https://nas.local./a.mp4'],
    ['the same with two dots at its end', 'https://nas.local../a.mp4'],
    ['a name of a home network', 'https://nas.home/a.mp4'],
    ['a name of a company network', 'https://files.corp/a.mp4'],
    ['an intranet name', 'https://files.intranet/a.mp4'],
    ['a name with the usual end of a router', 'https://nas.localdomain/a.mp4'],
    ['the name of a router', 'https://fritz.box/a.mp4'],
    ['a name below it', 'https://nas.fritz.box/a.mp4'],
    ['an internal name', 'https://metadata.google.internal/a.mp4'],
    ['numbers', 'https://192.168.0.1/a.mp4'],
    ['one number', 'https://2130706433/a.mp4'],
    ['a hexadecimal number', 'https://0x7f.1/a.mp4'],
    ['a long number in brackets', 'https://[::1]/a.mp4'],
    ['not a text', 7],
    ['nothing', null],
  ])('refuses %s', (_why, address) => {
    expect(mediaAddress(address)).toBeNull();
  });
});
