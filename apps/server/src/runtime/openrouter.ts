// OpenRouter as a model provider: Codex on OpenRouter's Responses API, in an app-server and a CODEX_HOME of its own beside the one of
// OpenAI, so that no key and no chat of one company reaches the other. Only a self-hosted Madison has it, and only with its switch on
// (MADISON_OPENROUTER=true).
// - OPENROUTER_API_KEY: the key. Without it, the one of the web app: a sign-in with OpenRouter, or a key typed in the page
//   (`api/internal/madison/provider-key/openrouter`), in this process's memory only. It goes to the environment of the Codex app-server,
//   and to OpenRouter itself for the state of the key.
// - OPENROUTER_MODEL: the model; else the one of the page that passed the tool test (runtime/openrouter-choice.ts).
// Each thread has the memory size of its model, and the gate of a model that did not pass the test (read-only-gate.ts).

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import { OPENROUTER_KEY_LIMIT } from '@madison/errors'
import type { CallbackTarget } from '../config.ts'
import type { CustomMcp } from '../custom-mcp.ts'
import { openRouterOn } from '../features.ts'
import { type McpProxy, proxyForRuntime } from '../mcp-proxy.ts'
import { StoredSecret } from '../zernio-key.ts'
import { codexBinOf } from './codex-env.ts'
import { type CodexProxy, CodexServer, type CodexServerOptions } from './codex.ts'

/** The model of a choice that names none (OPENROUTER_DEFAULT_MODEL of the web app): Codex's own default is a model of OpenAI. */
export const OPENROUTER_DEFAULT_MODEL = 'z-ai/glm-5.4'

/**
 * Whether the id is one fixed model, the rule of the web app (`openRouterModelProblem` in packages/core/madison/providers/openrouter.ts). The
 * model behind a router or a preset can change after the test, and `:free`, `:online` and `:batch` do not work for Madison.
 */
export const isFixedModel = (id: string): boolean =>
  !/^openrouter\//.test(id) &&
  /^[a-z0-9][a-z0-9._-]{0,40}\/[A-Za-z0-9][A-Za-z0-9._-]{0,80}(?::(?!(?:free|online|batch)$)[a-z0-9-]{1,20})?$/.test(id)

/** What a turn says when there is no key. "no API key for" also tells the web app's words which kind of error it is. */
const NO_OPENROUTER_KEY = 'Madison has no API key for OpenRouter. The owner signs in to OpenRouter in Settings, under Model provider.'

/** What the chat says when OpenRouter refuses the key. */
export const OPENROUTER_LOGIN_MESSAGE =
  'OpenRouter did not accept the key of Madison. The person who runs Madison signs in to OpenRouter again in Settings, or checks OPENROUTER_API_KEY in its .env when the key is there.'

/** The form that the web app takes (`KEY_PATTERNS.openrouter`). */
const OPENROUTER_KEY = /^sk-or-[A-Za-z0-9_-]{20,400}$/
/** The address of OpenRouter; MADISON_OPENROUTER_URL is for the tests. */
const baseOf = (env: NodeJS.ProcessEnv): string => (env.MADISON_OPENROUTER_URL?.trim() || 'https://openrouter.ai').replace(/\/+$/, '')

/** Codex counts on this much for a model that it does not know (`model_info.rs`, 0.179.0). A larger model is used up to it: long requests cost. */
const CODEX_CONTEXT = 272_000
/** For a model whose size Madison does not know: most have more. */
const SAFE_CONTEXT = 128_000
const ASK_MS = 10_000
const MODELS_FOR_MS = 60 * 60_000

/** What Madison asks OpenRouter itself, beside the calls of Codex. */
export class OpenRouterApi {
  private base: string
  private fetchImpl: typeof fetch
  private sizes: { at: number; byModel: Map<string, number> } | null = null

  constructor(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch) {
    this.base = baseOf(env)
    this.fetchImpl = fetchImpl
  }

  get responsesUrl(): string {
    return `${this.base}/api/v1`
  }

  private async get(path: string, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
    const res = await this.fetchImpl(`${this.base}/api/v1${path}`, {
      headers,
      signal: AbortSignal.timeout(ASK_MS),
      redirect: 'error',
    })
    if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`)
    return (await res.json()) as Record<string, unknown>
  }

  /** Whether the key used up its own limit: it is then behind a 402 and a 403, whose texts do not always say so. */
  async keyIsUsedUp(key: string): Promise<boolean> {
    const { data } = await this.get('/key', { authorization: `Bearer ${key}` })
    const left = (data as { limit_remaining?: unknown } | undefined)?.limit_remaining
    return typeof left === 'number' && left <= 0
  }

  /**
   * The memory of `model` in tokens, from OpenRouter's public list. Null: the list does not have the model, so no host offers it. Throws when
   * the list does not come.
   */
  async contextOf(model: string): Promise<number | null> {
    if (!this.sizes || Date.now() - this.sizes.at > MODELS_FOR_MS) {
      const { data } = await this.get('/models')
      if (!Array.isArray(data)) throw new Error('OpenRouter gave no list of models')
      const byModel = new Map<string, number>()
      for (const m of data as { id?: unknown; context_length?: unknown }[])
        if (typeof m?.id === 'string') byModel.set(m.id, typeof m.context_length === 'number' ? m.context_length : SAFE_CONTEXT)
      this.sizes = { at: Date.now(), byModel }
    }
    // An ending such as `:nitro` chooses the hosts, and the list has the model itself.
    return this.sizes.byModel.get(model) ?? this.sizes.byModel.get(model.replace(/:[a-z0-9-]+$/, '')) ?? null
  }
}

/** `model_context_window` of a thread: only ever lower than what Codex assumes. Codex makes a chat shorter before it is full. */
export const threadConfigFor = (context: number | null): Record<string, unknown> => ({
  model_context_window: Math.min(context && context > 0 ? context : SAFE_CONTEXT, CODEX_CONTEXT),
})

/** Adds OpenRouter's word for a used-up key to the error of a refused call, when the state of the key says so. */
const explainWith =
  (api: OpenRouterApi, apiKey: () => string | null) =>
  async (message: string): Promise<string> => {
    const key = apiKey()
    if (!key || !/\b40[23]\b/.test(message) || message.includes(OPENROUTER_KEY_LIMIT)) return message
    return (await api.keyIsUsedUp(key).catch(() => false)) ? `${message} (${OPENROUTER_KEY_LIMIT})` : message
  }

export type OpenRouterRuntime = {
  server: CodexServer
  imageDir: string
  /** Asks the web app for the key; null when the settings have one, or when there is no web app to ask. */
  key: StoredSecret | null
  apiKey: () => string | null
  source: () => 'settings' | 'app' | null
}

/** What both Codex processes on OpenRouter have in common: the one of the chats, and the one of the tool test. */
export const openRouterServer = (
  env: NodeJS.ProcessEnv,
  api: OpenRouterApi,
  opts: Pick<CodexServerOptions, 'home' | 'model' | 'log' | 'version' | 'servers' | 'chatOnly' | 'start' | 'gate' | 'threadConfig'> & {
    apiKey: () => string | null
    proxy: CodexProxy
  },
): CodexServer =>
  new CodexServer({
    bin: codexBinOf(env),
    company: 'openrouter',
    noKey: NO_OPENROUTER_KEY,
    login: { kind: 'apiKey', baseUrl: api.responsesUrl },
    explain: explainWith(api, opts.apiKey),
    ...opts,
  })

/** The OpenRouter runtime of the chats. It reaches tools only through the MCP proxy, as Codex: without it, it does not start. */
export function openRouterFromEnv(
  env: NodeJS.ProcessEnv,
  cfg: {
    dataDir: string
    mcp: { servers: Record<string, McpServerConfig> }
    mcpProxy?: McpProxy | null
    customMcp?: Pick<CustomMcp, 'configs'> | null
  },
  log: (msg: string) => void,
  version: string,
  opts: {
    api: OpenRouterApi
    target: CallbackTarget | null
    model: () => string
    /** The memory of a model that Madison knows by its test. */
    contextOf: (model: string) => number | null
    /** Why a model can only read, or null when it passed the tool test. */
    gate: (model: string) => string | null
    /** After the key came, changed or went. A new runtime also says the key that the one before it had. */
    onKey: (key: string | null) => void
    fetchImpl?: typeof fetch
  },
): OpenRouterRuntime {
  const proxy = proxyForRuntime(cfg, 'openrouter')
  const fromSettings = env.OPENROUTER_API_KEY?.trim() || null
  let typed: string | null = null
  const apiKey = () => fromSettings ?? typed
  const key =
    fromSettings || !opts.target
      ? null
      : new StoredSecret({
          target: opts.target,
          use: (k) => {
            typed = k
            opts.onKey(k)
          },
          log,
          fetchImpl: opts.fetchImpl,
          route: 'provider-key/openrouter',
          field: 'key',
          label: 'openrouter key',
          notFoundIsNone: true,
          accept: OPENROUTER_KEY,
        })
  const modelOf = (model: string | null) => model ?? opts.model()
  const server = openRouterServer(env, opts.api, {
    home: openRouterHome(cfg.dataDir),
    model: opts.model(),
    apiKey,
    proxy,
    // The person's own servers too, as in codexFromEnv: for chats only.
    servers: () => ({ ...cfg.mcp.servers, ...cfg.customMcp?.configs() }),
    chatOnly: () => Object.keys(cfg.customMcp?.configs() ?? {}),
    log,
    version,
    gate: (model) => opts.gate(modelOf(model)),
    threadConfig: (model) => threadConfigFor(opts.contextOf(modelOf(model))),
  })
  return {
    server,
    imageDir: join(cfg.dataDir, 'openrouter-images'),
    key,
    apiKey,
    source: () => (fromSettings ? 'settings' : typed ? 'app' : null),
  }
}

/** Its CODEX_HOME: the threads of the chats on OpenRouter. */
export const openRouterHome = (dataDir: string): string => join(dataDir, 'codex-openrouter')

/** The CODEX_HOME of the tool test. The service makes it at each start with the switch on, and it stays. */
export const openRouterTestHome = (dataDir: string): string => join(dataDir, 'codex-openrouter-test')

/** Whether the switch is on, or was on at an earlier start: an older endpoint at OpenRouter can be gone since then. */
export const openRouterWasOn = (env: Record<string, string | undefined>, dataDir: string): boolean =>
  openRouterOn(env) || existsSync(openRouterTestHome(dataDir))
