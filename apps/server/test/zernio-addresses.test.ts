import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ZERNIO_GATEWAY,
  ZERNIO_V2_GATEWAY,
  zernioCallHosts,
  zernioJobDecision,
  zernioNotRun,
  zernioSiteRefusal,
} from '../src/zernio-guard.ts'

const UNREAD = 'an address that Madison cannot read'
const v2 = (operation_id: string, args: Record<string, unknown>) => zernioCallHosts(ZERNIO_V2_GATEWAY, { operation_id, arguments: args })
/** A name for addresses, in a call that is not known to open them. */
const link = (value: unknown, key = 'linkUrl') => v2('updateCampaign', { stage: 'true', body: { [key]: value } })
/** The same text in a read that opens its address. */
const opened = (value: unknown) => v2('createConversionAudit', { body: { url: value } })
/** The host that a URL parser finds, with `https://` in front of a text that has no scheme. */
const parsed = (text: string): string => {
  try {
    const address = text.trim()
    return new URL(/^https?:[\\/]/i.test(address) ? address : `https://${address.replace(/^[\\/]+/, '')}`).hostname
  } catch {
    return UNREAD
  }
}

const NUMBER = '203.0.113.7'
const V6 = '[2001:db8::1]'

/** One address in each form, and its host. */
const ONE: readonly (readonly [string, string])[] = [
  // Slashes before the name.
  ['b.example/p', 'b.example'],
  ['/b.example/p', 'b.example'],
  ['//b.example/p', 'b.example'],
  ['///b.example/p', 'b.example'],
  ['\\b.example/p', 'b.example'],
  ['\\\\b.example/p', 'b.example'],
  ['/\\b.example/p', 'b.example'],
  ['\\/\\b.example\\p', 'b.example'],
  // Schemes.
  ['https://b.example/p', 'b.example'],
  ['HTTPS:/b.example/p', 'b.example'],
  ['https:\\b.example/p', 'b.example'],
  ['b.example://a.example/p', 'b.example'],
  ['mailto:me@b.example', 'b.example'],
  // Numbers.
  [`${NUMBER}/p`, NUMBER],
  ['3405803783', NUMBER],
  ['3405803783/p?d=1', NUMBER],
  ['/3405803783/p', NUMBER],
  ['3405803783:443', NUMBER],
  ['0xCB007107/p', NUMBER],
  ['0xcb.0.113.7', NUMBER],
  ['031300070407/p', NUMBER],
  ['0313.0.0161.07/p', NUMBER],
  ['203.28935/p', NUMBER],
  [`${V6}/p`, V6],
  [`/${V6}/p`, V6],
  [`${V6}:443/p`, V6],
  [`me@${V6}/p`, V6],
  ['[::ffff:1.2.3.4]', '[::ffff:102:304]'],
  // Coded signs, other dots and other scripts.
  ['b%2Eexample/p', 'b.example'],
  ['b%2eexample', 'b.example'],
  ['%62.example', 'b.example'],
  ['b%E3%80%82example/p', 'b.example'],
  ['%33405803783/p', NUMBER],
  ['b\u3002example/p', 'b.example'],
  ['b\uff0eexample/p', 'b.example'],
  ['b\uff61example/p', 'b.example'],
  ['\uff42.example/p', 'b.example'],
  ['b\u00fccher.example/p', 'xn--bcher-kva.example'],
  ['\uff13405803783', NUMBER],
  // A port, a name before "@", and the ends of a name.
  ['b.example:8443/p', 'b.example'],
  ['me@b.example/p', 'b.example'],
  ['a.example@b.example/p', 'b.example'],
  ['a.example:x@b.example', 'b.example'],
  ['a@b@c.example', 'c.example'],
  ['a.example/@b.example', 'a.example'],
  ['b.example?d=1', 'b.example'],
  ['b.example#p', 'b.example'],
  ['b.example.', 'b.example.'],
  ['.b.example/p', '.b.example'],
  ['{x}.b.example/p', '{x}.b.example'],
  ['{x.b.example/p', '{x.b.example'],
  ['{{x}.b.example/p', '{{x}.b.example'],
  ['b.example{x}', 'b.example{x}'],
  ['b.example{x', 'b.example{x'],
  ['b.example{{a.b}}/p', 'b.example{{a.b}}'],
  // Signs that show nothing.
  [' b.example/p ', 'b.example'],
  ['\u00a0b.example/p', 'b.example'],
  ['\ufeffb.example/p', 'b.example'],
  ['b.exa\u00admple/p', 'b.example'],
  ['b.example\u200b/p', 'b.example'],
  ['b.exam\tple/p', 'b.example'],
  ['b.example\n.c.example/p', 'b.example.c.example'],
  ['b.co\nm/p', 'b.com'],
  ['b.co\ufeffm/p', 'b.com'],
  // A file name looks like a name.
  ['a.png', 'a.png'],
  ['/about.html', 'about.html'],
]

/** Looks like an address, and no parser reads it. */
const NOT_READ = [
  '300.1.1.1/p',
  '2001:db8::1/p',
  '[2001:db8::1/p',
  '99999999999/p',
  '/99999999999/p',
  'b.example:x/p',
  'b.example%/p',
  'b%2Fexample/p',
  '<b.example>',
  '\u0000b.example/p',
  'http:b.example/p',
  'tel:+34600000000',
  'urn:b.example/p',
]

/** No public site: a path, a name with no dot, an id, a template. */
const NO_SITE = [
  '/',
  '//',
  '#prices',
  '?ref=a.example',
  '/pricing',
  '/pricing/plans?ref=a.example',
  '/a/b.png',
  'pricing',
  'shoes/men',
  'localhost:3000/p',
  '120',
  '/2026/shoes',
  '123456789012345678',
  'act_1234567890',
  '507f1f77bcf86cd799439011',
  'customers/123/assets/456',
  'gid://shop/Product/1',
  'urn:li:share:7100',
  '{lpurl}',
  '{lpurl}?utm_source=google&v=1.2',
  '{{campaign.picture}}',
  '{{campaign.picture}}?v=1.2',
  '{{product.url | escape}}',
  '{{ product.url }}',
  '{keyword:shoes}',
  '{ifmobile:m}',
  '',
  ' ',
]

test('each form of an address has the host that a URL parser reads, under every name for an address', () => {
  for (const [text, host] of ONE) {
    const shown = JSON.stringify(text)
    assert.equal(parsed(text), host, `parser: ${shown}`)
    assert.ok(opened(text).includes(host), `opened: ${shown} ${JSON.stringify(opened(text))}`)
    for (const key of ['url', 'image_url', 'finalUrls', 'fileUri', 'link', 'sitelinks', 'href', 'src'])
      assert.ok(link(text, key).includes(host), `${key}: ${shown} ${JSON.stringify(link(text, key))}`)
    for (const value of [[text], { url: text }, JSON.stringify([text]), JSON.stringify(text)])
      assert.ok(link(value).includes(host), `inside: ${JSON.stringify(value)} ${JSON.stringify(link(value))}`)
  }
})

test('one address has one host', () => {
  // A tab or a line break can also part two addresses.
  for (const [text, host] of ONE) if (!/[\t\n\ufeff]/.test(text.trim())) assert.deepEqual(link(text), [host], JSON.stringify(text))
})

test('what looks like an address and cannot be read counts as one that cannot be read', () => {
  for (const text of NOT_READ) {
    assert.ok(link(text).includes(UNREAD), `${JSON.stringify(text)} ${JSON.stringify(link(text))}`)
    assert.ok(opened(text).includes(UNREAD), `opened: ${JSON.stringify(text)}`)
  }
})

test('a path, an id and a template name no site', () => {
  for (const text of NO_SITE) {
    assert.deepEqual(link(text), [], JSON.stringify(text))
    assert.deepEqual(link(['https://a.example/x', text]), ['a.example'], JSON.stringify(text))
  }
})

test('each address of a list counts, in each form', () => {
  for (const [text, host] of ONE)
    for (const sign of [',', ', ', ';', '|', ' ', '\n', '\r\n'].filter((one) => !one.includes('\n') || !text.includes('\n')))
      assert.ok(link(`a.example/x${sign}${text}`).includes(host), JSON.stringify(`a.example/x${sign}${text}`))
  for (const text of ['a.example/x,\na.example/y', 'https://a.example/x\nhttps://a.example/y', 'a.example/x a.example/y'])
    assert.deepEqual(link(text), ['a.example'], JSON.stringify(text))
  assert.ok(link('https://a.example/x,https://b.co\nm/y').includes('b.com'))
})

test('an address inside a template counts', () => {
  assert.deepEqual(link('{param1:https://a.example/x}'), ['a.example'])
  for (const end of ['/p', '/}']) assert.ok(link(`{${'a'.repeat(1_000)}@b.example${end}`).includes(UNREAD), end)
})

test('each address of a list in braces counts', () => {
  for (const [text, hosts] of [
    ['a.example/{,b.example,c.example/}', ['a.example', 'b.example', 'c.example']],
    ['a.example/{\nb.example/x\n}', ['a.example', 'b.example']],
    ['{a, b.example , c}', ['b.example']],
    ['{/,a.example/}', ['a.example']],
    ['{\n[::1],}', ['[::1]']],
  ] as const)
    for (const host of hosts) assert.ok(link(text).includes(host), `${host}: ${JSON.stringify(text)} ${JSON.stringify(link(text))}`)
})

test('a long list of addresses, each with a line break behind it, is read to its end', () => {
  assert.deepEqual(link(Array.from({ length: 15_000 }, (_, i) => `a.example/${i}\n`)), ['a.example'])
})

test('a number under a name for addresses is read as its text', () => {
  assert.deepEqual(link(3405803783), [NUMBER])
  assert.deepEqual(link([3405803783]), [NUMBER])
  assert.deepEqual(link('[3405803783]'), [NUMBER])
  assert.deepEqual(opened(3405803783), [NUMBER])
  assert.deepEqual(v2('discoverImapSettings', { host: 3405803783 }), [NUMBER])
  assert.deepEqual(link(120), [])
  assert.deepEqual(link(3405803783, 'budget'), [])
})

test('other names and search words stay as they are', () => {
  for (const [text] of ONE.filter(([one]) => !/https?:/i.test(one))) {
    for (const key of ['note', 'headline', 'website', 'urlTags', 'finalUrlSuffix', 'trackingUrlTemplate', 'campaignId'])
      assert.deepEqual(link(text, key), [], `${key}: ${JSON.stringify(text)}`)
    assert.deepEqual(link(text, 'keywords'), [], JSON.stringify(text))
  }
})

test('a job reads no form of an address, and a path or an id does not stop it', () => {
  const job = (linkUrl: string) => zernioJobDecision(ZERNIO_V2_GATEWAY, { operation_id: 'listAdAccounts', arguments: { linkUrl } }).behavior
  for (const [text] of ONE) assert.equal(job(text), 'deny', JSON.stringify(text))
  for (const text of NOT_READ) assert.equal(job(text), 'deny', JSON.stringify(text))
  for (const text of NO_SITE) assert.equal(job(text), 'allow', JSON.stringify(text))
})

test('the check of an SMS registration: the website, and each address in the text on how people sign up', () => {
  const v1 = (args: Record<string, unknown>) => zernioCallHosts(ZERNIO_GATEWAY, { name: 'sms_preflight_sms_registration', arguments: args })
  const website = (value: unknown) => {
    const hosts = v2('checkSmsRegistration', { body: { brand: { website: value } } })
    assert.deepEqual(v1({ brand: { website: value } }), hosts)
    assert.deepEqual(v1({ brand: JSON.stringify({ website: value }) }), hosts)
    return hosts
  }
  for (const [text, host] of ONE) assert.ok(website(text).includes(host), JSON.stringify(text))
  const flow = (value: string) => {
    const hosts = v2('checkSmsRegistration', { body: { campaign: { messageFlow: value } } })
    assert.deepEqual(v1({ campaign: { message_flow: value } }), hosts)
    return hosts
  }
  for (const [text, hosts] of [
    ['People sign up at www.b.example/join.', ['www.b.example']],
    ['Sign up (WWW.b.example), or call us.', ['www.b.example']],
    ['Our page:www.b.example/?d=1', ['www.b.example']],
    ['www.a.example and https://b.example/p, then www.c.example', ['www.a.example', 'b.example', 'www.c.example']],
    ['Go to w\u200bww.b.example\u00a0now', ['www.b.example']],
    ['Go to www.b.exam\u2060ple', ['www.b.example']],
    ['Go to www.a.example@b.example/p', ['b.example']],
    ['https://b.example, our page.', ['b.example']],
    ['{{brand}} asks at www.b.example', ['www.b.example']],
    // With no "www." Zernio opens nothing.
    ['Say JOIN at our store, or on b.example. We answer in 2.5 hours', []],
  ] as const)
    assert.deepEqual(flow(text).sort(), [...hosts].sort(), JSON.stringify(text))
  assert.ok(flow('Go to https://a.example"@b.example/p').includes('b.example'))
  assert.ok(flow('Go to www.b.example%/p').includes(UNREAD))
  // The other texts of a registration stay as they are.
  const rest = {
    sample1: '{{name}}, your order is ready',
    sample2: '{Shop}: 20% off',
    helpMessage: 'Write to help@a.example or www.a.example',
  }
  assert.deepEqual(v2('checkSmsRegistration', { body: { brand: { displayName: 'a.example' }, campaign: rest } }), [])
  // The same names in another call.
  assert.deepEqual(v2('updateCampaign', { stage: 'true', body: { website: 'b.example', messageFlow: 'www.b.example' } }), [])
})

test('a refusal says in one sentence which form goes through', () => {
  const site = zernioSiteRefusal('This page of b.example was left out.')
  assert.ok(site.startsWith(zernioNotRun('This page of b.example was left out.')))
  assert.match(
    site,
    / For a page of a site that this run may open, send the full address that starts with https:\/\/; an address of any other site is refused in every form\.$/,
  )
  // A job sends no address in any form, so its text names none.
  const job = (args: Record<string, unknown>) => {
    const decision = zernioJobDecision(ZERNIO_V2_GATEWAY, { operation_id: 'listAdAccounts', arguments: args })
    return decision.behavior === 'deny' ? decision.message : 'allowed'
  }
  for (const linkUrl of ['/about.html', '3405803783', 'https://a.example/about.html']) {
    assert.match(
      job({ limit: 5, linkUrl }),
      /^A job sends no web address to Zernio: call listAdAccounts again without the value, .* or put it in the argument/,
    )
    assert.doesNotMatch(job({ limit: 5, linkUrl }), /https/)
  }
  assert.equal(job({ limit: 5 }), 'allowed')
})

test('long texts of odd forms take a short time', () => {
  const started = performance.now()
  for (const text of [
    `${'{'.repeat(998)}/ `.repeat(1_000),
    '/'.repeat(1_000_000),
    `${'{'.repeat(500)}a${'{'.repeat(490)}/ `.repeat(1_000),
    `${'{a}'.repeat(330)}/ `.repeat(1_000),
    `www.${'.'.repeat(1_000_000)}x`,
    'www.b '.repeat(200_000),
    `${'.'.repeat(998)}x `.repeat(1_000),
    `${'%2E'.repeat(330)} `.repeat(1_000),
    '3405803783,'.repeat(100_000),
    'b.example\n'.repeat(100_000),
  ]) {
    link(text)
    v2('checkSmsRegistration', { body: { brand: { website: text }, campaign: { messageFlow: text } } })
  }
  assert.ok(performance.now() - started < 5_000, `${performance.now() - started} ms`)
})
