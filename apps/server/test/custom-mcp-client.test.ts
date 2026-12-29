// Madison's MCP client for a person's own servers, against a stand-in server: both kinds of versions, and servers that are slow,
// dead, too large, hostile, or that lead somewhere else.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { test } from 'node:test'
import { type ClientOptions, CustomMcpClient, McpProblem, type Target } from '../src/custom-mcp-client.ts'
import { type AddressRules, lookupFor } from '../src/custom-mcp-address.ts'
import { type FakeOptions, fakeMcp, KEY } from './custom-mcp-fake.ts'

const soon = (ms = 5_000) => AbortSignal.timeout(ms)
const target = (url: string, more: Partial<Target> = {}): Target => ({
  url,
  headers: { Authorization: `Bearer ${KEY}` },
  ownNetwork: true,
  ...more,
})
/**
 * A client with a fixed name lookup that knows no name. For a server on the own network the address check looks up the names of
 * Madison's services: with the lookup of the computer, a slow name server would fail these tests.
 */
const clientOf = (to: Target, opts: ClientOptions = {}) =>
  new CustomMcpClient(to, { resolve: async (host) => Promise.reject(new Error(`no address for ${host}`)), ...opts })
const problem = (name: string) => (err: unknown) => {
  assert.ok(err instanceof McpProblem, String(err))
  assert.equal(err.problem, name)
  return true
}
/** A stand-in server for one test, closed at its end. */
async function open(t: { after(fn: () => Promise<void>): void }, opts: FakeOptions = {}) {
  const fake = await fakeMcp(opts)
  t.after(fake.close)
  return fake
}

for (const version of ['2026-07-28', '2025-11-25', '2025-06-18', '2024-11-05'] as const)
  for (const events of [false, true])
    test(`lists and calls the tools of a server of version ${version}, answered as ${events ? 'an event stream' : 'JSON'}`, async (t) => {
      const fake = await open(t, { version, events, key: KEY })
      const client = clientOf(target(fake.url))
      const tools = (await client.listTools(soon())) as { name: string }[]
      assert.deepEqual(
        tools.map((one) => one.name),
        ['search', 'delete_all'],
      )
      const result = await client.callTool('chat-1', 'search', { q: 'x' }, soon())
      assert.deepEqual(result.content, [{ type: 'text', text: 'three documents' }])
      assert.deepEqual(fake.calls(), [['search', { q: 'x' }]])
      const last = fake.seen.at(-1)!.headers
      assert.equal(last['mcp-protocol-version'], version === '2024-11-05' ? undefined : version)
    })

test('a session of an older version belongs to one chat, and an ended one opens again, with one more try', async (t) => {
  const fake = await open(t, { version: '2025-11-25' })
  const client = clientOf(target(fake.url))
  await client.callTool('a', 'search', { q: '1' }, soon())
  await client.callTool('b', 'search', { q: '2' }, soon())
  await client.callTool('a', 'search', { q: '3' }, soon())
  const used = fake.seen.filter(({ message }) => message.method === 'tools/call').map(({ headers }) => headers['mcp-session-id'])
  assert.deepEqual(used, ['s1', 's2', 's1'])
  fake.state.sessions.clear()
  await client.callTool('a', 'search', { q: '4' }, soon())
  assert.equal(fake.seen.at(-1)!.headers['mcp-session-id'], 's3')
})

test('a server that was down at the first request is asked again which version it speaks', async (t) => {
  let down = true
  const fake = await open(t, { first: (_req, res) => down && (res.writeHead(503).end(), true) })
  const client = clientOf(target(fake.url))
  await assert.rejects(client.listTools(soon()), problem('server_error'))
  down = false
  assert.equal((await client.listTools(soon())).length, 2)
})

test('a call goes out one time: a server that fails or does not answer gets no second one', async (t) => {
  let fail = false
  const fake = await open(t, {
    first: (_req, res, message) => {
      if (message.method !== 'tools/call') return false
      if (fail) res.writeHead(500).end()
      return true
    },
  })
  const client = clientOf(target(fake.url))
  await assert.rejects(client.callTool('a', 'search', {}, soon(300)), problem('timeout'))
  assert.equal(fake.calls().length, 1)
  fail = true
  await assert.rejects(client.callTool('a', 'search', {}, soon()), problem('server_error'))
  assert.equal(fake.calls().length, 2)
})

test('a redirect is not followed, and the key does not go with it', async (t) => {
  const other = await open(t)
  const fake = await open(t, { first: (_req, res) => (res.writeHead(307, { location: other.url }).end(), true) })
  await assert.rejects(clientOf(target(fake.url)).listTools(soon()), problem('redirect'))
  assert.equal(other.seen.length, 0)
})

test('a wrong key, a page that is no MCP server, a missing path, a version that Madison does not know', async (t) => {
  const locked = await open(t, { key: 'another' })
  await assert.rejects(clientOf(target(locked.url)).listTools(soon()), problem('refused_key'))
  const page = await open(t, { first: (_req, res) => (res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Hi</h1>'), true) })
  await assert.rejects(clientOf(target(page.url)).listTools(soon()), problem('not_mcp'))
  const none = await open(t, { first: (_req, res) => (res.writeHead(404).end('no'), true) })
  await assert.rejects(clientOf(target(none.url)).listTools(soon()), problem('not_found'))
  const future = await open(t, {
    first: (_req, res, { id }) => {
      const error = { code: -32022, message: 'no', data: { supported: ['2031-01-01'] } }
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, error }))
      return true
    },
  })
  await assert.rejects(clientOf(target(future.url)).listTools(soon()), problem('version'))
})

test('a dead server and one that never answers', async (t) => {
  const gone = await fakeMcp()
  await gone.close()
  await assert.rejects(clientOf(target(gone.url)).listTools(soon()), problem('unreachable'))
  const silent = createServer((socket) => socket.resume())
  await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r))
  t.after(() => new Promise<void>((r) => silent.close(() => r())))
  const { port } = silent.address() as { port: number }
  const started = Date.now()
  await assert.rejects(clientOf(target(`http://127.0.0.1:${port}/`)).listTools(soon(200)), problem('timeout'))
  assert.ok(Date.now() - started < 2_000)
})

test('a server that answers with another protocol, or closes without an answer, ends the request at once', async (t) => {
  const answers = { '101': 'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n', nothing: '' }
  for (const [name, raw] of Object.entries(answers)) {
    const strange = createServer((socket) => {
      socket.on('error', () => {})
      socket.once('data', () => (raw ? socket.write(raw) : socket.end()))
    })
    await new Promise<void>((r) => strange.listen(0, '127.0.0.1', r))
    t.after(() => new Promise<void>((r) => strange.close(() => r())))
    const { port } = strange.address() as { port: number }
    const started = Date.now()
    await assert.rejects(clientOf(target(`http://127.0.0.1:${port}/`)).listTools(soon()), problem(raw ? 'not_mcp' : 'unreachable'))
    assert.ok(Date.now() - started < 2_000, name)
  }
})

test('the time limit holds for a name lookup that hangs too', async () => {
  const client = clientOf(target('http://slow.example.com/mcp'), { resolve: () => new Promise(() => {}) })
  await assert.rejects(client.listTools(soon(200)), problem('timeout'))
})

test('a lookup of the names of our own services that never answers: the request ends at its limit, and nothing reaches the server', async (t) => {
  const fake = await open(t)
  const asked: string[] = []
  const answers: (() => void)[] = []
  const client = clientOf(target(fake.url), {
    resolve: (host) => {
      asked.push(host)
      return new Promise((resolve) => answers.push(() => resolve([])))
    },
  })
  for (const call of [() => client.listTools(soon(200)), () => client.callTool('a', 'search', { q: '1' }, soon(200))]) {
    const start = performance.now()
    await assert.rejects(call(), problem('timeout'))
    assert.ok(performance.now() - start < 2_000, 'at its limit')
  }
  assert.ok(asked.includes('postgres'), asked.join())
  assert.equal(fake.seen.length, 0)
  // Answers that come too late open nothing either.
  for (const answer of answers) answer()
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(fake.seen.length, 0)
})

test('a server that moves to the new version works again at the next call, and no call is sent two times', async (t) => {
  let moved = false
  const modern = await open(t, { version: '2026-07-28' })
  const fake = await open(t, {
    version: '2025-11-25',
    first: (req, res, message) => {
      if (!moved) return false
      void fetch(modern.url, { method: 'POST', headers: req.headers as Record<string, string>, body: JSON.stringify(message) }).then(
        async (r) => res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text()),
      )
      return true
    },
  })
  const client = clientOf(target(fake.url))
  await client.callTool('a', 'search', { q: '1' }, soon())
  moved = true
  await client.callTool('a', 'search', { q: '2' }, soon()).catch(() => {})
  assert.deepEqual((await client.callTool('a', 'search', { q: '3' }, soon())).content, [{ type: 'text', text: 'three documents' }])
  const sent = fake.calls().map(([, args]) => (args as { q: string }).q)
  assert.deepEqual(sent, ['1', '2', '3'])
})

test('a server that moved to the new version while no chat has a session: the first new chat finds it, also when `initialize` fails in its own way', async (t) => {
  for (const status of [400, 404, 405, 200]) {
    let moved = false
    const modern = await open(t, { version: '2026-07-28' })
    const fake = await open(t, {
      version: '2025-11-25',
      first: (req, res, message) => {
        if (!moved) return false
        const answer = (code: number, text: string) => void res.writeHead(code, { 'content-type': 'application/json' }).end(text)
        if (message.method === 'initialize')
          answer(status, JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'gone' } }))
        else
          void fetch(modern.url, { method: 'POST', headers: req.headers as Record<string, string>, body: JSON.stringify(message) }).then(
            async (r) => answer(r.status, await r.text()),
          )
        return true
      },
    })
    const client = clientOf(target(fake.url))
    await client.callTool('a', 'search', {}, soon())
    moved = true
    await assert.rejects(client.callTool('b', 'search', {}, soon()), McpProblem)
    assert.deepEqual(
      (await client.callTool('c', 'search', {}, soon())).content,
      [{ type: 'text', text: 'three documents' }],
      String(status),
    )
  }
})

test('an error of a tool or an end of the time does not ask an older server for its version again', async (t) => {
  const answers = ['bad input', 'slow', 'gone']
  const fake = await open(t, {
    version: '2025-11-25',
    first: (_req, res, message) => {
      const next = message.method === 'tools/call' ? answers.shift() : undefined
      if (next === undefined) return false
      if (next === 'gone') res.writeHead(500).end()
      if (next === 'bad input')
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: next } }))
      return true
    },
  })
  const client = clientOf(target(fake.url))
  const asked = () => fake.seen.filter(({ message }) => message.method === 'server/discover').length
  assert.equal((await client.callTool('a', 'search', {}, soon())).isError, true)
  await assert.rejects(client.callTool('a', 'search', {}, soon(200)), problem('timeout'))
  assert.equal(asked(), 1)
  await assert.rejects(client.callTool('a', 'search', {}, soon()), problem('server_error'))
  for (let n = 0; n < 3; n++) await client.callTool('a', 'search', {}, soon())
  assert.equal(asked(), 2, 'one more after the 500, and none after a call that works')
})

test('an answer over the size limit stops while it comes in, as JSON and as an event stream', async (t) => {
  for (const events of [false, true]) {
    const fake = await open(t, { events, answer: { content: [{ type: 'text', text: 'x'.repeat(200_000) }] } })
    const client = clientOf(target(fake.url), { readBytes: 50_000 })
    await assert.rejects(client.callTool('a', 'search', {}, soon()), problem('too_large'))
  }
})

test('an event stream in pieces of one byte, with a letter of two bytes, is read', async (t) => {
  const fake = await open(t, {
    first: (_req, res, { id, method }) => {
      if (method !== 'tools/call') return false
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const result = { content: [{ type: 'text', text: 'né' }] }
      const bytes = Buffer.from(
        `data: ${JSON.stringify({ jsonrpc: '2.0', id })}\r\n\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\r\n\r\n`,
      )
      let at = 0
      const next = () => (at < bytes.length ? res.write(bytes.subarray(at, ++at), () => setImmediate(next)) : undefined)
      next()
      return true
    },
  })
  const result = await clientOf(target(fake.url)).callTool('a', 'search', {}, soon())
  assert.deepEqual(result.content, [{ type: 'text', text: 'né' }])
})

// ---- addresses

const at = (address: string, family = address.includes(':') ? 6 : 4) => [{ address, family }]
const resolver = (names: Record<string, string>) => async (host: string) => {
  if (!names[host]) throw Object.assign(new Error('no'), { code: 'ENOTFOUND' })
  return at(names[host])
}
/** What the connection to `url` would use, or the problem. */
async function reach(url: string, ownNetwork: boolean, rules: AddressRules = {}): Promise<string> {
  try {
    const u = new URL(url)
    const lookup = await lookupFor(u, ownNetwork, { own: () => ['192.168.1.5'], resolve: resolver({}), ...rules })
    const host = u.hostname.replace(/^\[|\]$/g, '')
    if (/^[\d.]+$/.test(host) || host.includes(':')) return host
    return await new Promise((resolve, reject) => lookup(host, {}, (err, address) => (err ? reject(err) : resolve(String(address)))))
  } catch (err) {
    return (err as { problem?: string }).problem ?? (err as { code?: string }).code ?? String(err)
  }
}

test('by default only a public address, typed or behind a name', async () => {
  const resolve = resolver({ 'mcp.example.com': '8.8.8.8', 'inside.example.com': '10.0.0.7', 'here.example.com': '127.0.0.1' })
  assert.equal(await reach('https://mcp.example.com/mcp', false, { resolve }), '8.8.8.8')
  assert.equal(await reach('https://inside.example.com/mcp', false, { resolve }), 'private_address')
  assert.equal(await reach('https://here.example.com/mcp', false, { resolve }), 'private_address')
  for (const host of [
    '127.0.0.1',
    '10.1.2.3',
    '192.168.1.9',
    '172.16.0.1',
    '100.64.0.1',
    '[::1]',
    '[fd12::1]',
    '[fe80::1]',
    '0x7f000001',
    '2130706433',
  ])
    assert.equal(await reach(`https://${host}/mcp`, false), 'private_address', host)
})

test('on my own network: private addresses too, never the metadata service, a mapped address or a link-local one', async () => {
  for (const host of ['127.0.0.1', '10.1.2.3', '192.168.1.9', '[::1]', '[fd12::1]'])
    assert.notEqual(await reach(`http://${host}:9000/mcp`, true), 'private_address', host)
  const never = [
    '169.254.169.254',
    '100.100.100.200',
    '168.63.129.16',
    '0.0.0.0',
    '224.0.0.1',
    '[::ffff:169.254.169.254]',
    '[::ffff:127.0.0.1]',
  ]
  for (const host of [
    ...never,
    '[::]',
    '[fe80::1]',
    '[fd00:ec2::254]',
    '[fd20:ce::254]',
    '[fd00:c1::a9fe:a9fe]',
    '[fd00:42::42]',
    '[64:ff9b::a9fe:a9fe]',
    '[::ffff:0:10.0.0.7]',
    '[2002:a9fe:a9fe::]',
  ])
    for (const own of [true, false]) assert.equal(await reach(`https://${host}/mcp`, own), 'private_address', host)
  const resolve = resolver({ 'meta.example.com': '169.254.169.254' })
  assert.equal(await reach('http://meta.example.com/', true, { resolve }), 'private_address')
})

test("Madison's own services are refused, by name, by port on this computer, and by address in Docker", async () => {
  const rules = {
    appUrl: 'http://localhost:4000',
    port: 9787,
    resolve: resolver({
      postgres: '172.20.0.3',
      'db.example.com': '172.20.0.3',
      'tools.example.com': '172.20.0.9',
      'host.docker.internal': '172.17.0.1',
    }),
  }
  for (const url of ['http://postgres:5432', 'http://agent:8787', 'http://web:3000/', 'http://127.0.0.1:8787/', 'http://192.168.1.5:3000/'])
    assert.equal(await reach(url, true, rules), 'own_service', url)
  for (const port of [4000, 9787, 5432, 28470, 28477]) assert.equal(await reach(`http://127.0.0.1:${port}/`, true, rules), 'own_service')
  assert.equal(await reach('http://172.17.0.1:8788/', true, rules), 'own_service')
  assert.equal(await reach('http://db.example.com/', true, rules), 'own_service')
  assert.equal(await reach('http://tools.example.com/', true, rules), '172.20.0.9')
  assert.equal(await reach('http://127.0.0.1:9000/', true, rules), '127.0.0.1')
})

test('a private address is refused before a connection opens, and http only on the own network', async (t) => {
  const fake = await open(t)
  await assert.rejects(clientOf(target(fake.url, { ownNetwork: false })).listTools(soon()), problem('address'))
  await assert.rejects(
    clientOf(target(fake.url.replace('http:', 'https:'), { ownNetwork: false })).listTools(soon()),
    problem('private_address'),
  )
  await assert.rejects(clientOf(target(fake.url), { port: fake.port }).listTools(soon()), problem('own_service'))
  assert.equal(fake.seen.length, 0)
})

test('a name is looked up for each connection: one that changes to a private address is refused', async (t) => {
  const fake = await open(t)
  const names = { 'moves.example.com': '127.0.0.1' }
  const client = clientOf(target(fake.url.replace('127.0.0.1', 'moves.example.com')), {
    resolve: async (h) => resolver(names)(h),
  })
  assert.equal((await client.listTools(soon())).length, 2)
  names['moves.example.com'] = '169.254.169.254'
  await assert.rejects(client.callTool('a', 'search', {}, soon()), problem('private_address'))
})
