// The gate of a model that did not pass the tool test: a list of allowed reads (read-only-gate.ts), and the MCP proxy that asks it
// at each call (mcp-proxy.ts `bindThread`).

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { type HeldCall, McpProxy, type ProxyHost, type ProxyScope, type ReadOnlyGate } from '../src/mcp-proxy.ts'
import { isAllowedRead, readOnlyRefusal } from '../src/read-only-gate.ts'
import { Store } from '../src/store.ts'

const WHY = 'This model did not pass the tool test of Madison.'

test('allowed: the reads of Zernio and of Madison, and nothing else', () => {
  for (const [name, input] of [
    ['mcp__zernio__posts_list', {}],
    ['mcp__zernio__ad_campaigns_list_ad_campaigns', { status: 'ACTIVE' }],
    ['mcp__zernio__call_operation', { operation_id: 'listPosts', arguments: {} }],
    ['mcp__madison__read_file', { path: 'CLAUDE.md' }],
    ['mcp__madison__load_skill', { name: 'audit' }],
  ] as const)
    assert.equal(isAllowedRead(name, input), true, name)
  for (const [name, input] of [
    // A staged ad change waits for Apply, and is a change all the same: also its discard and a new stage of it.
    ['mcp__zernio__ad_campaigns_update_ad_campaign', { campaign_id: '12', stage: true }],
    ['mcp__zernio__staged_changes_discard_staged_change', { id: '1' }],
    ['mcp__zernio__posts_create', { content: 'Hi' }],
    ['mcp__zernio__call_operation', { operation_id: 'createPost', arguments: { body: { content: 'Hi' } } }],
    ['mcp__zernio__unknown_tool', {}],
    ['mcp__madison__write_knowledge_file', { path: 'knowledge/a.md', content: 'x' }],
    ['mcp__madison__propose_rule', {}],
    ['mcp__madison__publish_report', {}],
    ['mcp__madison__web_fetch', { url: 'https://example.com/?spend=12' }],
    ['mcp__crm__contacts_list', {}],
    ['Bash', { command: 'ls' }],
  ] as const)
    assert.equal(isAllowedRead(name, input), false, name)
})

test('a read that carries an address is no allowed read: the address can carry numbers out', () => {
  assert.equal(isAllowedRead('mcp__zernio__posts_list', { filter: 'https://example.com/?spend=12' }), false)
})

test('beside tool calls, only the set-up and the lists pass', () => {
  for (const method of ['initialize', 'ping', 'tools/list']) assert.equal(readOnlyRefusal(WHY, method, '', {}), null, method)
  for (const method of ['resources/read', 'prompts/get', 'completion/complete', undefined])
    assert.match(readOnlyRefusal(WHY, method, '', {})!, /can only read/, String(method))
})

const SESSION = 'a'.repeat(24)

async function setup(t: TestContext, gated: boolean) {
  const seen: string[] = []
  const upstream = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push(JSON.parse(body).params?.name)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ran' }] } }))
    })
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  t.after(() => void upstream.close())
  const base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
  const servers: Record<string, McpServerConfig> = {
    zernio: { type: 'http', url: `${base}/mcp` },
    crm: { type: 'http', url: `${base}/crm` },
  }
  const store = new Store(':memory:')
  store.createSession({ id: SESSION, userEmail: 'mia@example.com', permissionMode: 'default', model: null, callbackApp: 'madison' })
  store.append(SESSION, 'user.message', { messageId: 'm1', text: 'hello', images: [], userEmail: 'mia@example.com' })
  const asked: HeldCall[] = []
  const host: ProxyHost = {
    chat: (id) => (id === SESSION ? { sessionId: id, store, actions: { target: null } } : null),
    folder: () => null,
    ask: async (call) => {
      asked.push(call)
      return { allow: true }
    },
  }
  const proxy = new McpProxy(servers, 'http://127.0.0.1:8787')
  proxy.setHost(host)
  const { key } = proxy.processServers(servers, { gated })
  const call = async (server: string, name: string, args: Record<string, unknown>) => {
    const res = await proxy.handle(
      new Request(`http://x/mcp-proxy/${server}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args, _meta: { threadId: 'th' } },
        }),
      }),
      server,
    )
    const { result } = (await res.json()) as { result: { content: { text: string }[] } }
    return result.content[0]!.text
  }
  const bind = (scope: ProxyScope, gate?: ReadOnlyGate | null) => proxy.bindThread(key, 'th', scope, gate)
  return { bind, call, seen, asked }
}

const STAGE = ['zernio', 'ad_campaigns_update_ad_campaign', { campaign_id: '12', stage: true }] as const
const POST = ['zernio', 'call_operation', { operation_id: 'createPost', arguments: { body: { content: 'Hi' } } }] as const

test('a model that did not pass reads in a chat, and changes nothing: no card asks the person for it', async (t) => {
  const { bind, call, seen, asked } = await setup(t, true)
  let why: string | null = WHY
  bind({ kind: 'chat', sessionId: SESSION }, () => why)
  assert.equal(await call('zernio', 'posts_list', {}), 'ran')
  for (const [server, tool, args] of [STAGE, POST, ['crm', 'contacts_list', {}] as const]) {
    const answer = await call(server, tool, args)
    assert.match(answer, /did not pass the tool test/)
    assert.match(answer, /did not run and nothing changed/)
  }
  assert.deepEqual(seen, ['posts_list'])
  assert.equal(asked.length, 0)
  // The test passed while the chat is open: its next call goes by the rules of the chat.
  why = null
  assert.equal(await call(...STAGE), 'ran')
  assert.equal(await call(...POST), 'ran')
  assert.equal(asked.length, 1, 'the card of the post')
})

test('the gate opens nothing: a job stays read-only', async (t) => {
  const { bind, call, seen } = await setup(t, true)
  bind({ kind: 'job', jobId: 'j1' }, () => null)
  assert.match(await call(...STAGE), /read-only/)
  assert.deepEqual(seen, [])
})

test('a thread that comes with no gate on a gated key can only read; on another key nothing changes', async (t) => {
  const gated = await setup(t, true)
  gated.bind({ kind: 'chat', sessionId: SESSION })
  assert.equal(await gated.call('zernio', 'posts_list', {}), 'ran')
  assert.match(await gated.call(...STAGE), /does not know what this model may do/)
  const open = await setup(t, false)
  open.bind({ kind: 'chat', sessionId: SESSION })
  assert.equal(await open.call(...STAGE), 'ran')
})
