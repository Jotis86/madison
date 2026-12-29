// The parts of OpenRouter put together for main.ts: its runtime, the tool test of its models, and the choice that waits for the test. Made
// only with the switch on (features.ts `openRouterOn`).

import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { CallbackTarget, Config } from '../config.ts'
import type { ModelChoiceWatch } from '../model-choice.ts'
import { codexEnv } from './codex.ts'
import { codexBinOf } from './codex-env.ts'
import {
  isFixedModel,
  OPENROUTER_DEFAULT_MODEL,
  OpenRouterApi,
  openRouterFromEnv,
  type OpenRouterRuntime,
  openRouterServer,
  openRouterTestHome,
  threadConfigFor,
} from './openrouter.ts'
import { OpenRouterChoice, type OpenRouterTestReport, ToolTests } from './openrouter-choice.ts'
import type { RuntimeSwitch } from './switch.ts'
import { runToolTest } from './tool-test.ts'

export type OpenRouterSetup = {
  /** For the runtime switch: makes the runtime at its first use. */
  runtime: () => OpenRouterRuntime
  choice: OpenRouterChoice
  tests: ToolTests
  health: () => { openrouterKey?: 'settings' | 'app' | null; openrouterTest: OpenRouterTestReport | null }
  askKey: () => Promise<boolean>
  /** Resolves when the version of Codex is known: no model counts as tested before. */
  ready: Promise<void>
}

/** What `codex --version` prints, or null when the program does not run. The results of the test are for one version. */
const versionOf = (bin: string, home: string): Promise<string | null> =>
  new Promise((resolve) => {
    execFile(bin, ['--version'], { env: codexEnv(home), cwd: home, timeout: 15_000 }, (err, stdout) =>
      resolve(err ? null : stdout.trim().slice(0, 100) || null),
    )
  })

export function openRouterSetup(opts: {
  env: NodeJS.ProcessEnv
  cfg: Pick<Config, 'dataDir' | 'mcp' | 'mcpProxy' | 'customMcp'>
  log: (msg: string) => void
  version: string
  target: CallbackTarget | null
  runtimes: () => Pick<
    RuntimeSwitch,
    'openrouter' | 'running' | 'isUp' | 'ensure' | 'use' | 'openRouterModelChanged' | 'openRouterKeyChanged' | 'askOpenRouterKey'
  >
  modelChoice: () => Pick<ModelChoiceWatch, 'report' | 'wanted' | 'appModel' | 'failed'>
  fetchImpl?: typeof fetch
}): OpenRouterSetup {
  const { env, cfg, log, version, target, runtimes, modelChoice, fetchImpl } = opts
  const api = new OpenRouterApi(env, fetchImpl)
  // The test has a folder of its own: its made-up chats never stand beside those of a person.
  const home = openRouterTestHome(cfg.dataDir)
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const apiKey = () => runtimes().openrouter?.apiKey() ?? null
  let codex: string | null = null
  let lastKey: string | null = null
  const ready = versionOf(codexBinOf(env), home).then((found) => {
    codex = found
    if (!found) log('openrouter: Codex does not say its version, so no model counts as tested: each can only read')
  })
  const tests = new ToolTests({
    file: join(cfg.dataDir, 'openrouter-models.json'),
    codexVersion: () => codex,
    contextOf: async (model) => {
      // From `.env`, or from a custom endpoint of before: the page refuses such an id itself. It never passes, so it can only read.
      if (!isFixedModel(model)) return null
      await ready
      return api.contextOf(model)
    },
    run: (model, context) =>
      runToolTest(
        (proxy) =>
          openRouterServer(env, api, {
            home,
            model,
            apiKey,
            proxy,
            servers: () => ({}),
            threadConfig: () => threadConfigFor(context),
            log,
            version,
          }),
        { cwd: home },
      ),
    log,
  })
  const wanted = () => env.OPENROUTER_MODEL?.trim() || modelChoice().appModel('openrouter') || OPENROUTER_DEFAULT_MODEL
  const choice = new OpenRouterChoice(tests, {
    chosen: () => (modelChoice().wanted() === 'openrouter' ? { inSettings: modelChoice().report().chosenFrom === 'settings' } : null),
    wanted,
    hasKey: () => apiKey() !== null,
    isRunning: () => runtimes().running === 'openrouter',
    start: () => runtimes().ensure('openrouter'),
    use: () => runtimes().use('openrouter'),
    modelChanged: () => runtimes().openRouterModelChanged(),
    notRunning: (line) => modelChoice().failed(line),
    log,
  })
  return {
    choice,
    tests,
    ready,
    runtime: () =>
      openRouterFromEnv(env, cfg, log, version, {
        api,
        target,
        model: () => choice.model(),
        contextOf: (model) => {
          // A thread starts on it: a chat can have a model of its own, which nobody tested yet. It can also be the chosen one, which waits.
          if (apiKey() !== null) void tests.testIfNew(model)?.then(() => choice.follow())
          return tests.contextOf(model)
        },
        gate: (model) => tests.gate(model),
        onKey: (key) => {
          // After a start that failed, the next runtime brings the same key: that starts nothing, or the starts would never end.
          if (key === lastKey) return
          lastKey = key
          tests.keyChanged()
          runtimes().openRouterKeyChanged()
          void ready.then(() => choice.follow())
        },
        fetchImpl,
      }),
    health: () => {
      const { openrouter } = runtimes()
      return {
        ...(openrouter && runtimes().isUp('openrouter') ? { openrouterKey: openrouter.source() } : {}),
        openrouterTest: choice.report(),
      }
    },
    askKey: () => runtimes().askOpenRouterKey(),
  }
}
