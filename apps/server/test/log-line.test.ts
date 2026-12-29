import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { inspect } from 'node:util'
import { log, logText, takeConsole, wholeError } from '../src/log-line.ts'
import { headerKeys, keepOutOfLog, keysIn } from '../src/runtime/program-lines.ts'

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

/** Made-up keys: two shapes, put together here, and one with no shape, which the log knows. */
const KNOWN = 'a key of an own endpoint'.replaceAll(' ', '.')
const KEYS = [['AI', 'za', 'F4ke_'.repeat(7)].join(''), ['sk', 'proj', 'f4ke'.repeat(12)].join('-'), KNOWN]

test('a key is masked wherever it stands in a line, and the rest of the line stays', () => {
  keepOutOfLog(KNOWN)
  for (const key of KEYS) {
    assert.equal(logText(`job j1: refused with ${key}, try 2 of 3`), 'job j1: refused with ***, try 2 of 3')
    assert.equal(logText(`failed\n    at read (${key})`), 'failed\n  |     at read (***)')
  }
})

test('a key is masked also as a part of an address, inside JSON and between quotes', () => {
  // Made up, with the signs that these forms change.
  const key = ['made/up+key', 'with"quote', 'and\\stroke'].join('=')
  keepOutOfLog(key)
  const inAddress = encodeURIComponent(key)
  for (const text of [
    `GET https://models.example.com/v1?at=${inAddress}&page=2`,
    `GET https://models.example.com/v1?at=${inAddress.replace(/%../g, (code) => code.toLowerCase())}&page=2`,
    JSON.stringify({ sent: key, page: 2 }),
    inspect({ sent: key, page: 2 }),
  ]) {
    const line = logText(text)
    for (const part of ['made', 'quote', 'stroke']) assert.ok(!line.includes(part), line)
    assert.match(line, /\*\*\*.*\b2\b/)
  }
})

test('a key is masked in each way in which a program can write it', () => {
  // Made up, with the signs that some of these ways change and others do not.
  const key = ['way/one two+(x)!*', "'~<&>=#end.of.it"].join('')
  keepOutOfLog(key)
  const question = new URL('https://models.example.com/v1')
  question.search = `?at=${key}`
  const path = new URL('https://models.example.com/')
  path.pathname = key
  const inPage = (signs: RegExp) =>
    JSON.stringify({ sent: key }).replace(signs, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, '0')}`)
  const ways = {
    'a form': `at=${new URLSearchParams({ at: key }).toString().slice(3)}&page=2`,
    'the question of an address': question.href,
    'JSON inside JSON': JSON.stringify({ body: JSON.stringify({ sent: key }) }),
    'JSON for a page': inPage(/[<>&]/g),
    'JSON with more codes': inPage(/[<>&'=]/g),
    'JSON with codes for slashes': JSON.stringify({ sent: key }).replaceAll('/', '\\/'),
  }
  for (const [way, text] of Object.entries(ways)) {
    const line = logText(text)
    assert.ok(line.includes('***'), `${way}: ${line}`)
    for (const part of ['way', 'one', 'two', 'end.of.it']) assert.ok(!line.includes(part), `${way}: ${line}`)
  }
  const plain = 'path/one two<x>end.of.it'
  keepOutOfLog(plain)
  const line = logText(new URL(`https://models.example.com/${plain}`).href)
  assert.equal(line, 'https://models.example.com/***')
})

test('a key is masked where a program codes only some of its signs, codes them twice, or leaves out the signs that fill it up', () => {
  // Made up, in the usual signs of a coded value.
  const [first, last] = ['bWFk/ZS51', 'cC5rZXk']
  const key = `${[first, last].join('+')}==`
  keepOutOfLog(key)
  const whole = encodeURIComponent(key)
  for (const text of [
    `${[first, last].join('%2B')}%3D%3D`,
    key.replace('/', '%2F'),
    encodeURIComponent(whole),
    encodeURIComponent(whole.replace(/%../g, (code) => code.toLowerCase())),
    [first, last].join('+'),
    [first, last].join('%2B').replace('/', '%2F'),
  ])
    assert.equal(logText(`sent ${text}, try 2`), 'sent ***, try 2', text)
})

test('a key with several lines is masked also where its lines stand apart', () => {
  const lines = ['-----BEGIN MADE UP-----', 'the.first.line.of.it', 'the.other.line.of.it', '-----END MADE UP-----']
  keepOutOfLog(lines.join('\n'))
  const text = logText(inspect({ settings: { sent: lines.join('\n') } }))
  for (const line of lines.slice(1, 3)) assert.ok(!text.includes(line), text)
  assert.equal(logText(`read ${lines[1]}, then stopped`), 'read ***, then stopped')
})

test('the headers of a login: each word before the key, each cookie, and no usual value', () => {
  const key = 'made.up.value.3'
  assert.deepEqual(headerKeys({ Authorization: `ApiKey ${key}` }), [`ApiKey ${key}`, key])
  assert.deepEqual(headerKeys({ 'X-Auth': key, 'X-Api-Key': 'letters' }), [key, 'letters'])
  assert.deepEqual(headerKeys({ 'X-Auth': 'onlylettersinthiskey' }), ['onlylettersinthiskey'])
  assert.deepEqual(headerKeys({ Cookie: `sid=${key}; theme=dark` }), [`sid=${key}; theme=dark`, key])
  assert.deepEqual(
    headerKeys({
      'X-Auth-Url': 'https://login.example.com/start',
      'X-Auth-Mode': 'disabled',
      'X-Auth-Id': '5f0c6a523a2e4d0b',
      'X-Goog-User-Project': 'acme-prod-1',
      'X-Account': '1234567890',
      'X-Workspace': 'acme-prod-1',
      'anthropic-beta': 'made-up-2026-01-01',
    }),
    [],
  )
})

test('a setting that is a number or a switch stops nothing', () => {
  assert.deepEqual(keysIn({ PORT: 3000, DEBUG: true, NOTHING: null, LIST: ['a'], SHOP_TOKEN: 1234567890 }), ['1234567890'])
  assert.deepEqual(headerKeys({ 'X-Retries': 5, 'X-Api-Key': 1234567890, 'X-Flag': false, 'X-None': null }), ['5', '1234567890'])
})

test('the settings that hold a key are known by their names, and a path, an address or a number is not a key', () => {
  const key = 'made.up.value.1'
  for (const name of [
    'OPENAI_API_KEY',
    'MADISON_AGENT_TOKEN',
    'ACME_AUTH',
    'ACME_BEARER',
    'ACME_CREDENTIALS',
    'SMTP_PASS',
    'PGPASSWORD',
    'APIKEY',
    'acme_api_key',
    'GITHUB_PAT',
    'TS_AUTHKEY',
    'SMTP_PWD',
    'AWS_CREDS',
  ])
    assert.deepEqual(keysIn({ [name]: ` ${key} ` }), [key], name)
  assert.deepEqual(
    keysIn({
      GOOGLE_APPLICATION_CREDENTIALS: '/run/keys/google.json',
      ACME_AUTH: 'https://login.example.com/start',
      MADISON_AUTH: 'disabled',
      PWD: '/srv/madison',
      OLDPWD: '/srv',
      SSH_AUTH_SOCK: '/tmp/ssh/agent.1',
      SSH_ASKPASS: '/usr/bin/ask',
      AGENT_ENV_PASS: 'ACME_REPORTS_URL,GH_TOKEN',
      ANTHROPIC_API_KEY_FILE: '/run/keys/anthropic',
      MAX_THINKING_TOKENS: '64000',
      AUTHOR: 'mia-the-author',
      EMPTY_TOKEN: '',
      PATH: '/usr/bin',
    }),
    [],
  )
  const headers = `Authorization: Bearer ${key}\nx-acme: other.value.2\nx-team: marketing\nx-workspace-id: 5f0c6a523a2e4d0b\nx-from: https://example.com/a`
  assert.deepEqual(keysIn({ ANTHROPIC_CUSTOM_HEADERS: headers }), [key, 'other.value.2'])
  // A key can start like a path.
  const likePath = ['/bWFkZS51cA', 'x=='].join('+')
  assert.deepEqual(keysIn({ ACME_AUTH: likePath }), [likePath])
})

test('a key is masked before a long message loses its middle', () => {
  keepOutOfLog(KNOWN)
  for (const key of KEYS)
    for (const middle of [3_000, 40_000]) {
      const text = logText(`${'x '.repeat(2_990)}${key} ${'m '.repeat(middle)}${key} ${'y '.repeat(1_990)}`)
      assert.ok(text.length < 11_000, String(text.length))
      assert.match(text, /^(?:x )+\*\*\* (?:m )+/)
      assert.match(text, /\*\*\* (?:y )+$/)
      for (const part of [key.slice(0, 8), key.slice(-8)]) assert.ok(!text.includes(part), part)
    }
})

test('the usual lines of the service stay word for word', () => {
  for (const line of [
    'session 3f2b8c1e-9a4d-4c6b-8f1e-2d7a5b9c0e14: started Claude Code',
    'session s1: thread 019a1b2c-3d4e-7f50-8a6b-7c8d9e0f1a2b, call toolu_01AbCdEfGhIjKlMnOpQrStUv',
    'job 5f0c6a523a2e4d0b9d0c0d8b: trimmed to the schema limits: items, proposals',
    'commit 1a2b3c4 not taken back: error: could not revert 9f8e7d6c5b4a39281706f5e4d3c2b1a098765432',
    'agent folder: defaults/ with /home/mia/company on top, merged in /data/live/agent-1f3e',
    'session s1: Write denied: /data/madison/uploads/2026/12/report-final_v2.pdf',
    'mcp proxy: on, the CLI reaches the HTTP MCP servers through 127.0.0.1:8787/mcp-proxy without their tokens',
    'claude login: needed, the token was refused. Claude chats show how to log in, and jobs on Claude wait (docs/user/claude-login.md)',
    'anthropic key: got the one that a person typed in the web app',
    'gemini: the key was replaced: the CLI ends, and its chats with it',
    'callback: POST http://web:3000/api/internal/madison/agent-events?after=1200&limit=50 -> 503',
    'ad change c1: allow by mia@example.com -> 200',
    'company folder: 2026-12-28 10:32, 14 files, 3.5 MB, +12 %, 1.250,00 €, 64000 tokens',
  ])
    assert.equal(logText(line), line)
})

test('a text that the log cannot read is left out, and the service goes on', (t) => {
  const lines: string[] = []
  t.mock.method(console, 'log', (line: string) => lines.push(line))
  for (const text of [{ toString: () => KNOWN }, undefined, null]) log(text as unknown as string)
  assert.equal(lines.length, 3)
  for (const line of lines) assert.match(line, /^\S+Z a line was left out: the log could not take its text$/)
})

test('what other code writes with console.error or console.warn is a line of this log', (t) => {
  const lines: string[] = []
  t.mock.method(console, 'log', (line: string) => lines.push(line))
  const { error, warn } = console
  try {
    takeConsole()
    console.error('the answer: %s', KEYS[0], 7)
    console.warn(`a warning with ${KEYS[1]}`)
  } finally {
    Object.assign(console, { error, warn })
  }
  assert.deepEqual(
    lines.map((line) => line.replace(/^\S+Z /, '')),
    ['the answer: *** 7', 'a warning with ***'],
  )
})

/** A process of its own that logs, does `last`, and would go on for a minute. `key` is known to its log, `shape` only looks like a key. */
function runToTheEnd(last: string) {
  const code = `
    import { endOnUncaughtError, log } from ${JSON.stringify(new URL('../src/log-line.ts', import.meta.url).href)}
    import { keepOutOfLog } from ${JSON.stringify(new URL('../src/runtime/program-lines.ts', import.meta.url).href)}
    const key = ${JSON.stringify(KNOWN)}
    const shape = ['AI', 'za', 'F4ke_'.repeat(7)].join('')
    keepOutOfLog(key)
    endOnUncaughtError()
    setTimeout(() => {}, 60_000)
    function readAnswer() { return new TypeError('refused with ' + key + ' and ' + shape) }
    ${last}`
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30_000,
  })
  assert.ok(!`${stdout}${stderr}`.includes(KNOWN) && !`${stdout}${stderr}`.includes('F4ke_'), 'no key in any output')
  return { status, stdout, stderr }
}

test('an error or a promise that nobody caught is logged with its stack and no key, and the process ends with code 1', () => {
  for (const last of ['setTimeout(() => { throw readAnswer() }, 1)', 'void Promise.reject(readAnswer())', 'throw readAnswer()']) {
    const { status, stdout, stderr } = runToTheEnd(last)
    assert.equal(status, 1, last)
    assert.match(stdout, /^\S+Z FATAL uncaught error: TypeError: refused with \*\*\* and \*\*\*\n {2}\| {5}at readAnswer \(/, last)
    assert.equal(stderr, '', last)
  }
})

test('the cause of an error that nobody caught is in the log, with no key', () => {
  const { status, stdout } = runToTheEnd(
    "throw new TypeError('fetch failed', { cause: Object.assign(readAnswer(), { code: 'ECONNREFUSED' }) })",
  )
  assert.equal(status, 1)
  assert.match(stdout, /^\S+Z FATAL uncaught error: TypeError: fetch failed\n/)
  assert.match(stdout, /\[cause\]: TypeError: refused with \*\*\* and \*\*\*\n/)
  assert.match(stdout, /ECONNREFUSED/)
})

test('an error shows its stack, its code, each cause and each part, and none of its other fields', () => {
  const deep = [4, 3, 2, 1].reduce<Error | undefined>((cause, at) => new Error(`cause ${at}`, { cause }), undefined)
  const error = Object.assign(new AggregateError([new Error('part one'), new Error('part two')], 'all failed', { cause: deep }), {
    code: 'ECONNREFUSED',
    stdout: 'a whole answer',
    config: { headers: { from: 'mia@example.com' } },
  })
  const text = wholeError(error)
  assert.match(text, /^AggregateError: all failed\n +at /)
  assert.match(text, /\ncode: ECONNREFUSED\n/)
  for (const said of ['cause 1', 'cause 2', 'cause 3', 'cause 4']) assert.ok(text.includes(`[cause]: Error: ${said}\n`), text)
  for (const said of ['part one', 'part two']) assert.ok(text.includes(`[part]: Error: ${said}\n`), text)
  assert.doesNotMatch(text, /whole answer|mia@/)
  const circle: Error = new Error('round')
  circle.cause = circle
  assert.equal(wholeError(circle).split('Error: round').length, 2)
  assert.equal(wholeError({ status: 3, body: 'a whole answer' }), 'a thrown object: no message')
  assert.equal(wholeError('a text'), 'a text')
  assert.equal(wholeError(undefined), 'undefined')
})

test('an error that cannot be read is told all the same', () => {
  const refuses = () => {
    throw new Error('no')
  }
  const closed = new Proxy(new Error('x'), { get: refuses, getPrototypeOf: refuses, ownKeys: refuses })
  assert.equal(wholeError(closed), 'a thrown object: no message')
  const own = Object.assign(new Error('seen'), { [inspect.custom]: refuses })
  assert.match(wholeError(own), /^Error: seen\n/)
})

test('the service leads the console and an error that nobody caught through its log from its first step', () => {
  // The first step of the service reads its env file: here it says something and fails. The setting names the key.
  const before = `process.loadEnvFile = () => {
    console.error('other code with ' + process.env.MADE_UP_TOKEN)
    throw new Error('no settings for ' + process.env.MADE_UP_TOKEN)
  }`
  const main = new URL('../src/main.ts', import.meta.url).pathname
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(before)}`, main], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: tmpdir(), MADE_UP_TOKEN: KNOWN, MADISON_AGENTD_ENV_FILE: main },
    timeout: 60_000,
  })
  assert.equal(status, 1, stderr)
  assert.match(stdout, /^\S+Z other code with \*\*\*\n\S+Z FATAL uncaught error: Error: no settings for \*\*\*\n/)
  assert.ok(!`${stdout}${stderr}`.includes(KNOWN))
})

test('the last line of a process is written whole, also behind many others', () => {
  const { status, stdout } = runToTheEnd(
    "for (let i = 0; i < 20_000; i++) log('line ' + i)\nthrow new Error('long '.repeat(1_000) + 'last word')",
  )
  assert.equal(status, 1)
  const entry = stdout.slice(stdout.indexOf('FATAL uncaught error'))
  assert.match(entry, /last word\n {2}\| {5}at /)
  assert.ok(stdout.includes('line 19999\n'))
  assert.ok(stdout.endsWith('\n'))
})

test('a process whose log cannot write ends with code 1 all the same', () => {
  for (const write of ["() => { throw new Error('closed') }", '() => true']) {
    const { status } = runToTheEnd(`process.stdout.write = ${write}\nthrow readAnswer()`)
    assert.equal(status, 1, write)
  }
  // Not an error at all, and one that cannot be read.
  for (const thrown of ['null', "{ get stack() { throw new Error('no') } }"])
    assert.equal(runToTheEnd(`setTimeout(() => { throw ${thrown} }, 1)`).status, 1, thrown)
})
