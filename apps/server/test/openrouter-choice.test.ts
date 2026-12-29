// When a model of OpenRouter becomes active, and what it may do until then (runtime/openrouter-choice.ts). No Codex, no network.

import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { OpenRouterChoice, type OpenRouterHost, ToolTests } from '../src/runtime/openrouter-choice.ts'
import { isFixedModel } from '../src/runtime/openrouter.ts'
import { openRouterSetup } from '../src/runtime/openrouter-setup.ts'
import type { ToolTestOutcome } from '../src/runtime/tool-test.ts'

const GLM = 'z-ai/glm-5.4'
const KIMI = 'moonshotai/kimi-k3.2-flash'
const PASSED: ToolTestOutcome = { state: 'passed' }
const FAILED: ToolTestOutcome = { state: 'failed', part: 'change' }
const NO_CREDIT: ToolTestOutcome = { state: 'stopped', reason: 'credit', text: '402' }

const newFile = () => join(mkdtempSync(join(tmpdir(), 'openrouter-')), 'openrouter-models.json')

/** The results in a file, with a test whose next outcomes `outcomes` gives; none left: the model passes. */
function testsOf(file = newFile(), codex: () => string | null = () => 'codex-cli 1', now?: () => number) {
  const outcomes: (ToolTestOutcome | Promise<ToolTestOutcome>)[] = []
  const ran: string[] = []
  const tests = new ToolTests({
    file,
    codexVersion: codex,
    contextOf: async (model) => (model === 'nobody/none' ? null : 200_000),
    run: async (model) => {
      ran.push(model)
      return (await outcomes.shift()) ?? PASSED
    },
    log: () => {},
    now,
  })
  return { tests, outcomes, ran, file }
}

test('a model with no result can only read; one that passed is open, and stays so after a restart', async () => {
  const { tests, file } = testsOf()
  assert.match(tests.gate(GLM)!, /has not finished/)
  await tests.test(GLM)
  assert.equal(tests.gate(GLM), null)
  assert.equal(tests.contextOf(GLM), 200_000)
  assert.equal(testsOf(file).tests.gate(GLM), null)
  assert.equal(statSync(file).mode & 0o777, 0o600)
})

test('another Codex, or one of an unknown version, needs a new test', async () => {
  const { tests, file } = testsOf()
  await tests.test(GLM)
  assert.match(testsOf(file, () => 'codex-cli 2').tests.gate(GLM)!, /has not finished/)
  assert.match(testsOf(file, () => null).tests.gate(GLM)!, /has not finished/)
})

test('a file that is damaged, or that somebody wrote in another form, opens no model', () => {
  const file = newFile()
  for (const text of ['{', '{"models":{"z-ai/glm-5.4":{"passed":true}}}', '[]', 'null']) {
    writeFileSync(file, text)
    assert.match(testsOf(file).tests.gate(GLM)!, /has not finished/, text)
  }
  assert.match(testsOf().tests.gate('constructor')!, /has not finished/)
})

test('a failed test runs once more; two failures count', async () => {
  const { tests, outcomes, ran } = testsOf()
  outcomes.push(FAILED)
  await tests.test(GLM)
  assert.equal(tests.gate(GLM), null)
  outcomes.push(FAILED, FAILED)
  await tests.test(KIMI)
  assert.match(tests.gate(KIMI)!, /did not pass/)
  assert.deepEqual(ran, [GLM, GLM, KIMI, KIMI])
})

test('a test that stopped is no result, and says why; an old result goes on to count', async () => {
  const { tests, outcomes } = testsOf()
  outcomes.push(NO_CREDIT)
  await tests.test(GLM)
  assert.deepEqual(tests.state(GLM), { state: 'stopped', reason: 'credit' })
  assert.match(tests.gate(GLM)!, /has not finished/)
  await tests.test(GLM)
  outcomes.push(NO_CREDIT)
  await tests.test(GLM)
  assert.equal(tests.gate(GLM), null)
  await tests.test('nobody/none')
  assert.deepEqual(tests.state('nobody/none'), { state: 'stopped', reason: 'model' })
})

test('two asks for one model are one test, and tests of two models do not run side by side', async () => {
  const { tests, outcomes, ran } = testsOf()
  let end = (_: ToolTestOutcome) => {}
  outcomes.push(new Promise((resolve) => (end = resolve)))
  const first = tests.test(GLM)
  assert.equal(tests.test(GLM), first)
  const second = tests.test(KIMI)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(ran, [GLM])
  assert.deepEqual(tests.state(KIMI), { state: 'running', reason: null })
  end(PASSED)
  await Promise.all([first, second])
  assert.deepEqual(ran, [GLM, KIMI])
})

/** The choice with a host that notes what happens. */
function choiceOf(over: { provider?: string; inSettings?: boolean; model?: string; key?: boolean; file?: string } = {}) {
  const set = testsOf(over.file)
  const now = { provider: 'openrouter', inSettings: false, model: GLM, key: true, running: 'claude', ...over }
  const said: (string | undefined)[] = []
  let changed = 0
  const host: OpenRouterHost = {
    chosen: () => (now.provider === 'openrouter' ? { inSettings: now.inSettings } : null),
    wanted: () => now.model,
    hasKey: () => now.key,
    isRunning: () => now.running === 'openrouter',
    start: async () => {},
    use: async () => void (now.running = 'openrouter'),
    modelChanged: () => void changed++,
    notRunning: (line) => said.push(line),
    log: () => {},
  }
  return { ...set, choice: new OpenRouterChoice(set.tests, host), now, said, host, changed: () => changed }
}

test('a choice of the page runs once its model passed', async () => {
  const { choice, now, outcomes } = choiceOf()
  let end = (_: ToolTestOutcome) => {}
  outcomes.push(new Promise((resolve) => (end = resolve)))
  const done = choice.follow()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(now.running, 'claude')
  assert.deepEqual(choice.report(), { model: GLM, state: 'running', reason: null, runs: null })
  end(PASSED)
  await done
  assert.equal(now.running, 'openrouter')
  assert.deepEqual(choice.report(), { model: GLM, state: 'passed', reason: null, runs: GLM })
})

test('no key: no test runs, and the provider of before goes on', async () => {
  const { choice, now, ran } = choiceOf({ key: false })
  await choice.follow()
  assert.deepEqual([now.running, ran], ['claude', []])
  now.key = true
  await choice.follow()
  assert.equal(now.running, 'openrouter')
})

test('a model that failed does not run until the owner lets it read, and then it can only read', async () => {
  const { choice, now, outcomes, said, tests, ran } = choiceOf()
  outcomes.push(FAILED, FAILED)
  await choice.follow()
  assert.equal(now.running, 'claude')
  assert.equal(choice.report()!.state, 'failed')
  assert.match(said.at(-1)!, /did not pass the tool test/)
  await choice.follow()
  assert.equal(ran.length, 2, 'it is not tested again by itself')
  assert.equal(choice.ask('read-only', KIMI), false, 'another model than the chosen one')
  assert.equal(choice.ask('read-only', GLM), true)
  await choice.follow()
  assert.equal(now.running, 'openrouter')
  assert.equal(choice.report()!.state, 'read_only')
  assert.match(tests.gate(GLM)!, /did not pass/)
  // "Test again" can open it.
  assert.equal(choice.ask('test', GLM), true)
  await choice.follow()
  assert.equal(choice.report()!.state, 'passed')
  assert.equal(tests.gate(GLM), null)
})

test('"read only" is only for a model that failed: never a way around a test that did not run', async () => {
  const { choice, outcomes } = choiceOf()
  outcomes.push(NO_CREDIT)
  await choice.follow()
  assert.equal(choice.ask('read-only', GLM), false)
  assert.equal(choice.report()!.state, 'stopped')
})

test('the ids that the page refuses are no fixed model here either', () => {
  for (const id of [GLM, KIMI, 'qwen/qwen4-max', 'z-ai/glm-5.4:thinking']) assert.ok(isFixedModel(id), id)
  for (const id of [
    'openrouter/auto',
    '@preset/mine',
    '~vendor/x-latest',
    `${GLM}:free`,
    `${GLM}:online`,
    `${GLM}:batch`,
    'glm-5.4',
    'z-ai/',
  ])
    assert.ok(!isFixedModel(id), id)
})

test('a test that stopped does not start again by itself, however often the choice is looked at', async () => {
  const { choice, outcomes, ran, tests } = choiceOf()
  outcomes.push(NO_CREDIT)
  for (let n = 0; n < 5; n++) await choice.follow()
  assert.deepEqual(ran, [GLM])
  // "Test again", and another key, start it.
  outcomes.push(NO_CREDIT)
  choice.ask('test', GLM)
  await choice.follow()
  assert.deepEqual(ran, [GLM, GLM])
  tests.keyChanged()
  await choice.follow()
  assert.equal(choice.report()!.state, 'passed')
  assert.deepEqual(ran, [GLM, GLM, GLM])
})

test('chats and jobs start a test that stopped again some times only, and another key gives them new tries', async () => {
  let time = 0
  const { tests, outcomes, ran } = testsOf(undefined, undefined, () => time)
  const hours = async (n: number) => {
    for (; n > 0; n--, time += 3_600_000) {
      outcomes.splice(0, 9, NO_CREDIT)
      await tests.testIfNew(GLM)
    }
  }
  await hours(24)
  assert.equal(ran.length, 3)
  tests.keyChanged()
  await hours(24)
  assert.equal(ran.length, 6)
})

test('a model whose test a chat started is waited for, and runs when it passed', async () => {
  for (const running of ['claude', 'openrouter']) {
    const { choice, now, outcomes, tests, ran } = choiceOf()
    if (running === 'openrouter') await choice.follow()
    let end = (_: ToolTestOutcome) => {}
    outcomes.push(new Promise((resolve) => (end = resolve)))
    void tests.testIfNew(KIMI)
    now.model = KIMI
    const done = choice.follow()
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(choice.report()!.state, 'running')
    end(PASSED)
    await done
    assert.deepEqual(choice.report(), { model: KIMI, state: 'passed', reason: null, runs: KIMI })
    assert.equal(ran.filter((model) => model === KIMI).length, 1)
  }
})

test('another key during a test: what the old key stopped does not count, and the test runs with the new one', async () => {
  const { choice, outcomes, tests, ran } = choiceOf()
  let end = (_: ToolTestOutcome) => {}
  outcomes.push(new Promise((resolve) => (end = resolve)))
  const done = choice.follow()
  await new Promise((resolve) => setTimeout(resolve, 10))
  tests.keyChanged()
  end(NO_CREDIT)
  await done
  assert.deepEqual(choice.report(), { model: GLM, state: 'passed', reason: null, runs: GLM })
  assert.deepEqual(ran, [GLM, GLM])
})

test('a new model waits for its test while the old one goes on', async () => {
  const { choice, now, outcomes, changed } = choiceOf()
  await choice.follow()
  now.model = KIMI
  outcomes.push(FAILED, FAILED)
  await choice.follow()
  assert.equal(choice.model(), GLM)
  assert.deepEqual(choice.report(), { model: KIMI, state: 'failed', reason: null, runs: GLM })
  const before = changed()
  choice.ask('test', KIMI)
  await choice.follow()
  assert.equal(choice.model(), KIMI)
  assert.ok(changed() > before)
})

test('a choice that changes during the test: the end of that test starts nothing', async () => {
  const { choice, now, outcomes } = choiceOf()
  let end = (_: ToolTestOutcome) => {}
  outcomes.push(new Promise((resolve) => (end = resolve)))
  const done = choice.follow()
  await new Promise((resolve) => setTimeout(resolve, 10))
  now.provider = 'claude'
  end(PASSED)
  await done
  assert.equal(now.running, 'claude')
  assert.equal(choice.report(), null)
})

test('after a restart the model of before runs at once, also while another one is tested', async () => {
  const { choice, file } = choiceOf()
  await choice.follow()
  const again = choiceOf({ file, model: KIMI })
  let end = (_: ToolTestOutcome) => {}
  again.outcomes.push(new Promise((resolve) => (end = resolve)))
  await again.choice.atStart()
  assert.equal(again.now.running, 'openrouter')
  const done = again.choice.follow()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(again.choice.model(), GLM)
  end(PASSED)
  await done
  assert.equal(again.choice.model(), KIMI)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).active, KIMI)
})

test('a first start with no result starts nothing by itself', async () => {
  const { choice, now } = choiceOf()
  await choice.atStart()
  assert.equal(now.running, 'claude')
})

test('a model of an earlier time with OpenRouter does not come back for a new choice', async () => {
  const { choice, now, outcomes } = choiceOf()
  await choice.follow()
  now.running = 'claude'
  now.model = KIMI
  outcomes.push(FAILED, FAILED)
  await choice.follow()
  assert.equal(now.running, 'claude')
  assert.equal(choice.report()!.runs, null)
})

test('MADISON_PROVIDER=openrouter runs at once, read-only until the test passed', async () => {
  const { choice, now, outcomes, tests } = choiceOf({ inSettings: true })
  await choice.atStart()
  assert.equal(now.running, 'openrouter')
  assert.match(tests.gate(GLM)!, /has not finished/)
  outcomes.push(FAILED, FAILED)
  await choice.follow()
  assert.equal(now.running, 'openrouter')
  assert.match(tests.gate(GLM)!, /did not pass/)
  assert.equal(choice.report()!.state, 'failed')
})

test('a runtime that does not start is said, and nothing changes', async () => {
  const { choice, now, said, host } = choiceOf()
  host.start = async () => {
    throw new Error('no Codex')
  }
  await choice.follow()
  assert.equal(now.running, 'claude')
  assert.deepEqual(said, [undefined])
})

test('a start that fails with a key of the page is not tried again and again', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'openrouter-'))
  let starts = 0
  const runtimes: any = {
    openrouter: null,
    running: 'claude',
    isUp: () => false,
    openRouterKeyChanged: () => {},
    // As the switch does: a new runtime each time, dropped when its check fails.
    ensure: async () => {
      if (++starts > 20) return
      runtimes.openrouter = setup.runtime()
      await runtimes.openrouter.key.ask()
      runtimes.openrouter.key.stop()
      runtimes.openrouter = null
      throw new Error('no Codex')
    },
  }
  const setup = openRouterSetup({
    env: { CODEX_BIN: '/bin/false' },
    cfg: { dataDir, mcp: { servers: {} }, mcpProxy: {} } as any,
    log: () => {},
    version: 'test',
    target: { baseUrl: 'http://web:3000', token: 't' } as any,
    runtimes: () => runtimes,
    modelChoice: () =>
      ({ wanted: () => 'openrouter', report: () => ({ chosenFrom: 'app' }), appModel: () => GLM, failed: () => {} }) as any,
    fetchImpl: (async () => Response.json({ key: ['sk', 'or', 'v1', 'made-up-key-abcdefghijklmnop0123'].join('-') })) as typeof fetch,
  })
  await setup.choice.follow()
  await new Promise((resolve) => setTimeout(resolve, 200))
  await setup.choice.follow()
  assert.ok(starts >= 2 && starts <= 4, String(starts))
})
