// OpenRouter as the provider of a Madison, from the choice in the page to a chat, with the REAL Codex: a fake OpenRouter, a fake web app
// and a fake Zernio on 127.0.0.1. The parts are joined as main.ts joins them. Skipped unless MADISON_TEST_CODEX_BIN names the program.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { serve } from '@hono/node-server'
import { fakeOpenRouter } from '../../../.github/fake-model/openrouter.mjs'
import { probeCodexConnectors, SessionManager } from '../src/agent.ts'
import { createApp, type Deps } from '../src/app.ts'
import { McpProxy } from '../src/mcp-proxy.ts'
import { chatCanRunOn, ModelChoiceWatch, type Provider, WITH_OPENROUTER } from '../src/model-choice.ts'
import { openRouterSetup } from '../src/runtime/openrouter-setup.ts'
import { RuntimeSwitch } from '../src/runtime/switch.ts'
import { Store } from '../src/store.ts'

const BIN = process.env.MADISON_TEST_CODEX_BIN
const TOKEN = 't'.repeat(32)
const KEY = `sk-or-v1-${'made-up-'.repeat(4)}`
const GLM = 'z-ai/glm-5.4'
const S = 'a'.repeat(24)
const MEMBER = 'mia@example.com'

const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

/** A Zernio with one read and one ad change. */
function fakeZernio(called: string[]): Server {
  const tool = (name: string) => ({ name, description: name, inputSchema: { type: 'object', properties: {}, additionalProperties: true } })
  return createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const message = raw ? JSON.parse(raw) : {}
    if (message.id === undefined) return void res.writeHead(req.method === 'POST' ? 202 : 405).end()
    if (message.method === 'tools/call') called.push(message.params.name)
    const result = {
      initialize: {
        protocolVersion: message.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'zernio', version: '1' },
      },
      'tools/list': { tools: [tool('posts_list'), tool('ad_campaigns_update_ad_campaign')] },
      'tools/call': { content: [{ type: 'text', text: 'It ran.' }] },
    }[message.method as string]
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: result ?? {} }))
  })
}

type Web = { choice: { provider: Provider; model: string | null }; key: string | null }

async function madison(
  t: TestContext,
  web: Web,
  more: Record<string, string> = {},
  home = mkdtempSync(join(tmpdir(), 'openrouter-chat-')),
) {
  const router = fakeOpenRouter() as { server: Server; seen: { path: string; key: string; body: any }[] }
  const called: string[] = []
  const zernio = fakeZernio(called)
  const env: NodeJS.ProcessEnv = {
    CODEX_BIN: BIN,
    MADISON_AUTH: 'local',
    MADISON_OPENROUTER: 'true',
    MADISON_OPENROUTER_URL: await listen(router.server),
    ...more,
  }
  const mcp = { servers: { zernio: { type: 'http' as const, url: `${await listen(zernio)}/mcp` } }, own: {} }
  let handle: (req: Request) => Response | Promise<Response> = () => new Response(null, { status: 503 })
  let own!: ReturnType<typeof serve>
  const port = await new Promise<number>((resolve) => {
    own = serve({ fetch: (req) => handle(req), port: 0, hostname: '127.0.0.1' }, (info) => resolve(info.port))
  })
  mkdirSync(join(home, 'company'), { recursive: true })
  const cfg = {
    token: TOKEN,
    agentCwd: join(home, 'company'),
    dataDir: home,
    worktreesDir: '/nonexistent',
    mcp,
    mcpProxy: new McpProxy(mcp.servers, `http://127.0.0.1:${port}`),
    sessionIdleMs: 60_000,
    maxLiveSessions: 4,
    callbackApps: {},
  } as any
  const lines: string[] = []
  const log = (line: string) => void lines.push(line)
  const target = { baseUrl: 'https://madison.test', token: 'web-token' }
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    if (!String(url).startsWith(target.baseUrl)) return fetch(url, init)
    if (String(url).endsWith('/model-choice')) return Response.json({ choice: { ...web.choice, endpointUrl: null } })
    assert.ok(String(url).endsWith('/provider-key/openrouter'))
    return web.key ? Response.json({ key: web.key }) : Response.json({ error: 'stores no key' }, { status: 404 })
  }) as typeof fetch
  const store = new Store(':memory:')
  const workspaces = {
    ensure: () => {
      throw new Error('no worktree in this test')
    },
  } as any
  const manager = new SessionManager(store, cfg, log, workspaces)
  const openRouter = openRouterSetup({
    env,
    cfg,
    log,
    version: 'test',
    target,
    runtimes: () => runtimes,
    modelChoice: () => modelChoice,
    fetchImpl,
  })
  const runtimes: RuntimeSwitch = new RuntimeSwitch({
    env,
    cfg,
    log,
    version: 'test',
    target,
    codexModel: () => null,
    endpoint: () => null,
    openRouter: openRouter.runtime,
    openRouterModel: () => openRouter.choice.model(),
    check: async () => void (await probeCodexConnectors(cfg, runtimes.openrouter!.server)),
  })
  const modelChoice: ModelChoiceWatch = new ModelChoiceWatch({
    target,
    cfg,
    log,
    env,
    fetchImpl,
    available: WITH_OPENROUTER,
    onChange: () => void openRouter.choice.follow(),
    runningNow: () => runtimes.running,
    onProvider: (provider) => {
      if (provider === 'openrouter') void openRouter.choice.follow()
      else void runtimes.use(provider)
    },
  })
  const app = createApp({
    store,
    manager,
    cfg,
    version: 't',
    log,
    modelChoice,
    openRouter,
    chatRuntimes: {
      canRun: (provider: Provider) => chatCanRunOn(provider, modelChoice.report()),
      ensure: (provider: Provider) => runtimes.ensure(provider),
    },
    env,
  } as unknown as Deps)
  handle = (req) => app.fetch(req)
  runtimes.attach(manager)
  await openRouter.ready
  t.after(() => {
    modelChoice.stop()
    manager.shutdown()
    runtimes.stop()
    own.close()
    for (const server of [router.server, zernio]) {
      server.closeAllConnections()
      server.close()
    }
  })
  const until = async (what: string, check: () => boolean) => {
    for (let i = 0; i < 2_000 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(check(), `${what}\n${lines.join('\n')}`)
  }
  const post = (path: string, body: unknown = {}) =>
    app.request(path, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const health = async () => (await (await app.request('/health')).json()) as Record<string, any>
  const events = (type: string, id = S) =>
    store
      .eventsAfter(id, 0)
      .filter((e) => e.type === type)
      .map((e) => e.payload as any)
  let sent = 0
  /** Sends a message and gives all that the chat got in answer. */
  const say = async (text: string, id = S) => {
    const before = events('turn.completed', id).length
    const res = await post(`/sessions/${id}/messages`, { messageId: String(++sent).padStart(24, '0'), text, userEmail: MEMBER })
    assert.equal(res.status, 202, await res.text())
    await until('the turn ends', () => events('turn.completed', id).length > before)
    return JSON.stringify([events('assistant.message', id).at(-1), events('error', id).at(-1), events('tool.result', id).at(-1)])
  }
  const create = (body: Record<string, unknown> = {}, id = S) => post('/sessions', { id, userEmail: MEMBER, ...body })
  return { openRouter, runtimes, modelChoice, manager, router, called, lines, until, post, health, say, create, events, web, home }
}

const call = (name: string, args: Record<string, unknown>) =>
  `call:${Buffer.from(JSON.stringify({ namespace: 'mcp__zernio', name, arguments: args })).toString('base64')}`
const READ = call('posts_list', {})
const STAGE = call('ad_campaigns_update_ad_campaign', { campaign_id: '12', stage: true })

describe('OpenRouter with the real Codex', { skip: !BIN, concurrency: 4 }, () => {
  test('from the choice to a chat: the key comes, the test passes, and the chat reads and stages', async (t) => {
    const m = await madison(t, { choice: { provider: 'openrouter', model: GLM }, key: null })
    await m.modelChoice.ask()
    await m.until('the runtime is up', () => m.runtimes.isUp('openrouter'))
    let health = await m.health()
    assert.deepEqual([health.provider.running, health.openrouterKey, health.openrouterTest], ['claude', null, null])
    // The owner signs in: the web app says that something changed.
    m.web.key = KEY
    assert.equal(((await (await m.post('/model-choice/changed')).json()) as any).taken, true)
    await m.until('new work runs on OpenRouter', () => m.runtimes.running === 'openrouter')
    await m.openRouter.choice.follow()
    health = await m.health()
    assert.equal(health.openrouterKey, 'app')
    assert.deepEqual(health.openrouterTest, { model: GLM, state: 'passed', reason: null, runs: GLM })
    assert.ok(!JSON.stringify(health).includes(KEY))

    await m.create()
    assert.match(await m.say('Hello'), new RegExp(`Hello from ${GLM}`))
    assert.match(await m.say(READ), /The tool answered: .*It ran\./)
    assert.match(await m.say(STAGE), /The tool answered: .*It ran\./)
    assert.deepEqual(m.called, ['posts_list', 'ad_campaigns_update_ad_campaign'])
    const asked = m.router.seen.filter(({ path }) => path === '/api/v1/responses')
    for (const { key, body } of asked) assert.deepEqual([key, body.model, body.store], [KEY, GLM, false])
    // OpenRouter keeps no chat: the whole of it goes with each call.
    assert.ok(asked.at(-1)!.body.input.length > 6)
    assert.ok(!m.lines.join('\n').includes(KEY))
  })

  test('a model that did not pass: the owner lets it read, and a change does not run', async (t) => {
    const m = await madison(t, { choice: { provider: 'openrouter', model: 'test/fails-change' }, key: KEY })
    await m.modelChoice.ask()
    await m.openRouter.choice.follow()
    assert.equal(m.runtimes.running, 'claude')
    const report = (await m.health()).provider
    assert.match(report.startFailed, /test\/fails-change did not pass the tool test of Madison\. Madison keeps Claude\./)
    const allow = (model: string) => m.post('/openrouter/model', { action: 'read-only', model })
    assert.equal(((await (await allow(GLM)).json()) as any).taken, false)
    assert.equal(((await (await allow('test/fails-change')).json()) as any).taken, true)
    await m.until('new work runs on OpenRouter', () => m.runtimes.running === 'openrouter')
    await m.create()
    assert.match(await m.say(READ), /The tool answered: .*It ran\./)
    assert.match(await m.say(STAGE), /did not pass the tool test of Madison\. It can only read, so/)
    assert.deepEqual(m.called, ['posts_list'])
  })

  test('a chat on another model than the one of new work: it can only read until its own test passed', async (t) => {
    const m = await madison(t, { choice: { provider: 'openrouter', model: GLM }, key: KEY })
    await m.modelChoice.ask()
    await m.openRouter.choice.follow()
    assert.equal(m.runtimes.running, 'openrouter')
    await m.create({ provider: 'openrouter', model: 'test/fails-order' })
    assert.match(await m.say('Hello'), /Hello from test\/fails-order/)
    assert.match(await m.say(STAGE), /It can only read/)
    assert.equal((await m.post(`/sessions/${S}/model`, { provider: 'openrouter', model: GLM })).status, 200)
    assert.match(await m.say(STAGE), /The tool answered: .*It ran\./)
    assert.deepEqual(m.called, ['ad_campaigns_update_ad_campaign'])
    // The first call after each change is on the new model, also right after a Stop, and the gate is the one of that model.
    const models = () => m.router.seen.filter(({ path }) => path === '/api/v1/responses').map(({ body }) => body.model)
    const change = async (model: string) =>
      assert.equal((await m.post(`/sessions/${S}/model`, { provider: 'openrouter', model })).status, 200)
    const stopATurn = async () => {
      const [before, turns] = [models().length, m.events('turn.completed').length]
      const messageId = String(before).padStart(24, 'f')
      const slow = await m.post(`/sessions/${S}/messages`, { messageId, text: 'wait:60000', userEmail: MEMBER })
      assert.equal(slow.status, 202)
      await m.until('the slow turn runs', () => models().length > before)
      assert.ok((await m.post(`/sessions/${S}/interrupt`)).ok)
      await m.until('the slow turn stops', () => m.events('turn.completed').length > turns)
    }
    const [READS, STAGES] = [/It can only read/, /The tool answered: .*It ran\./]
    for (const [model, words, stops] of [
      ['test/fails-order', READS, true],
      [GLM, STAGES, true],
      ['test/fails-order', READS, false],
      [GLM, STAGES, false],
    ] as const) {
      if (stops) await stopATurn()
      await change(model)
      const from = models().length
      assert.match(await m.say(STAGE), words)
      const after = models().slice(from)
      assert.ok(after.length > 0)
      assert.deepEqual([...new Set(after)], [model])
    }
    assert.equal(m.called.length, 3)
    // Its history goes to no other company.
    assert.equal((await m.post(`/sessions/${S}/model`, { provider: 'claude', model: null })).status, 409)
  })

  // A key that changes while the chat is open: its next message goes out with the new one.
  for (const [ending, kind, words] of [
    ['limit', 'limit', /limit/],
    ['empty', 'credit', /credit/],
    ['wrong', 'key', /OpenRouter refused the key/],
  ] as const)
    test(`the error of a chat says what to do: ${kind}`, async (t) => {
      const m = await madison(t, { choice: { provider: 'openrouter', model: GLM }, key: KEY })
      await m.modelChoice.ask()
      await m.openRouter.choice.follow()
      await m.create()
      await m.say('Hello')
      m.web.key = `${KEY}${ending}`
      await m.post('/model-choice/changed')
      await m.say('Hello again')
      const error = m.events('error').at(-1)
      assert.deepEqual([error.kind, error.provider], [kind, 'openrouter'], JSON.stringify(error))
      assert.match(error.message, words)
      assert.ok(!JSON.stringify(error).includes(m.web.key))
    })

  test('MADISON_PROVIDER=openrouter with a key in .env: it runs at once and can only read until the test passed', async (t) => {
    const m = await madison(
      t,
      { choice: { provider: 'claude', model: null }, key: null },
      { MADISON_PROVIDER: 'openrouter', OPENROUTER_API_KEY: KEY, OPENROUTER_MODEL: 'test/fails-read' },
    )
    await m.openRouter.choice.atStart()
    assert.equal(m.runtimes.running, 'openrouter')
    await m.openRouter.choice.follow()
    const health = await m.health()
    assert.equal(health.openrouterKey, 'settings')
    assert.deepEqual(health.openrouterTest, { model: 'test/fails-read', state: 'failed', reason: null, runs: 'test/fails-read' })
    await m.create()
    assert.match(await m.say(READ), /The tool answered: .*It ran\./)
    assert.match(await m.say(STAGE), /It can only read/)
  })
})
