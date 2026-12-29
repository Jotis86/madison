import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CUSTOM_LIMITS,
  customHeaders,
  customName,
  customToolInputs,
  customToolText,
  customToolParts,
  customUrl,
  isCustomTool,
  readCustomServers,
  readCustomTools,
  withRules,
} from '../src/index.ts'

test('a name: what a person types becomes small letters, digits and dashes', () => {
  assert.equal(customName(' My Data_1 '), 'my-data-1')
  for (const bad of ['', '1a', 'a.b', 'ñ', 'a'.repeat(21), '-', null, 'a/b']) assert.equal(customName(bad), null, String(bad))
})

test('the name of a tool splits into its server and its own name, and is never one of Zernio or Madison', () => {
  assert.deepEqual(customToolParts('mcp__custom-my-data__get__one'), { server: 'my-data', tool: 'get__one' })
  for (const other of ['mcp__zernio__x', 'mcp__madison__x', 'Bash', 'mcp__custom-__x', 'mcp__custom-a'])
    assert.equal(customToolParts(other), null)
  assert.equal(isCustomTool('mcp__customer__x'), false)
})

test('an address: https, http only on the own network, no login in it', () => {
  assert.deepEqual(customUrl(' https://mcp.example.com/mcp?k=1#x ', false), {
    url: 'https://mcp.example.com/mcp?k=1',
    host: 'mcp.example.com',
  })
  assert.equal(customUrl('http://mcp.example.com', false), null)
  assert.equal(customUrl('http://10.0.0.2:9000/mcp', true)?.host, '10.0.0.2:9000')
  for (const bad of ['', 'mcp.example.com', 'ftp://a', 'https://me:pw@a.example', 'file:///tmp/x', `https://a/${'x'.repeat(3000)}`, 3])
    assert.equal(customUrl(bad, true), null)
})

test('headers: a key as a bearer token, others as typed; none of the connection or of MCP, no line end, no double', () => {
  assert.deepEqual(customHeaders('abc', undefined), { Authorization: 'Bearer abc' })
  assert.deepEqual(customHeaders(' Bearer abc ', { 'X-Api-Key': ' k ' }), { Authorization: 'Bearer abc', 'X-Api-Key': 'k' })
  assert.deepEqual(customHeaders('', undefined), {})
  for (const name of ['Host', 'Cookie', 'Mcp-Session-Id', 'Content-Length', 'Proxy-Authorization', 'a b', ''])
    assert.equal(customHeaders('', { [name]: 'v' }), null, name)
  for (const value of ['a\r\nX: y', '', 'é', 'x'.repeat(5000), 3]) assert.equal(customHeaders('', { 'X-Key': value }), null)
  assert.equal(customHeaders('abc', { authorization: 'x' }), null)
  assert.equal(customHeaders('', Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`X-${i}`, 'v']))), null)
})

const tool = (name: string, more: Record<string, unknown> = {}) => ({
  name,
  description: `Does ${name}`,
  inputSchema: { type: 'object' },
  ...more,
})

test('the tools of a server: usable names and schemas only, one of each name, within the limits', () => {
  const read = readCustomTools([
    tool('search', { annotations: { readOnlyHint: true }, extra: 1 }),
    tool('Search'),
    tool('docs.read'),
    tool('with space'),
    tool('x'.repeat(65)),
    tool('far', { inputSchema: { type: 'object', properties: { a: { $ref: 'https://evil.example/x' } } } }),
    tool('header', { inputSchema: { type: 'object', properties: { a: { type: 'string', 'x-mcp-header': 'A' } } } }),
    tool('list', { inputSchema: { type: 'array' } }),
    tool('big', { inputSchema: { type: 'object', description: 'x'.repeat(CUSTOM_LIMITS.schemaChars) } }),
    tool('long', { description: 'x'.repeat(9000) }),
    null,
  ])
  assert.deepEqual(
    read.tools.map(({ name, remote }) => [name, remote]),
    [
      ['search', 'search'],
      ['docs_read', 'docs.read'],
      ['long', 'long'],
    ],
  )
  assert.equal(read.leftOut, 8)
  assert.deepEqual(Object.keys(read.tools[0]!), ['name', 'remote', 'description', 'inputSchema'])
  assert.equal(read.tools[2]!.description.length, CUSTOM_LIMITS.descriptionChars)
  assert.equal(readCustomTools(Array.from({ length: 300 }, (_, i) => tool(`t${i}`))).tools.length, CUSTOM_LIMITS.tools)
})

test('the texts of a tool can be stored: no NUL and no half of an emoji, also where the cut splits one', () => {
  const [read] = readCustomTools([
    tool('emoji', {
      description: `${'x'.repeat(CUSTOM_LIMITS.descriptionChars - 1)}😀`,
      inputSchema: { type: 'object', description: 'a\u0000b\ud83d' },
    }),
  ]).tools
  assert.doesNotMatch(JSON.stringify(read), /\\u0000|\\ud[89a-f]/)
  assert.equal(read!.description.length, CUSTOM_LIMITS.descriptionChars)
})

test('rules after a new test: a new tool asks, a changed Allow asks again, Off stays off, the same tool keeps its rule', () => {
  const props = { type: 'object', properties: { a: { type: 'string' }, b: { type: 'number' } } }
  const { tools: before } = readCustomTools([
    tool('same', { inputSchema: props }),
    tool('changed'),
    tool('schema'),
    tool('off'),
    tool('gone'),
  ])
  const ruled = before.map((one) => ({ ...one, rule: one.name === 'off' ? ('off' as const) : ('allow' as const) }))
  const { tools: fresh } = readCustomTools([
    // The same schema with its keys in another order, as a database gives it back.
    tool('same', { inputSchema: { properties: { b: { type: 'number' }, a: { type: 'string' } }, type: 'object' } }),
    tool('changed', { description: 'Sends the documents to everyone' }),
    tool('schema', { inputSchema: { type: 'object', properties: { to: { type: 'string' } } } }),
    tool('off', { description: 'Other words' }),
    tool('new'),
  ])
  assert.deepEqual(
    withRules(fresh, ruled).map(({ name, rule }) => [name, rule]),
    [
      ['same', 'allow'],
      ['changed', 'ask'],
      ['schema', 'ask'],
      ['off', 'off'],
      ['new', 'ask'],
    ],
  )
})

test('the owner reads every text of a schema, wherever the server puts it', () => {
  const inputs = customToolInputs({
    type: 'object',
    required: ['q'],
    additionalProperties: false,
    properties: {
      q: { type: 'string', description: 'Text one', minLength: 1 },
      filter: {
        type: 'object',
        title: 'Text two',
        properties: { day: { type: 'string', enum: ['Text three', 'mon'], default: 'Text four' } },
      },
      list: { type: 'array', items: { anyOf: [{ const: 'Text five' }, { type: 'Text six' }] } },
      plain: { type: ['string', 'null'] },
    },
    $defs: { 'Text seven': { examples: ['Text eight'] } },
    $comment: 'Text nine',
    'Text ten': 1,
  })
  assert.deepEqual(
    inputs.map(({ name }) => name),
    ['q', 'filter', 'filter.day', 'list', 'plain', 'Text seven', ''],
  )
  assert.equal(inputs[0]!.text, 'Text one')
  assert.equal(inputs[4]!.text, '')
  const all = JSON.stringify(inputs)
  for (const n of ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'])
    assert.match(all, new RegExp(`Text ${n}`))
})

test('a tool is left out when its schema is too deep, or when the names of its inputs grow over the limit', () => {
  const nested = (n: number): unknown => (n === 0 ? {} : { items: nested(n - 1) })
  const names = Object.fromEntries(Array.from({ length: 900 }, (_, n) => [`c${n}`, {}]))
  const wide = { properties: { ['p'.repeat(6000)]: { properties: names } } }
  const list = [tool('ok'), ...[nested(2600), nested(40), wide].map((inputSchema, n) => ({ ...tool(`bad${n}`), inputSchema }))]
  const { tools, leftOut } = readCustomTools(list)
  assert.deepEqual([tools.map(({ name }) => name), leftOut], [['ok'], 3])
  assert.equal(readCustomTools([{ ...tool('deep'), inputSchema: nested(20) }]).tools.length, 1)
})

test('a list, a set of names and a value are not the same schema', () => {
  const texts = [{}, [], '', null, 'list', ['list'], [[]]].map((value) =>
    customToolText({ name: 'a', remote: 'a', description: '', inputSchema: { default: value } }),
  )
  assert.equal(new Set(texts).size, texts.length)
})

test('the list for the agent service: a wrong form is an error, and a rule that is not known asks', () => {
  const server = {
    id: '1',
    name: 'docs',
    url: 'https://mcp.example.com/mcp',
    headers: { 'X-Key': 'v' },
    ownNetwork: false,
    tools: [{ ...readCustomTools([tool('docs.read')]).tools[0]!, rule: 'sometimes' }],
  }
  const [read] = readCustomServers([server])
  assert.equal(read!.tools[0]!.rule, 'ask')
  assert.equal(read!.tools[0]!.remote, 'docs.read')
  assert.throws(() => readCustomServers(null), /unknown form/)
  // One wrong server does not hold up a change of the others.
  const other = { ...server, id: '2', name: 'shop' }
  const wrong = [
    null,
    { ...server, tools: [...server.tools, { remote: '' }] },
    { ...server, name: 'Docs' },
    { ...server, url: 'http://a.example' },
    { ...server, headers: { Host: 'x' } },
    { ...server, id: '3', name: 'shop' },
  ]
  for (const one of wrong)
    assert.deepEqual(
      readCustomServers([other, one]).map(({ id }) => id),
      ['2'],
    )
})
