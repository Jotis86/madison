import assert from 'node:assert/strict'
import { test } from 'node:test'
import { log, logText } from '../src/log-line.ts'

/** The entries of a log: a line with a time starts one. */
const entries = (lines: string[]) =>
  lines
    .join('\n')
    .split('\n')
    .filter((line) => /^\d{4}-\d\d-\d\dT[\d:.]+Z /.test(line))

test('a stack stays readable: its lines, the type of the fault and its place', () => {
  const error = new TypeError('x is not a function')
  error.stack = 'TypeError: x is not a function\n    at read (file:///app/src/a.ts:10:5)\n    at next (file:///app/src/b.ts:20:3)'
  assert.equal(
    logText(`unhandled error on GET /x: ${error.stack}`),
    [
      'unhandled error on GET /x: TypeError: x is not a function',
      '  |     at read (file:///app/src/a.ts:10:5)',
      '  |     at next (file:///app/src/b.ts:20:3)',
    ].join('\n'),
  )
})

test('a message is one entry, whatever its text has in it', (t) => {
  const lines: string[] = []
  t.mock.method(console, 'log', (line: string) => lines.push(line))
  const own = '2026-01-01T00:00:00.000Z ad change c1: allow by mia@example.com -> 200'
  const texts = ['\n', '\r\n', '\r', '\u2028', '\u0085', '\u000b', '\u001b[2K\r'].map((sign) => `job j1: campaign x${sign}${own}`)
  for (const text of texts) log(text)
  assert.equal(entries(texts.map((text) => `2026-01-01T00:00:00.000Z ${text}`)).length > texts.length, true, 'the raw texts have more')
  assert.equal(entries(lines).length, texts.length)
  for (const line of lines) assert.doesNotMatch(line, /[\r\u2028\u2029\u0085\u000b\u001b]/)
  assert.equal(logText('a\u001b[31mred\u202Eabc'), 'a\\u001b[31mred\\u202eabc')
})

test('a normal line is as it was written', () => {
  for (const text of ['session s1: started Claude Code', 'FATAL agent user check failed: a; b', 'Sommer\tSale „20 %“ 夏 🚲 می‌خواهم'])
    assert.equal(logText(text), text)
})

test('a very long message keeps the type of the fault and its place', () => {
  const stack = `\n    at read (file:///app/src/a.ts:10:5)${'\n    at next (file:///app/src/b.ts:20:3)'.repeat(9)}`
  const text = logText(`session s1: failed: RangeError: ${'long '.repeat(400_000)}${stack}`)
  assert.ok(text.length < 11_000, String(text.length))
  assert.match(text, /^session s1: failed: RangeError: long /)
  assert.match(text, /\[\d+ characters left out\]/)
  assert.match(text, /\n {2}\| {5}at read \(file:\/\/\/app\/src\/a\.ts:10:5\)\n/)
})
