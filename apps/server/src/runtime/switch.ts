// The runtime of new chats, jobs, titles and rule drafts follows the wanted provider (model-choice.ts `wanted()`), once its check
// passes; /health's `running` is this switch's provider:
// MADISON_PROVIDER of the settings, else the provider chosen in the web app's page. Codex and Gemini are started
// the first time they are chosen, with no service restart, and stay started for the chats that run on them: a chat keeps the
// runtime its conversation started on (agent.ts). Their keys and sign-ins are their own (runtime/codex-keys.ts, codex-login.ts,
// runtime/gemini-env.ts); with none, their turns fail with a plain line, and the web app's login gate holds work and says so.

import type { CallbackTarget, Config } from '../config.ts'
import type { Provider } from '../model-choice.ts'
import type { StoredSecret } from '../zernio-key.ts'
import { codexFromEnv } from './codex-env.ts'
import { type CodexKeys, storedCodexKeys } from './codex-keys.ts'
import { geminiFromEnv } from './gemini-env.ts'
import type { OpenRouterRuntime } from './openrouter.ts'

type CodexRuntime = NonNullable<ReturnType<typeof codexFromEnv>>
type GeminiRuntime = NonNullable<ReturnType<typeof geminiFromEnv>>

/** What the switch needs from the chats (agent.ts SessionManager). */
export type RuntimeHost = {
  useCodex(codex: CodexRuntime | null): void
  useGemini(gemini: GeminiRuntime['host'] | null): void
  useOpenRouter(openrouter: OpenRouterRuntime | null): void
  setNewRuntime(runtime: Provider): void
  renewProcesses(runtime?: Provider): void
}

export type RuntimeSwitchOptions = {
  env: NodeJS.ProcessEnv
  cfg: Config
  log: (msg: string) => void
  version: string
  /** The web app that gives the keys typed in its page; null where there is none. */
  target: CallbackTarget | null
  /** The model of Codex (CODEX_MODEL, else the page's model of Codex), and the Codex endpoint of the page. */
  codexModel: () => string | null
  endpoint: () => string | null
  /** The page's model of Gemini (GEMINI_MODEL wins in runtime/gemini-env.ts), read at each start of the CLI. */
  geminiModel?: () => string | null
  /** Makes the runtime of OpenRouter (runtime/openrouter.ts); left out while its switch is off. */
  openRouter?: () => OpenRouterRuntime
  /** The model of OpenRouter for new work (runtime/openrouter-choice.ts). */
  openRouterModel?: () => string
  /**
   * The check of Codex or Gemini before it first takes new work (main.ts: the MCP servers through its app-server or CLI). A
   * failure leaves new work where it was; the next choice of it checks again.
   */
  check?: (provider: Exclude<Provider, 'claude'>) => Promise<void>
  /** After new work went to another runtime (jobs.ts: the jobs that wait for a Claude login can run on it). */
  onRuntime?: (provider: Provider) => void
  /** After a typed Codex key came, changed or went (codex-login.ts: look at the sign-in again). */
  onCodexKey?: () => void
  /** Tests: a waiting time for the first answer of a typed key. */
  waitMs?: number
  /** Tests: the time limit of a check. */
  checkMs?: number
  /** Tests: a start that failed after this time is a slow one. */
  slowMs?: number
}

/** A start that took longer before it failed: whoever waited for it may have left without an answer (app.ts waits a little longer). */
const SLOW_START_MS = 30_000
/** How long a slow start that failed is told, and not tried again. Longer than a routine takes to come back. */
const FAILED_MS = 10 * 60_000

/**
 * A check that takes longer fails: a CLI that never answers must not hold every later choice. Above Codex's own limit of one
 * request (codex-rpc.ts), as its check makes several, and a stdio MCP server can install itself on its first start.
 */
const CHECK_MS = 300_000

export class RuntimeSwitch {
  private opts: RuntimeSwitchOptions
  private host: RuntimeHost | null = null
  /** Started runtimes: they stay while chats run on them, and stop with the service. */
  codex: CodexRuntime | null = null
  codexKeys: CodexKeys | null = null
  gemini: GeminiRuntime | null = null
  openrouter: OpenRouterRuntime | null = null
  private current: Provider = 'claude'
  /** The runtimes that passed their check: only these take new work. */
  private checked = new Set<Provider>(['claude'])
  private last: Promise<Provider> = Promise.resolve('claude')
  private queued = 0
  /** The starts that ensure() waits for. */
  private starting = new Map<Provider, Promise<void>>()
  /** The slow starts of ensure() that failed, until `until`. A choice of the page and a changed key try again at once. */
  private failed = new Map<Provider, { error: Error; until: number }>()

  constructor(opts: RuntimeSwitchOptions) {
    this.opts = opts
  }

  /** The chats, once they exist: the switch before it only starts runtimes (the startup check needs one before the chats). */
  attach(host: RuntimeHost): void {
    this.host = host
    if (this.codex) host.useCodex(this.codex)
    if (this.gemini) host.useGemini(this.gemini.host)
    if (this.openrouter) host.useOpenRouter(this.openrouter)
    host.setNewRuntime(this.current)
  }

  /** Whether `provider` was started and passed its check (/health reports its key source then). */
  isUp(provider: Provider): boolean {
    return this.checked.has(provider)
  }

  /** The provider of new work now. */
  get running(): Provider {
    return this.current
  }

  /**
   * New work goes to `provider` from now on, after the calls before this one. Starts its runtime the first time. A runtime that
   * cannot start (no MCP proxy) leaves new work where it was, and the error goes to the caller (the startup stops on it for a
   * provider of the settings) and to the log.
   */
  use(provider: Provider): Promise<Provider> {
    this.failed.delete(provider)
    this.queued++
    const next = this.last
      .then(
        () => this.useNow(provider),
        () => this.useNow(provider),
      )
      .finally(() => this.queued--)
    this.last = next.catch(() => this.current)
    return next
  }

  /** Whether calls of use() wait behind the one that ends now: a later choice then decides what runs. */
  get busy(): boolean {
    return this.queued > 0
  }

  /**
   * Starts and checks `provider` for a chat that runs on it, after the calls before this one. New work stays where it is. At once when it is
   * up: a message then never waits for the check of another provider. Calls while it starts share that one start, so a program that hangs
   * holds back a choice of the page for one check, not for one of each message. Not in `busy`: it is no choice of the page.
   * A slow start that failed fails again at once for some minutes: the next message then hears it, and no check starts for each message.
   */
  ensure(provider: Provider): Promise<void> {
    if (this.isUp(provider)) return Promise.resolve()
    const going = this.starting.get(provider)
    if (going) return going
    const before = this.failed.get(provider)
    if (before && Date.now() < before.until) return Promise.reject(before.error)
    this.failed.delete(provider)
    const asked = Date.now()
    const next = this.last
      .then(() => this.start(provider))
      .catch((error: Error) => {
        if (Date.now() - asked >= (this.opts.slowMs ?? SLOW_START_MS)) this.failed.set(provider, { error, until: Date.now() + FAILED_MS })
        throw error
      })
      .finally(() => this.starting.delete(provider))
    this.starting.set(provider, next)
    this.last = next.then(
      () => this.current,
      () => this.current,
    )
    return next
  }

  /** Starts the runtime of `provider` the first time, and checks it. */
  private async start(provider: Provider): Promise<void> {
    if (provider === 'codex') await this.startCodex()
    if (provider === 'gemini') await this.startGemini()
    if (provider === 'openrouter') await this.startOpenRouter()
    if (provider !== 'claude' && !this.checked.has(provider)) {
      try {
        if (this.opts.check) await withinTime(this.opts.check(provider), this.opts.checkMs ?? CHECK_MS, `the check of ${provider}`)
      } catch (err) {
        // A runtime that fails its check (no answer in time, a program that does not start, a server it must not have) is
        // closed: the next choice of it starts a new one and checks it again, and no later choice waits on it.
        this.drop(provider)
        throw err
      }
      this.checked.add(provider)
    }
    if (provider === 'codex' && this.codex) this.codex.server.opts.model = this.opts.codexModel()
    if (provider === 'openrouter') this.openRouterModelChanged()
  }

  private async useNow(provider: Provider): Promise<Provider> {
    await this.start(provider)
    const changed = this.current !== provider
    if (changed) this.opts.log(`provider: ${provider} runs new chats, jobs, titles and rule drafts; running chats keep theirs`)
    this.current = provider
    this.host?.setNewRuntime(provider)
    if (changed) this.opts.onRuntime?.(provider)
    return provider
  }

  /** New work on OpenRouter takes the model that passed its test. Its chats go on with it in a new process, from their next message. */
  openRouterModelChanged(): void {
    const model = this.opts.openRouterModel?.()
    if (!this.openrouter || !model || this.openrouter.server.opts.model === model) return
    this.openrouter.server.opts.model = model
    this.host?.renewProcesses('openrouter')
  }

  /** Another key of OpenRouter, or none: its chats go on with it in a new process, from their next message. */
  openRouterKeyChanged(): void {
    this.host?.renewProcesses('openrouter')
  }

  /** A model choice changed: while Codex runs new work, its new threads take the model of Codex. Else nothing changes. */
  modelChanged(): void {
    if (this.current === 'codex' && this.codex) this.codex.server.opts.model = this.opts.codexModel()
  }

  private async startCodex(): Promise<void> {
    if (this.codex) return
    const { env, cfg, log, version, target } = this.opts
    const keys = storedCodexKeys(env, target, log, () => {
      this.host?.renewProcesses()
      this.opts.onCodexKey?.()
    })
    const codex = codexFromEnv({ ...env, MADISON_PROVIDER: 'codex' }, cfg, log, version, {
      keys: () => keys?.stored() ?? { openai: null, endpoint: null },
      endpoint: this.opts.endpoint,
    })
    if (!codex) throw new Error('Codex did not start')
    await keys?.start(this.opts.waitMs ?? 3_000)
    this.codexKeys = keys
    this.codex = codex
    this.host?.useCodex(codex)
  }

  private async startGemini(): Promise<void> {
    if (this.gemini) return
    const { env, cfg, log } = this.opts
    const gemini = geminiFromEnv({ ...env, MADISON_PROVIDER: 'gemini' }, cfg, log, undefined, this.opts.geminiModel)
    if (!gemini) throw new Error('Gemini did not start')
    await (gemini.key as StoredSecret | null)?.start(this.opts.waitMs ?? 3_000)
    this.gemini = gemini
    this.host?.useGemini(gemini.host)
  }

  private async startOpenRouter(): Promise<void> {
    if (this.openrouter) return
    const openrouter = this.opts.openRouter?.()
    if (!openrouter) throw new Error('OpenRouter is not switched on (MADISON_OPENROUTER)')
    // Before the first answer of its key: what the key changes can look at the runtime.
    this.openrouter = openrouter
    await openrouter.key?.start(this.opts.waitMs ?? 3_000)
    this.host?.useOpenRouter(openrouter)
  }

  /** Closes a started runtime that did not pass its check; its chats, if any, get the line that it does not run. */
  private drop(provider: Exclude<Provider, 'claude'>): void {
    if (provider === 'openrouter' && this.openrouter) {
      this.openrouter.key?.stop()
      void this.openrouter.server.stop()
      this.openrouter = null
      this.host?.useOpenRouter(null)
    }
    if (provider === 'codex' && this.codex) {
      this.codexKeys?.stop()
      void this.codex.server.stop()
      this.codex = null
      this.codexKeys = null
      this.host?.useCodex(null)
    }
    if (provider === 'gemini' && this.gemini) {
      this.gemini.key?.stop()
      this.gemini.host.close('Gemini failed its check')
      this.gemini = null
      this.host?.useGemini(null)
    }
    this.opts.log(`provider: ${provider} failed its check and is closed`)
  }

  /** Asks the web app for the typed Codex keys again now (POST /model-choice/changed). */
  askKeys(): Promise<boolean> {
    this.failed.delete('codex')
    return this.codexKeys ? this.codexKeys.ask() : Promise.resolve(true)
  }

  /** Asks the web app for the typed Gemini key again now (POST /model-choice/changed). */
  askGeminiKey(): Promise<boolean> {
    this.failed.delete('gemini')
    return this.gemini?.key ? this.gemini.key.ask() : Promise.resolve(true)
  }

  /** Asks the web app for the key of OpenRouter again now (POST /model-choice/changed). */
  askOpenRouterKey(): Promise<boolean> {
    this.failed.delete('openrouter')
    return this.openrouter?.key ? this.openrouter.key.ask() : Promise.resolve(true)
  }

  stop(): void {
    this.openrouter?.key?.stop()
    void this.openrouter?.server.stop()
    this.codexKeys?.stop()
    this.gemini?.key?.stop()
    void this.codex?.server.stop()
    this.gemini?.host.close()
  }
}

function withinTime<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s`)), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}
