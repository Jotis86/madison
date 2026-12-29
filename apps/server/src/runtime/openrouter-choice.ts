// Which model of OpenRouter may do what, and when a choice of one becomes active.
// - Each model has a result of the tool test (runtime/tool-test.ts), kept in a file of the service with the versions of Codex and of the
//   test. With another version the test runs again. A model with no good result can only read (`gate`), wherever it runs: in a chat with a
//   model of its own, in a job, or from the settings.
// - A choice of the page waits for the test: until its model passed, or the owner lets it only read, the model and the provider of before go on.

import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { ModelErrorKind } from '@madison/errors'
import { TOOL_TEST_VERSION, type ToolTestOutcome } from './tool-test.ts'

export type OpenRouterTestReport = {
  model: string
  /** `read_only`: it did not pass, and the owner lets it read and answer. `stopped`: no result, for `reason`. */
  state: 'running' | 'passed' | 'failed' | 'read_only' | 'stopped'
  reason: ModelErrorKind | null
  /** The model of new work now, or null while OpenRouter runs nothing. */
  runs: string | null
}

type Kept = {
  codex: string
  test: number
  passed: boolean
  /** The owner lets a model that did not pass read and answer. */
  readOnly: boolean
  context: number | null
}
type File = { active: string | null; models: Record<string, Kept> }

/** A chat or a job on a model whose test stopped starts it again after this time, and at most so many times for one key. */
const STOPPED_FOR_MS = 10 * 60_000
const MAX_TRIES = 3
/** At most this many models are kept: a person tries some, and the file does not grow for ever. */
const MAX_KEPT = 50

const isKept = (value: unknown): value is Kept => {
  const kept = value as Kept | null
  return (
    typeof kept === 'object' &&
    kept !== null &&
    typeof kept.codex === 'string' &&
    typeof kept.test === 'number' &&
    typeof kept.passed === 'boolean' &&
    typeof kept.readOnly === 'boolean' &&
    (kept.context === null || typeof kept.context === 'number')
  )
}

/** The results of the tool test, and the runs of it. */
export class ToolTests {
  private file: string
  private kept: File
  private codexVersion: () => string | null
  private runOne: (model: string, context: number) => Promise<ToolTestOutcome>
  private contextFor: (model: string) => Promise<number | null>
  private log: (msg: string) => void
  private running = new Map<string, Promise<void>>()
  private stopped = new Map<string, { reason: ModelErrorKind; at: number }>()
  /** How often `testIfNew` started the test of a model with this key. */
  private tries = new Map<string, number>()
  /** Counts the keys: a test that stops with an old one says nothing of the new one. */
  private keys = 0
  private now: () => number
  /** One test at a time: each has a Codex process of its own. */
  private last: Promise<unknown> = Promise.resolve()

  constructor(opts: {
    file: string
    /** The version of the Codex that runs; null while it is not known, and then no model counts as tested. */
    codexVersion: () => string | null
    run: (model: string, context: number) => Promise<ToolTestOutcome>
    /** The memory of a model; null when OpenRouter does not have the model. Throws with no answer. */
    contextOf: (model: string) => Promise<number | null>
    log: (msg: string) => void
    now?: () => number
  }) {
    this.now = opts.now ?? Date.now
    this.file = opts.file
    this.codexVersion = opts.codexVersion
    this.runOne = opts.run
    this.contextFor = opts.contextOf
    this.log = opts.log
    this.kept = this.read()
  }

  /** A file that cannot be read has no result: every model is tested again. */
  private read(): File {
    try {
      const { active, models } = JSON.parse(readFileSync(this.file, 'utf8')) as File
      return {
        active: typeof active === 'string' ? active : null,
        models: Object.fromEntries(Object.entries(models ?? {}).filter(([, value]) => isKept(value))),
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
        this.log('openrouter: the results of the tool test cannot be read: each model is tested again')
      return { active: null, models: {} }
    }
  }

  private write(): void {
    const next = `${this.file}.new`
    try {
      writeFileSync(next, JSON.stringify(this.kept), { mode: 0o600 })
      renameSync(next, this.file)
    } catch (err) {
      this.log(`openrouter: the results of the tool test are not kept: ${(err as NodeJS.ErrnoException).code ?? 'error'}`)
    }
  }

  private keptOf(model: string): Kept | undefined {
    return Object.hasOwn(this.kept.models, model) ? this.kept.models[model] : undefined
  }

  /** The result that counts now: of the Codex and the test of today. */
  private resultOf(model: string): 'passed' | 'failed' | null {
    const kept = this.keptOf(model)
    if (!kept || kept.test !== TOOL_TEST_VERSION || kept.codex !== this.codexVersion()) return null
    return kept.passed ? 'passed' : 'failed'
  }

  /** Why `model` can only read, in words for the model, or null when it passed. */
  gate(model: string): string | null {
    const result = this.resultOf(model)
    if (result === 'passed') return null
    return result === 'failed'
      ? 'This model did not pass the tool test of Madison.'
      : 'Madison has not finished the tool test of this model.'
  }

  /** The memory of a model, from its last test; null when Madison does not know it. */
  contextOf(model: string): number | null {
    return this.keptOf(model)?.context ?? null
  }

  /** The model of new work, as it was last. */
  get active(): string | null {
    return this.kept.active
  }

  setActive(model: string | null): void {
    if (this.kept.active === model) return
    this.kept.active = model
    this.write()
  }

  /** Whether new work may run on `model`: it passed, the owner lets it only read, or it is the one that runs already. */
  isReady(model: string): boolean {
    return this.kept.active === model || this.resultOf(model) === 'passed' || this.keptOf(model)?.readOnly === true
  }

  /** What the page shows of `model`; null when there is no test of it to tell of. */
  state(model: string): Pick<OpenRouterTestReport, 'state' | 'reason'> | null {
    if (this.running.has(model)) return { state: 'running', reason: null }
    const result = this.resultOf(model)
    if (result === 'passed') return { state: 'passed', reason: null }
    const stopped = this.stopped.get(model)
    if (stopped) return { state: 'stopped', reason: stopped.reason }
    if (result === 'failed') return { state: this.keptOf(model)?.readOnly ? 'read_only' : 'failed', reason: null }
    return null
  }

  /** The owner lets a model that did not pass read and answer. False for a model that has no such result. */
  letRead(model: string): boolean {
    if (this.resultOf(model) !== 'failed') return false
    this.kept.models[model]!.readOnly = true
    this.write()
    return true
  }

  /** Tests `model`. A test of it that runs is the one that counts. A failed run starts again once: a model can slip one time. */
  test(model: string): Promise<void> {
    const going = this.running.get(model)
    if (going) return going
    const work = this.last.then(() => this.testNow(model)).finally(() => this.running.delete(model))
    this.running.set(model, work)
    this.last = work
    return work
  }

  /** Another key is in use: a test that stopped says nothing of it. */
  keyChanged(): void {
    this.keys++
    this.stopped.clear()
    this.tries.clear()
  }

  /** For a chat on a model that has no result: its test starts beside the chat, which can only read until then. Null when none starts. */
  testIfNew(model: string): Promise<void> | null {
    if (this.resultOf(model) !== null || this.running.has(model)) return null
    const stopped = this.stopped.get(model)
    const tries = this.tries.get(model) ?? 0
    if (tries >= MAX_TRIES || (stopped && this.now() - stopped.at < STOPPED_FOR_MS)) return null
    this.tries.set(model, tries + 1)
    return this.test(model)
  }

  private async testNow(model: string): Promise<void> {
    this.stopped.delete(model)
    const { keys } = this
    const stop = (reason: ModelErrorKind, why: string): void => {
      if (keys === this.keys) this.stop(model, reason, why)
    }
    let context: number | null
    try {
      context = await this.contextFor(model)
    } catch (err) {
      return stop('down', (err as Error).message)
    }
    if (context === null) return stop('model', 'OpenRouter does not have this model')
    const codex = this.codexVersion()
    if (codex === null) return stop('other', 'the version of Codex is not known')
    let outcome: ToolTestOutcome
    try {
      outcome = await this.runOne(model, context)
      if (outcome.state === 'failed') outcome = await this.runOne(model, context)
    } catch (err) {
      return stop('other', (err as Error).message)
    }
    if (outcome.state === 'stopped') return stop(outcome.reason, outcome.text)
    const readOnly = outcome.state === 'failed' && this.keptOf(model)?.readOnly === true
    delete this.kept.models[model]
    this.kept.models[model] = { codex, test: TOOL_TEST_VERSION, passed: outcome.state === 'passed', readOnly, context }
    // The oldest go first, and never the one that runs.
    for (const old of Object.keys(this.kept.models).slice(0, -MAX_KEPT)) if (old !== this.kept.active) delete this.kept.models[old]
    this.write()
    this.log(`openrouter: the tool test of ${model}: ${outcome.state}${outcome.state === 'failed' ? ` (${outcome.part})` : ''}`)
  }

  private stop(model: string, reason: ModelErrorKind, why: string): void {
    this.stopped.set(model, { reason, at: this.now() })
    this.log(`openrouter: the tool test of ${model} stopped (${reason}): ${why.split('\n')[0]!.slice(0, 200)}`)
  }
}

/** What the page and the settings chose, and what it takes to follow them (main.ts). */
export type OpenRouterHost = {
  /** The chosen provider is OpenRouter; `inSettings`: MADISON_PROVIDER chose it, so it runs at once and can only read until the test passed. */
  chosen: () => { inSettings: boolean } | null
  /** The chosen model: OPENROUTER_MODEL, else the one of the page, else Madison's default. */
  wanted: () => string
  hasKey: () => boolean
  /** OpenRouter runs new work now. */
  isRunning: () => boolean
  /** Starts the runtime, with its first look for the key, and its check. New work stays where it is. */
  start: () => Promise<void>
  /** New work goes to OpenRouter. */
  use: () => Promise<unknown>
  /** After the model of new work can have changed: the chats go on with it from their next message. */
  modelChanged: () => void
  /** The choice does not run: in the words of `line`, or those of a failed start check. */
  notRunning: (line?: string) => void
  log: (msg: string) => void
}

/** Follows the choice of OpenRouter: the test first, then new work. */
export class OpenRouterChoice {
  private tests: ToolTests
  private host: OpenRouterHost
  private work: Promise<void> | null = null
  private again = false
  /** The next look tests again also what has a result, or stopped a moment ago. */
  private asked: string | null = null

  constructor(tests: ToolTests, host: OpenRouterHost) {
    this.tests = tests
    this.host = host
  }

  /** The model of new work, and of a chat that chose none. */
  model(): string {
    return this.host.chosen()?.inSettings ? this.host.wanted() : (this.tests.active ?? this.host.wanted())
  }

  /** For `GET /health`; null while OpenRouter is not chosen, or while there is nothing to tell. */
  report(): OpenRouterTestReport | null {
    if (!this.host.chosen()) return null
    const model = this.host.wanted()
    const state = this.tests.state(model)
    return state && { model, ...state, runs: this.host.isRunning() ? this.model() : null }
  }

  /** `POST /openrouter/model`: the owner tests the chosen model again, or lets it only read. False for another model. */
  ask(action: 'test' | 'read-only', model: string): boolean {
    if (!this.host.chosen() || model !== this.host.wanted()) return false
    if (action === 'read-only') {
      if (!this.tests.letRead(model)) return false
    } else this.asked = model
    void this.follow()
    return true
  }

  /**
   * At the start of the service: new work runs on OpenRouter again, on the model that it ran on, also while another one waits for its test.
   * Throws when the runtime does not start. `follow` then looks at the choice.
   */
  async atStart(): Promise<void> {
    if (this.host.chosen()?.inSettings || this.tests.active) await this.host.use()
  }

  /** Looks at the choice and the key as they are now. A look that runs looks once more when it is done. */
  follow(): Promise<void> {
    this.again = true
    this.work ??= this.run()
    return this.work
  }

  private async run(): Promise<void> {
    while (this.again) {
      this.again = false
      try {
        await this.look()
      } catch (err) {
        this.host.log(`provider: openrouter did not start: ${(err as Error).message.split('\n')[0]}`)
        if (this.host.chosen() && !this.host.isRunning()) this.host.notRunning()
      }
    }
    // In the same step as the last look at `again`: a `follow` after it starts a new run.
    this.work = null
  }

  private async look(): Promise<void> {
    const { tests, host } = this
    const chosen = host.chosen()
    if (!chosen) return
    const model = host.wanted()
    const asked = this.asked === model
    this.asked = null
    // A model from before, of a time when another provider ran: the new choice does not start on it.
    if (!chosen.inSettings && !host.isRunning() && tests.active !== model) tests.setActive(null)
    if (chosen.inSettings || tests.isReady(model)) await this.activate(model)
    else await host.start()
    // The start brought the key, and with it this look again. Another choice that came meanwhile starts a look of its own.
    this.again = this.asked !== null || !host.chosen() || host.wanted() !== model
    if (this.again) return
    // A result waits for the person, also a test that stopped: this look comes every few minutes, and each test spends their credit. Another
    // key, another model or "Test again" starts it (`keyChanged` forgets what stopped). A test that a chat started is waited for.
    const state = tests.state(model)?.state ?? null
    if (!host.hasKey() || (state !== null && state !== 'running' && !asked)) return void this.say(model)
    await tests.test(model)
    // Another choice came meanwhile, or another key while the old one stopped the test: the next look is about that one.
    if (this.again || !host.chosen() || host.wanted() !== model || tests.state(model) === null) return void (this.again = true)
    if (!chosen.inSettings && tests.isReady(model)) await this.activate(model)
    this.say(model)
  }

  private async activate(model: string): Promise<void> {
    if (!this.host.chosen()?.inSettings) this.tests.setActive(model)
    if (!this.host.isRunning()) await this.host.use()
    this.host.modelChanged()
  }

  /** The line of a choice that does not run, for a page that does not know the test. */
  private say(model: string): void {
    if (this.host.isRunning()) return
    const state = this.tests.state(model)?.state
    if (state === 'failed') this.host.notRunning(`${model} did not pass the tool test of Madison.`)
    else if (state === 'stopped') this.host.notRunning(`The tool test of ${model} did not end.`)
  }
}
