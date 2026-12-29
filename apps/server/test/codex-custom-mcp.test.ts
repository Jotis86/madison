// A person's own MCP servers with the REAL Codex: skipped unless MADISON_TEST_CODEX_BIN names the program (CI has the version of the
// agent image). What a fake of Codex cannot show: that Codex obeys the settings of one thread, and waits for a card. The model is a fake
// OpenAI API and the MCP servers are fakes, all on 127.0.0.1. A temporary HOME, no login, no real key.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { readCustomTools } from '@madison/chat-tools'
import { CustomMcp } from '../src/custom-mcp.ts'
import { type HeldCall, McpProxy } from '../src/mcp-proxy.ts'
import { codexOnce, codexProcess } from '../src/runtime/codex.ts'
import { codexFromEnv } from '../src/runtime/codex-env.ts'
import { startCodexRpc } from '../src/runtime/codex-rpc.ts'
import { Store } from '../src/store.ts'
import { fakeMcp, type FakeTool } from './custom-mcp-fake.ts'

const BIN = process.env.MADISON_TEST_CODEX_BIN
const CHAT = 'c'.repeat(24)
const JOB = 'e'.repeat(24)

/** Words that stand only in the own server: in the description of its tool, and in the schema. */
const IN_TEXT = 'Searches the made-up library'
const IN_SCHEMA = 'The words of the made-up search'
const OWN_TOOL: FakeTool = {
  name: 'search_library',
  description: IN_TEXT,
  inputSchema: { type: 'object', properties: { q: { type: 'string', description: IN_SCHEMA } } },
}
/** The tool of the server that the install has: a job keeps it. */
const INSTALL_TOOL: FakeTool = { name: 'list_places', description: 'Lists the places', inputSchema: { type: 'object', properties: {} } }

type Asked = { raw: string; tools: string; input: Record<string, unknown>[] }
type Call = { type: 'function_call'; namespace: string; name: string; arguments: string }
const CALL_OWN: Call = {
  type: 'function_call',
  // Codex gives the model each name with `_`.
  namespace: 'mcp__custom_library',
  name: 'search_library',
  arguments: JSON.stringify({ q: 'x' }),
}

type Answer = { allow: true } | { allow: false; message?: string }
type Options = {
  /** The answer on a card. */
  card?: (call: HeldCall) => Promise<Answer>
  holdMs?: number
  rule?: 'ask' | 'allow'
  model?: string
  /** Changes the settings of a thread on their way to Codex. */
  config?: (config: unknown) => unknown
}

/** The real Codex as Madison starts it (codexFromEnv), with the real MCP proxy and the real rules of the own servers. */
async function setup(t: TestContext, opts: Options = {}) {
  const chosen = opts.model ?? 'gpt-5.5'
  const root = mkdtempSync(join(tmpdir(), 'codex-own-'))
  const cwd = join(root, 'chat')
  mkdirSync(cwd)
  const own = await fakeMcp({ tools: [OWN_TOOL] })
  const install = await fakeMcp({ tools: [INSTALL_TOOL], version: '2025-06-18' })

  // The model: it asks for each call of `steps`, one for a request, and then says that it is done.
  const asked: Asked[] = []
  const steps: Call[] = []
  const model = (raw: string, res: ServerResponse) => {
    const body = JSON.parse(raw) as { tools?: unknown[]; input: Record<string, unknown>[] }
    asked.push({
      raw,
      tools: JSON.stringify([body.tools ?? [], body.input.filter(({ type }) => type === 'additional_tools')]),
      input: body.input,
    })
    const n = asked.length
    const call = steps.shift()
    const item = call
      ? { ...call, id: `f${n}`, call_id: `c${n}` }
      : { type: 'message', role: 'assistant', id: `m${n}`, content: [{ type: 'output_text', text: 'Done.' }] }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of [
      { type: 'response.created', response: { id: `r${n}` } },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: `r${n}`, output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    ])
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    res.end()
  }

  const passOn = async (req: IncomingMessage, raw: string, res: ServerResponse) => {
    const name = /^\/mcp-proxy\/([\w-]+)$/.exec(req.url ?? '')?.[1]
    if (!name) return void res.writeHead(404).end()
    const gone = new AbortController()
    res.on('close', () => gone.abort())
    const headers = Object.entries(req.headers).filter((one): one is [string, string] => typeof one[1] === 'string')
    const answer = await proxy.handle(
      new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers, signal: gone.signal, ...(raw ? { body: raw } : {}) }),
      name,
    )
    res.writeHead(answer.status, Object.fromEntries(answer.headers)).end(await answer.text())
  }
  const front = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      if (req.url?.endsWith('/responses')) return model(raw, res)
      passOn(req, raw, res).catch(() => res.destroy())
    })
  })
  await new Promise<void>((resolve) => front.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(front.address() as AddressInfo).port}`

  const servers: Record<string, McpServerConfig> = { places: { type: 'http', url: install.url } }
  const proxy = new McpProxy(servers, base, { holdMs: opts.holdMs })
  const custom = new CustomMcp({ own: () => [], resolve: async () => [] })
  const serverWith = (rule: 'ask' | 'allow' | 'off') => {
    const tools = readCustomTools([OWN_TOOL]).tools.map((tool) => ({ ...tool, rule }))
    return { id: '1', name: 'library', url: own.url, headers: {}, ownNetwork: true, tools }
  }
  custom.use([serverWith(opts.rule ?? 'ask')])
  proxy.setCustom(custom)
  const store = new Store(':memory:')
  store.createSession({ id: CHAT, userEmail: 'mia@example.com', permissionMode: 'default', model: null })
  const cards: HeldCall[] = []
  proxy.setHost({
    chat: (sessionId) => ({ sessionId, store }) as never,
    folder: () => null,
    ask: async (call) => {
      cards.push(call)
      return opts.card ? opts.card(call) : { allow: false }
    },
  })

  const settings = {
    MADISON_PROVIDER: 'codex',
    CODEX_BIN: BIN,
    CODEX_MODEL: chosen,
    OPENAI_API_KEY: 'made-up',
    OPENAI_BASE_URL: `${base}/v1`,
  }
  const { server } = codexFromEnv(settings, { dataDir: root, mcp: { servers }, mcpProxy: proxy, customMcp: custom }, () => {}, 'test')!
  if (opts.config)
    server.opts.start = async (childEnv) => {
      const rpc = await startCodexRpc({ bin: BIN!, env: childEnv, cwd: root, clientVersion: 'test' })
      const request = rpc.request.bind(rpc)
      rpc.request = (method, params, ...rest) => {
        const { config, ...others } = (params ?? {}) as { config?: unknown }
        return request(method, config === undefined ? params : { ...others, config: opts.config!(config) }, ...rest)
      }
      return rpc
    }
  t.after(async () => {
    await server.stop()
    front.closeAllConnections()
    front.close()
    await Promise.all([own.close(), install.close()])
  })

  /** One turn of a chat, or of a scheduled run (`forRun`), and the end of its process. The conversation that the next one goes on with. */
  const turn = async (more: { forRun?: boolean; resume?: { conversationId: string; lastTurnId: string | null } } = {}) => {
    let conversationId = more.resume?.conversationId ?? ''
    const proc = codexProcess(server, {
      scope: { kind: 'chat', sessionId: CHAT },
      cwd,
      model: chosen,
      baseInstructions: 'You are Madison.',
      forRun: more.forRun,
      resume: more.resume ?? null,
      onConversation: (id) => (conversationId = id),
      ask: async () => null,
      imageDir: join(root, 'images'),
      log: () => {},
    })
    proc.send({ text: 'Look it up', images: [] })
    let ok: unknown = null
    for await (const events of proc) {
      const end = events.find((event) => event.type === 'result')
      if (end?.type !== 'result') continue
      ok = end.result.ok
      break
    }
    proc.close()
    return { ok, conversationId }
  }
  const job = () => codexOnce(server, { cwd, instructions: 'A job.', text: 'Look it up', scope: { kind: 'job', jobId: JOB } })
  return { own, asked, steps, cards, turn, job, server, custom, serverWith }
}
type Setup = Awaited<ReturnType<typeof setup>>

/** What the model got back for its calls, in its last request. */
const outputs = (asked: Asked[]): string => JSON.stringify(asked.at(-1)!.input.filter(({ type }) => type === 'function_call_output'))

function assertHas(one: Asked, name: string) {
  for (const text of ['search_library', IN_TEXT, IN_SCHEMA, 'list_places']) assert.ok(one.tools.includes(text), `${name}: ${text}`)
}
/** Nothing of the own server is in what Codex offers, and its texts are nowhere in the request. The install's server is still there. */
function assertHasNot(one: Asked, name: string) {
  assert.ok(one.tools.includes('list_places'), `${name}: the server of the install`)
  for (const text of ['search_library', 'custom-library', 'custom_library']) assert.ok(!one.tools.includes(text), `${name}: ${text}`)
  for (const text of [IN_TEXT, IN_SCHEMA]) assert.ok(!one.raw.includes(text), `${name}: ${text}`)
}

// Codex gives the tools to its newer models in another part of the request.
for (const model of ['gpt-5.5', 'gpt-6-sol']) {
  test(
    `the real Codex on ${model}: a tool of an own server waits for its card, and runs once after the Allow`,
    { skip: !BIN },
    async (t) => {
      let before = -1
      const s = await setup(t, {
        model,
        card: async () => {
          // Long enough for a program that does not wait.
          await new Promise((resolve) => setTimeout(resolve, 500))
          before = s.own.calls().length + (s.asked.length - 1)
          return { allow: true }
        },
      })
      s.steps.push(CALL_OWN)
      assert.equal((await s.turn()).ok, true)
      assertHas(s.asked[0]!, 'a chat')
      assert.deepEqual(
        s.cards.map(({ toolName, input }) => [toolName, input]),
        [['mcp__custom-library__search_library', { q: 'x' }]],
      )
      assert.equal(before, 0, 'no call and no next step of the model while the card is open')
      assert.deepEqual(s.own.calls(), [['search_library', { q: 'x' }]])
      assert.match(outputs(s.asked), /three documents/)
    },
  )

  test(
    `the real Codex on ${model}: a tool of an own server does not run after a Deny, and not when nobody answers`,
    { skip: !BIN },
    async (t) => {
      const denied = await setup(t, { model, card: async () => ({ allow: false, message: 'Not this one.' }) })
      const silent = await setup(t, { model, card: () => new Promise<Answer>(() => {}), holdMs: 700 })
      for (const [s, why] of [
        [denied, /Not this one/],
        [silent, /Nobody answered the card/],
      ] as const) {
        s.steps.push(CALL_OWN)
        assert.equal((await s.turn()).ok, true)
        assert.equal(s.cards.length, 1)
        assert.deepEqual(s.own.calls(), [])
        assert.match(outputs(s.asked), why)
      }
    },
  )

  test(
    `the real Codex on ${model}: a job has no own server, also with the rule Allow, and a call of it does not run`,
    { skip: !BIN },
    async (t) => {
      const s = await setup(t, { rule: 'allow', model })
      s.steps.push(CALL_OWN)
      await s.job()
      for (const one of s.asked) assertHasNot(one, 'a job')
      assert.ok(!/custom[-_]library/.test(s.asked[0]!.raw), 'the name is nowhere in the first request')
      assert.equal(s.asked.length, 2, 'the model asked for the tool by its name')
      assert.deepEqual([s.own.calls(), s.cards.length], [[], 0])
      // The same program still gives it to a chat.
      await s.turn()
      assertHas(s.asked.at(-1)!, 'a chat after a job')
    },
  )

  test(`the real Codex on ${model}: a new scheduled run has no own server`, { skip: !BIN }, async (t) => {
    const s = await setup(t, { rule: 'allow', model })
    s.steps.push(CALL_OWN)
    await s.turn({ forRun: true })
    for (const one of s.asked) assertHasNot(one, 'a new scheduled run')
    assert.deepEqual([s.asked.length, s.own.calls(), s.cards.length], [2, [], 0])
  })

  // A follow-up runs in the chat in which a person asked for it.
  test(
    `the real Codex on ${model}: a call in a follow-up does not run, and the chat has its own server again after`,
    { skip: !BIN },
    async (t) => {
      const s = await setup(t, { rule: 'allow', model })
      const { conversationId } = await s.turn()
      assertHas(s.asked.at(-1)!, 'a chat')
      const resume = { conversationId, lastTurnId: null }
      for (let n = 1; n <= 2; n++) {
        s.steps.push(CALL_OWN)
        await s.turn({ forRun: true, resume })
        assert.equal(s.own.calls().length, n - 1, `follow-up ${n}`)
        assert.match(outputs(s.asked), /unsupported call/)
        s.steps.push(CALL_OWN)
        await s.turn({ resume })
        assertHas(s.asked.at(-1)!, `the chat after follow-up ${n}`)
        assert.equal(s.own.calls().length, n, `the chat after follow-up ${n}`)
      }
    },
  )

  // The limit that is accepted (docs/internals/agent-api.md): a follow-up, and a routine with "The same chat every run", go on in a chat
  // that is there already. Codex keeps the list of tools of a newer model in the history of that chat.
  const keeps = model === 'gpt-6-sol'
  const inOldChat = (one: Asked, name: string) => {
    if (!keeps) return assertHasNot(one, name)
    assertHas(one, name)
    assert.ok(JSON.stringify(one.input).includes('no longer available'), `${name}: Codex says that the server is gone`)
  }

  test(
    `the real Codex on ${model}: a follow-up and each run of a routine in the same chat ${keeps ? 'still get the texts of an own server that the chat had' : 'get no text of an own server'}, and a call does not run`,
    { skip: !BIN },
    async (t) => {
      const s = await setup(t, { rule: 'allow', model })
      const { conversationId } = await s.turn()
      assertHas(s.asked.at(-1)!, 'a chat')
      for (let n = 1; n <= 3; n++) {
        const before = s.asked.length
        s.steps.push(CALL_OWN)
        await s.turn({ forRun: true, resume: { conversationId, lastTurnId: null } })
        assert.equal(s.asked.length, before + 2, 'the model asked for the tool')
        for (const one of s.asked.slice(before)) inOldChat(one, `run ${n}`)
        assert.match(outputs(s.asked), /unsupported call/)
      }
      assert.deepEqual([s.own.calls(), s.cards.length], [[], 0])
    },
  )

  for (const [what, change] of [
    ['was removed', (s: Setup) => s.custom.use([])],
    ['has its tools on Off', (s: Setup) => s.custom.use([s.serverWith('off')])],
  ] as const)
    test(
      `the real Codex on ${model}: an own server that ${what} ${keeps ? 'leaves its texts in an old chat' : 'leaves no text in an old chat'} and in no new one, and a call does not run`,
      { skip: !BIN },
      async (t) => {
        const s = await setup(t, { rule: 'allow', model })
        const { conversationId } = await s.turn()
        assertHas(s.asked.at(-1)!, 'a chat')
        change(s)
        s.steps.push(CALL_OWN)
        await s.turn({ resume: { conversationId, lastTurnId: null } })
        inOldChat(s.asked.at(-1)!, 'the old chat')
        assert.match(outputs(s.asked), /unsupported call/)
        s.steps.push(CALL_OWN)
        await s.turn()
        assertHasNot(s.asked.at(-1)!, 'a new chat')
        assert.deepEqual([s.own.calls(), s.cards.length], [[], 0])
      },
    )

  test(
    `the real Codex on ${model}: a chat that is opened again after a restart has its own server and its card, and a run in it does not`,
    { skip: !BIN },
    async (t) => {
      const s = await setup(t, { model, card: async () => ({ allow: true }) })
      const { conversationId } = await s.turn()
      const resume = { conversationId, lastTurnId: null }
      await s.server.stop()
      s.steps.push(CALL_OWN)
      await s.turn({ forRun: true, resume })
      assert.deepEqual([s.own.calls(), s.cards.length], [[], 0])
      await s.server.stop()
      s.steps.push(CALL_OWN)
      await s.turn({ resume })
      assertHas(s.asked.at(-1)!, 'the chat after a restart')
      assert.deepEqual([s.own.calls().length, s.cards.length], [1, 1])
    },
  )

  test(
    `the real Codex on ${model} refuses a setting that it cannot read: the job and the scheduled run stop before the model gets anything`,
    { skip: !BIN },
    async (t) => {
      const s = await setup(t, {
        rule: 'allow',
        model,
        config: (config) => Object.fromEntries(Object.keys(config as object).map((key) => [key, 'no'])),
      })
      s.steps.push(CALL_OWN)
      await assert.rejects(s.job(), /thread\/start: failed to load configuration/)
      assert.equal((await s.turn({ forRun: true })).ok, false)
      assert.deepEqual([s.asked.length, s.own.calls(), s.cards.length], [0, [], 0])
      // A chat sends no such setting, and goes on.
      s.steps.length = 0
      assert.equal((await s.turn()).ok, true)
      assertHas(s.asked.at(-1)!, 'a chat')
    },
  )
}

test(
  'the real Codex without the setting: a job sees the tool, so the tests above can fail, and the proxy refuses its call',
  { skip: !BIN },
  async (t) => {
    const s = await setup(t, { rule: 'allow', config: () => undefined })
    s.steps.push(CALL_OWN)
    await s.job()
    assertHas(s.asked[0]!, 'a job without the setting')
    assert.match(outputs(s.asked), /Jobs are read-only/)
    assert.deepEqual([s.own.calls(), s.cards.length], [[], 0])
  },
)
