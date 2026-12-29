// The model of one chat: a person chooses a provider and a model, and the chat goes on with them from its next message.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { defaultModelOf, SessionManager } from '../src/agent.ts'
import { ClaudeDefault } from '../src/claude-default.ts'
import type { LoginKind } from '../src/login.ts'
import { createApp, type Deps } from '../src/app.ts'
import { McpProxy } from '../src/mcp-proxy.ts'
import { chatCanRunOn, type Provider, resolveChoice, RUNTIME_PROVIDERS } from '../src/model-choice.ts'
import { GEMINI_DEFAULT_MODEL } from '../src/runtime/gemini-base.ts'
import { GeminiHost } from '../src/runtime/gemini.ts'
import { RuntimeSwitch } from '../src/runtime/switch.ts'
import { Store } from '../src/store.ts'
import type { ChatHosts } from '../src/titles.ts'
import { FakeAcpAgent } from './gemini-fake-acp.ts'

const TOKEN = 't'.repeat(32)
const S = 'a'.repeat(24)
const M = (n: number) => String(n).repeat(24)

/** A Madison whose new chats run on Claude, with a Gemini runtime that starts when a chat needs it. */
function fixture({ canRun = RUNTIME_PROVIDERS as readonly Provider[], start = async () => {}, waitMs = 1_000 } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'chat-model-'))
  const agent = new FakeAcpAgent()
  const host = new GeminiHost({
    command: 'gemini',
    root: join(home, 'gemini'),
    model: 'gemini-fake',
    servers: ['madison'],
    instructions: 'You are Madison.',
    apiKey: () => 'fake-gemini-key',
    log: () => {},
    spawn: agent.spawn,
  })
  const cfg = {
    token: TOKEN,
    agentCwd: home,
    worktreesDir: '/nonexistent',
    mcp: { servers: {} },
    mcpProxy: new McpProxy({}, 'http://127.0.0.1:8787'),
    sessionIdleMs: 60_000,
    maxLiveSessions: 4,
    defaultModel: 'claude-default',
  } as any
  const workspaces = {
    ensure: () => {
      throw new Error('no worktree in this test')
    },
  } as any
  const store = new Store(':memory:')
  const manager = new SessionManager(store, cfg, () => {}, workspaces)
  manager.setNewRuntime('claude')
  const ensured: Provider[] = []
  const titled: string[] = []
  const app = createApp({
    store,
    manager,
    cfg,
    version: 't',
    log: () => {},
    runtimeWaitMs: waitMs,
    titles: async (_text: string, on?: ChatHosts) => {
      titled.push(!on ? 'new work' : on.codex ? 'codex' : on.gemini ? 'gemini' : 'claude')
      return 'A title'
    },
    chatRuntimes: {
      canRun: (p: Provider) => canRun.includes(p),
      ensure: async (p: Provider) => {
        ensured.push(p)
        await start()
        if (p === 'gemini') manager.useGemini(host)
      },
    },
  } as unknown as Deps)
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const create = (more: Record<string, unknown> = {}) => post('/sessions', { id: S, userEmail: 'a@example.com', ...more })
  const choose = (provider: string, model: string | null) => post(`/sessions/${S}/model`, { provider, model })
  const send = (n: number) => post(`/sessions/${S}/messages`, { messageId: M(n), text: 'hi', userEmail: 'a@example.com' })
  const events = (type: string) =>
    store
      .eventsAfter(S, 0)
      .filter((e) => e.type === type)
      .map((e) => e.payload as any)
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10))
    assert.ok(check())
  }
  const ended = (n: number) => until(() => events('turn.completed').length === n)
  const models = () => agent.received.filter((m) => m.method === 'session/set_model').map((m) => m.params.modelId)
  const modelFor = (runtime: Provider) => (manager as any).modelOf(store.getSession(S), runtime, 'of-service')
  return { titled, agent, store, manager, ensured, post, create, choose, send, events, until, ended, models, modelFor }
}

test('a new chat on another provider than new work: its runtime starts, and its first answer comes from the chosen model', async () => {
  const t = fixture()
  const res = await t.create({ provider: 'gemini', model: 'gemini-pro' })
  assert.equal(res.status, 201)
  assert.deepEqual(t.events('model.changed'), [{ provider: 'gemini', model: 'gemini-pro' }])
  assert.deepEqual(t.ensured, ['gemini'], 'it starts before the first message')
  assert.equal((await t.send(1)).status, 202)
  await t.ended(1)
  assert.deepEqual(t.models(), ['gemini-pro'])
  assert.equal(t.events('session.init')[0].model, 'gemini-pro')
  assert.equal(t.store.getSession(S)?.sdkSessionId, 'gemini:sess-1')
  t.manager.shutdown()
})

test('in the middle of a chat: the next message goes on with the same conversation on the new model', async () => {
  const t = fixture()
  await t.create({ provider: 'gemini', model: null })
  await t.send(1)
  await t.ended(1)
  assert.deepEqual(t.models(), [GEMINI_DEFAULT_MODEL], "with the default, the chat has the provider's own, not the one of new work")
  assert.equal((await t.choose('gemini', 'gemini-flash')).status, 200)
  assert.equal((await t.choose('gemini', 'gemini-flash')).status, 200)
  assert.equal(t.events('model.changed').length, 2, 'the same choice again is no change')
  await t.send(2)
  await t.ended(2)
  assert.deepEqual(t.models(), [GEMINI_DEFAULT_MODEL, 'gemini-flash'])
  const loads = t.agent.received.filter((m) => m.method === 'session/load')
  assert.deepEqual(
    loads.map((m) => m.params.sessionId),
    ['sess-1'],
  )
  t.manager.shutdown()
})

test('an answer that runs ends on its model; the next one has the new model', async () => {
  const t = fixture()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  t.agent.prompts = [[{ run: () => held }, { end: { stopReason: 'end_turn' } }]]
  await t.create({ provider: 'gemini', model: 'gemini-one' })
  await t.send(1)
  await t.until(() => t.agent.received.some((m) => m.method === 'session/prompt'))
  assert.equal((await t.choose('gemini', 'gemini-two')).status, 200)
  assert.deepEqual(t.models(), ['gemini-one'])
  assert.equal(t.events('turn.completed').length, 0, 'the answer goes on')
  release()
  await t.ended(1)
  assert.equal(t.events('turn.completed')[0].status, 'success')
  await t.send(2)
  await t.ended(2)
  assert.deepEqual(t.models(), ['gemini-one', 'gemini-two'])
  t.manager.shutdown()
})

test('a chat with a conversation keeps its provider; one with no message yet can take another', async () => {
  const t = fixture()
  await t.create()
  assert.equal((await t.choose('gemini', 'gemini-pro')).status, 200)
  assert.equal((await t.choose('claude', 'claude-opus')).status, 200)
  assert.equal((await t.choose('gemini', 'gemini-pro')).status, 200)
  await t.send(1)
  await t.ended(1)
  const refused = await t.choose('claude', 'claude-opus')
  assert.equal(refused.status, 409)
  assert.match(((await refused.json()) as any).error.message, /runs on Gemini\. Start a new chat to use Claude/)
  assert.deepEqual([t.store.getSession(S)?.provider, t.store.getSession(S)?.model], ['gemini', 'gemini-pro'])
  t.manager.shutdown()
})

test('a provider that this Madison cannot run, and a bad name, are refused', async () => {
  const t = fixture({ canRun: ['claude'] })
  assert.equal((await t.create({ provider: 'gemini', model: null })).status, 409)
  assert.equal(t.store.getSession(S), null)
  await t.create()
  assert.equal((await t.choose('gemini', 'gemini-pro')).status, 409)
  for (const [provider, model] of [
    ['other', 'x'],
    ['claude', '--dangerous'],
    ['claude', 'a b'],
    ['claude', ''],
  ])
    assert.equal((await t.choose(provider!, model!)).status, 400, `${provider} ${model}`)
  assert.equal((await t.post(`/sessions/${'b'.repeat(24)}/model`, { provider: 'claude', model: null })).status, 404)
  t.store.updateSession(S, { status: 'closed' })
  assert.equal((await t.choose('claude', 'claude-opus')).status, 409)
  assert.equal(t.events('model.changed').length, 0)
  t.manager.shutdown()
})

test('a model that Gemini refuses fails the turn: no other model answers', async () => {
  const t = fixture()
  t.agent.modelError = { code: -32602, message: 'unknown model' }
  await t.create({ provider: 'gemini', model: 'gemini-gone' })
  await t.send(1)
  await t.ended(1)
  assert.equal(t.events('turn.completed')[0].status, 'error')
  assert.equal(t.agent.received.filter((m) => m.method === 'session/prompt').length, 0)
  t.manager.shutdown()
})

test('after a restart: the message waits for the runtime of its chat, and a slow start says to send it again', async () => {
  const t = fixture()
  t.store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', provider: 'gemini', model: 'gemini-pro' })
  t.store.updateSession(S, { sdkSessionId: 'gemini:sess-old' })
  assert.equal((await t.send(1)).status, 202)
  await t.ended(1)
  assert.deepEqual(t.models(), ['gemini-pro'])
  t.manager.shutdown()

  let release = () => {}
  const slow = fixture({ start: () => new Promise((resolve) => (release = resolve)), waitMs: 20 })
  slow.store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', provider: 'gemini', model: null })
  const late = await slow.send(1)
  assert.equal(late.status, 503)
  const { error } = (await late.json()) as any
  assert.equal(error.code, 'starting')
  assert.match(error.message, /Gemini is starting/)
  assert.equal(slow.events('user.message').length, 0, 'the message is not in the chat: the person sends it again')
  release()
  slow.manager.shutdown()
})

test('the model of a chat: only for its own provider, and never over a model of the settings', () => {
  const t = fixture()
  const as = (provider: Provider | null, model: string | null) => {
    if (!t.store.getSession(S)) t.store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', model: null })
    t.store.updateSession(S, { provider, model })
    return RUNTIME_PROVIDERS.map((runtime) => t.modelFor(runtime))
  }
  const other = 'of-service'
  assert.deepEqual(as('claude', 'claude-opus'), ['claude-opus', other, other])
  assert.deepEqual(as('codex', 'gpt-x'), [other, 'gpt-x', other])
  assert.deepEqual(as('gemini', 'gemini-x'), [other, other, 'gemini-x'])
  // The default of the provider was chosen: not the model of new work.
  assert.deepEqual(as('claude', null), [null, other, other])
  assert.deepEqual(as('codex', null), [other, null, other])
  // Chats that follow the service, and those from before the provider was stored.
  assert.deepEqual(as(null, 'claude-opus'), ['claude-opus', other, other])
  assert.deepEqual(as(null, null), [other, other, other])
  t.manager.settingsModel = (provider) => (provider === 'codex' ? 'gpt-fixed' : null)
  assert.deepEqual(as('codex', 'gpt-x'), [other, other, other])
  assert.deepEqual(as('gemini', 'gemini-x'), [other, other, 'gemini-x'])
  t.manager.shutdown()
})

test('which providers a chat can run on: the available ones, or only the one that the settings name', () => {
  const on = (env: Record<string, string>, available = RUNTIME_PROVIDERS) => {
    const { report } = resolveChoice(null, env, available)
    return RUNTIME_PROVIDERS.filter((p) => chatCanRunOn(p, report))
  }
  assert.deepEqual(on({}), ['claude', 'codex', 'gemini'])
  assert.deepEqual(on({}, ['claude']), ['claude'])
  assert.deepEqual(on({ MADISON_PROVIDER: 'gemini' }), ['gemini'])
})

test('the switch: chats that need the same runtime share its start, so one that hangs holds back a choice of the page once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-model-hang-'))
  let checks = 0
  const runtimes = new RuntimeSwitch({
    env: {},
    cfg: {
      dataDir: dir,
      agentCwd: dir,
      worktreesDir: join(dir, 'wt'),
      callbackApps: {},
      mcp: { servers: {} },
      mcpProxy: new McpProxy({}, 'http://127.0.0.1:8787'),
    } as any,
    log: () => {},
    version: 't',
    target: null,
    codexModel: () => null,
    endpoint: () => null,
    check: () => new Promise(() => checks++),
    checkMs: 100,
    waitMs: 0,
  })
  const asked = [1, 2, 3, 4].map(() => assert.rejects(runtimes.ensure('codex')))
  assert.equal(await runtimes.use('claude'), 'claude')
  await Promise.all(asked)
  assert.equal(checks, 1)
  await assert.rejects(runtimes.ensure('codex'))
  assert.equal(checks, 2, 'a later message tries again')
  runtimes.stop()
})

test('the switch: a runtime that starts for a chat leaves new work where it is, and a failed check can be tried again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-model-switch-'))
  let fails = true
  const checks: string[] = []
  const runtimes = new RuntimeSwitch({
    env: {},
    cfg: {
      dataDir: dir,
      agentCwd: dir,
      worktreesDir: join(dir, 'wt'),
      callbackApps: {},
      mcp: { servers: {} },
      mcpProxy: new McpProxy({}, 'http://127.0.0.1:8787'),
    } as any,
    log: () => {},
    version: 't',
    target: null,
    codexModel: () => 'gpt-page',
    endpoint: () => null,
    check: async (provider) => {
      checks.push(provider)
      if (fails) throw new Error('no answer')
    },
    waitMs: 0,
  })
  await assert.rejects(runtimes.ensure('codex'), /no answer/)
  assert.ok(!runtimes.codex, 'a runtime that failed its check is closed')
  fails = false
  await Promise.all([runtimes.ensure('codex'), runtimes.ensure('codex')])
  assert.deepEqual(checks, ['codex', 'codex'], 'checked once when two chats need it')
  assert.equal((runtimes as RuntimeSwitch).codex?.server.opts.model, 'gpt-page')
  assert.equal(runtimes.running, 'claude')
  assert.equal(runtimes.busy, false)
  await runtimes.ensure('claude')
  runtimes.stop()
})

test('the default of Claude Code: named from its own list, and only for the login that it was learned with', async () => {
  const says = (models: unknown) => defaultModelOf({ supportedModels: async () => models } as any)
  assert.equal(
    await says([
      { value: 'opus', resolvedModel: 'claude-other' },
      { value: 'default', resolvedModel: 'claude-opus-5-5' },
    ]),
    'claude-opus-5-5',
  )
  assert.equal(await says([{ value: 'default' }]), null)
  assert.equal(await says(undefined), null)
  assert.equal(await defaultModelOf({ supportedModels: () => Promise.reject(new Error('no')) }), null, 'a name never stops the start')

  let login: { kind: LoginKind | null; plan?: string } = { kind: 'api_key' }
  const known = new ClaudeDefault(() => login)
  assert.equal(known.model, null)
  known.learned('claude-opus-5-5')
  assert.equal(known.model, 'claude-opus-5-5')
  login = { kind: 'login', plan: 'pro' }
  assert.equal(known.model, null, 'another login can have another default')
  known.learned('claude-sonnet-5-5')
  assert.equal(known.model, 'claude-sonnet-5-5')
})

test('a message that is sent again while its runtime starts is in the chat once', async () => {
  const waiting: (() => void)[] = []
  const t = fixture({ start: () => new Promise((resolve) => void waiting.push(resolve)) })
  t.store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', provider: 'gemini', model: null })
  const both = [t.send(1), t.send(1)]
  await t.until(() => waiting.length === 2)
  for (const go of waiting) go()
  const answers = await Promise.all(both)
  assert.deepEqual(
    answers.map((a) => a.status),
    [202, 202],
  )
  const [first, second] = (await Promise.all(answers.map((a) => a.json()))) as any[]
  assert.equal(first.seq, second.seq)
  assert.equal(t.events('user.message').length, 1)
  await t.ended(1)
  t.manager.shutdown()
})

test('the switch: a slow start that failed is told at once to the next message, until a choice of the page or a changed key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-model-slow-'))
  let checks = 0
  const runtimes = new RuntimeSwitch({
    env: {},
    cfg: {
      dataDir: dir,
      agentCwd: dir,
      worktreesDir: join(dir, 'wt'),
      callbackApps: {},
      mcp: { servers: {} },
      mcpProxy: new McpProxy({}, 'http://127.0.0.1:8787'),
    } as any,
    log: () => {},
    version: 't',
    target: null,
    codexModel: () => null,
    endpoint: () => null,
    check: async () => {
      checks++
      throw new Error('no answer')
    },
    slowMs: 0,
    waitMs: 0,
  })
  await assert.rejects(runtimes.ensure('codex'), /no answer/)
  await assert.rejects(runtimes.ensure('codex'), /no answer/)
  assert.equal(checks, 1, 'not checked again for each message')
  await runtimes.askKeys()
  await assert.rejects(runtimes.ensure('codex'), /no answer/)
  assert.equal(checks, 2, 'a changed key tries again')
  await assert.rejects(runtimes.use('codex'), /no answer/)
  assert.equal(checks, 3, 'a choice of the page tries again')
  runtimes.stop()
})

test('the title of a chat: on the runtime of that chat, and on no other while it does not run', async () => {
  const t = fixture()
  t.store.createSession({ id: S, userEmail: 'a@example.com', permissionMode: 'default', provider: 'gemini', model: null })
  const title = (body: object) => t.post('/titles', { text: 'Why did the cost jump?', ...body })
  assert.equal((await title({ sessionId: S })).status, 503)
  assert.equal((await title({ sessionId: 'b'.repeat(24) })).status, 404)
  assert.deepEqual(t.titled, [])
  assert.equal((await t.send(1)).status, 202)
  await t.ended(1)
  assert.equal((await title({ sessionId: S })).status, 200)
  t.store.createSession({ id: 'c'.repeat(24), userEmail: 'a@example.com', permissionMode: 'default', provider: 'claude', model: null })
  assert.equal((await title({ sessionId: 'c'.repeat(24) })).status, 200)
  assert.equal((await title({})).status, 200)
  assert.deepEqual(t.titled, ['gemini', 'claude', 'new work'])
  t.manager.shutdown()
})
