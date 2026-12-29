// The tool test of a model (runtime/tool-test.ts) with the REAL Codex against a fake OpenRouter on 127.0.0.1: skipped unless
// MADISON_TEST_CODEX_BIN names the program. No network, no real key.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fakeOpenRouter } from '../../../.github/fake-model/openrouter.mjs'
import { codexOnce } from '../src/runtime/codex.ts'
import { OpenRouterApi, openRouterServer, threadConfigFor } from '../src/runtime/openrouter.ts'
import { runToolTest } from '../src/runtime/tool-test.ts'

const BIN = process.env.MADISON_TEST_CODEX_BIN
const KEY = `sk-or-v1-${'made-up-'.repeat(4)}`

type Asked = { path: string; key: string; body: Record<string, any> | null }
const fake = fakeOpenRouter() as { server: import('node:http').Server; seen: Asked[] }
let env: NodeJS.ProcessEnv = {}
before(async () => {
  await new Promise<void>((resolve) => fake.server.listen(0, '127.0.0.1', resolve))
  env = { CODEX_BIN: BIN, MADISON_OPENROUTER_URL: `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}` }
})
after(() => {
  fake.server.closeAllConnections()
  fake.server.close()
})

const run = (model: string, { key = KEY, context = 128_000 }: { key?: string; context?: number } = {}) => {
  const home = mkdtempSync(join(tmpdir(), 'tool-test-'))
  const api = new OpenRouterApi(env)
  return runToolTest(
    (proxy) =>
      openRouterServer(env, api, {
        home,
        model,
        apiKey: () => key,
        proxy,
        servers: () => ({}),
        threadConfig: () => threadConfigFor(context),
        log: () => {},
        version: 'test',
      }),
    { cwd: home, turnMs: 60_000 },
  )
}

test('a model that uses the tools well passes', { skip: !BIN }, async () => {
  fake.seen.length = 0
  assert.deepEqual(await run('z-ai/glm-5.4'), { state: 'passed' })
  const calls = fake.seen.filter(({ path }) => path === '/api/v1/responses')
  assert.ok(calls.length >= 5)
  for (const { key, body } of calls) {
    assert.equal(key, KEY)
    assert.equal(body!.model, 'z-ai/glm-5.4')
    assert.equal(body!.store, false)
  }
  assert.ok(calls.at(-1)!.body!.text.format.strict, 'the last part asks for a strict form')
})

for (const part of ['read', 'change', 'order', 'answer'] as const)
  test(`a model that does not pass "${part}" fails there`, { skip: !BIN }, async () => {
    assert.deepEqual(await run(`test/fails-${part}`), { state: 'failed', part })
  })

// Codex sends a refused call some more times, so these wait: side by side.
describe('what stops the test', { concurrency: 5 }, () => {
  for (const [what, key, model, reason] of [
    ['a key that OpenRouter refuses', `${KEY}wrong`, 'z-ai/glm-5.4', 'key'],
    ['an account with no credit', `${KEY}empty`, 'z-ai/glm-5.4', 'credit'],
    ['a key that used up its limit', `${KEY}limit`, 'z-ai/glm-5.4', 'limit'],
    ['a model that no host has now', KEY, 'test/busy', 'model'],
    ['a model that OpenRouter does not have', KEY, 'test/none', 'model'],
  ] as const)
    test(`${what} stops the test, and says nothing of the model`, { skip: !BIN }, async () => {
      const outcome = await run(model, { key })
      assert.equal(outcome.state, 'stopped')
      assert.equal(outcome.state === 'stopped' && outcome.reason, reason, JSON.stringify(outcome))
    })
})

test('Codex takes the memory size of a thread from Madison', { skip: !BIN }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'tool-test-'))
  const server = openRouterServer(env, new OpenRouterApi(env), {
    home,
    model: 'test/small',
    apiKey: () => KEY,
    proxy: {
      processServers: () => ({ key: 'k'.repeat(64), servers: {}, release: () => {} }),
      bindThread: () => {},
      unbindThread: () => {},
    },
    servers: () => ({}),
    threadConfig: () => threadConfigFor(64_000),
    log: () => {},
    version: 'test',
  })
  t.after(() => server.stop())
  const { rpc } = await server.connection()
  const windows: unknown[] = []
  rpc.listen((n) => n.method === 'thread/tokenUsage/updated' && windows.push(n.params?.tokenUsage?.modelContextWindow))
  assert.equal(await codexOnce(server, { cwd: home, instructions: 'x', text: 'Hello' }), 'Hello from test/small.')
  // Codex keeps a part of the size for its own summary.
  assert.ok(windows.length > 0 && Number(windows[0]) <= 64_000 && Number(windows[0]) > 50_000, `${windows}`)
})
