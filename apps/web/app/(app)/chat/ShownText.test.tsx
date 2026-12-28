// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { partsOf } from '@/libs/unseen-signs';
import { ShownText } from './ShownText';
import { StagedFileRow } from './StagedFiles';
import { ArgumentList } from './ToolCall';

afterEach(cleanup);
const shown = (text: string, fileStart = false) => render(<ShownText text={text} fileStart={fileStart} />).container.textContent;

describe('ShownText', () => {
  it.each([
    ['a file in Spanish', 'La campaña de otoño: «más ventas», 25 % y 1 000 €.\r'],
    ['emoji with joiners, a skin colour and a variation sign', 'Hola 👨‍👩‍👧 👩🏽‍💻 🏳️‍🌈 ❤️ 1️⃣ ✔︎'],
    ['Arabic with a mark of direction', 'السعر 10$\u200F فقط'],
    ['Hebrew with a mark of direction', 'מחיר\u200E (USD)'],
    ['Persian with a non-joiner', 'می\u200Cخواهم'],
    ['Hindi with a joiner', 'क्\u200Dष'],
    ['Persian with a non-joiner after a digit', '\u06F5\u200Cام'],
    ['Persian with a non-joiner and a mark of direction', 'می\u200C\u200Fخواهم'],
    ['Arabic with an Arabic mark of direction', 'السعر 10$\u061C فقط'],
    ['Hindi with a non-joiner after a digit', '\u0967\u200Cला'],
    ['Mongolian with a form sign and a vowel separator', 'ᠭ\u180Bᠠ ᠬᠠᠷ\u180Eᠠ ᠨ\u180F'],
    ['Mongolian with a form sign before a separator and a joiner', 'ᠨ\u180B\u180Eᠠ ᠠ\u180B\u200Dᠠ \u200Aᠠ\u200D'],
    ['Thai with places for a line break', 'สวัสดี\u200Bครับ'],
    ['a Japanese name with its own form', '葛\u{E0100}城'],
    ['tabs, line breaks and no-break spaces', '\ta\n\u00A0b\u202Fc'],
    ['an Arabic number sign, which shows', '\u0600١٢٣'],
  ])('leaves %s as it is', (_, text) => {
    expect(shown(text)).toBe(text);
  });

  it.each([
    ['a change of direction', 'pay \u202E001\u202C now', 'pay U+202E001U+202C now'],
    ['a change of direction in Hebrew too', 'שלום\u2067abc\u2069', 'שלוםU+2067abcU+2069'],
    ['letters that do not show, in one mark', 'Hello\u{E0041}\u{E0042}.', 'HelloU+E0041 U+E0042.'],
    ['a space with no width in a word', 'pay\u200Bpal', 'payU+200Bpal'],
    ['a joiner that joins no emoji', 'a\u200Db', 'aU+200Db'],
    ['a joiner at the end of an emoji', '👩\u200D', '👩U+200D'],
    ['a row of variation signs after an emoji', '❤\uFE0F\uFE0F\uFE01', '❤\uFE0FU+FE0F U+FE01'],
    ['a mark of direction in English', 'ab\u200Fc', 'abU+200Fc'],
    ['a row of marks of direction in Hebrew', 'מחיר\u200E\u200F\u200E (USD)', 'מחיר\u200EU+200F U+200E (USD)'],
    ['a non-joiner after an Arabic mark of direction', 'سعر\u061C\u200C\u200C', 'سعر\u061CU+200C U+200C'],
    ['a joiner after a Mongolian separator', 'ᠷ\u180E\u200Dᠠ', 'ᠷ\u180EU+200Dᠠ'],
    ['a row of Mongolian form signs', 'ᠭ\u180B\u180C\u180D\u180Fᠠ', 'ᠭ\u180BU+180C U+180D U+180Fᠠ'],
    ['a row of Mongolian separators', 'ᠷ\u180E\u180E\u180Bᠠ', 'ᠷ\u180EU+180E U+180Bᠠ'],
    ['a line return in a line', 'a\rb', 'aU+000Db'],
    ['a soft hyphen', 'a\u00ADb', 'aU+00ADb'],
  ])('gives the code of %s', (_, text, expected) => {
    expect(shown(text)).toBe(expected);
  });

  it('reads a long text of marks in one pass', () => {
    const start = performance.now();
    expect(shown(`${'\u200F'.repeat(20_000)}א`).startsWith('\u200FU+200F')).toBe(true);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it('gives a code in each row of four signs that do not show, after a letter of any script', () => {
    const signs = [...'\u061C\u200B\u200C\u200D\u200E\u200F\u180B\u180C\u180E\u180F\uFE0E\uFE0F'];
    const rowsOf = (length: number): string[] =>
      length === 0 ? [''] : rowsOf(length - 1).flatMap((row) => signs.map((sign) => row + sign));
    const rows = rowsOf(4);
    expect(rows).toHaveLength(12 ** 4);
    const unmarked = ['a', 'س', '\u06F5', 'क', 'ᠠ', 'ក', 'ท', '👩'].flatMap((letter) =>
      rows.filter((row) => partsOf({ text: `س ${letter}${row}` }).length === 1).map((row) => letter + escape(row)),
    );
    expect(unmarked).toEqual([]);
  });

  it('knows a byte order mark only at the start of a file', () => {
    expect(shown('\uFEFF# Title', true)).toBe('\uFEFF# Title');
    expect(shown('\uFEFF# Title')).toBe('U+FEFF# Title');
    expect(shown('# \uFEFFTitle', true)).toBe('# U+FEFFTitle');
  });
});

it('is in the lines of a staged file, on both sides, and in the names and the values of a call', () => {
  const diff = '--- a/x.md\n+++ b/x.md\n@@ -1,2 +1,2 @@\n \uFEFF# Title\n-old\u200B\n+new\u{E0041}\n';
  const file = { path: 'knowledge/x.md', status: 'modified', additions: 1, deletions: 1, diff } as const;
  const lines = render(<StagedFileRow file={file} defaultOpen />).container.textContent;
  expect(lines).toContain('\uFEFF# Title');
  expect(lines).toContain('oldU+200B');
  expect(lines).toContain('newU+E0041');
  cleanup();
  const call = render(<ArgumentList values={{ 'te\u200Bxt': 'a\u202Eb', list: ['c\u2066d'] }} />).container.textContent;
  expect(call).toBe('teU+200Bxt' + 'aU+202Eb' + 'list' + '["cU+2066d"]');
});
