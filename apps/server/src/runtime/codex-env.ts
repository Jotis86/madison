// Which runtime the install's new chats use, from the service's env:
// - MADISON_PROVIDER: `claude` (the default) or `codex`.
// - CODEX_BIN: the codex executable (default `codex` on PATH). CODEX_MODEL: the model; empty keeps Codex's default.
// - OPENAI_API_KEY: with it, Codex uses this key (a team's choice); without it, a key typed in the web app
//   (runtime/codex-keys.ts), else the ChatGPT login of `codex login` in Madison's CODEX_HOME (one person).
//   OPENAI_BASE_URL: an OpenAI-compatible endpoint for the key.

import { join } from 'node:path'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import type { CustomMcp } from '../custom-mcp.ts'
import { OPENROUTER_HOST, openRouterHost, openRouterOn } from '../features.ts'
import { type McpProxy, proxyForRuntime } from '../mcp-proxy.ts'
import { CodexServer } from './codex.ts'
import { type CodexAccess, codexAccess, type StoredCodexKeys } from './codex-keys.ts'

type Provider = 'claude' | 'codex' | 'gemini' | 'openrouter'

const NO_KEYS: StoredCodexKeys = { openai: null, endpoint: null }

/** The codex program: CODEX_BIN, else `codex` on PATH. One reading for the runtime, the sign-in check and the log. */
export const codexBinOf = (env: NodeJS.ProcessEnv): string => env.CODEX_BIN?.trim() || 'codex'

/** MADISON_PROVIDER, checked: another value than claude, codex or gemini is an error (main.ts stops on it). */
export function providerOf(env: NodeJS.ProcessEnv): Provider {
  // Exact names, as the schema's check takes them (packages/config/.env.schema). gemini is runtime/gemini-env.ts's.
  const v = (env.MADISON_PROVIDER ?? '').trim()
  if (v === '' || v === 'claude') return 'claude'
  if (v === 'codex' || v === 'gemini') return v
  // runtime/openrouter.ts
  if (v === 'openrouter') {
    if (openRouterOn(env)) return v
    throw new Error('MADISON_PROVIDER=openrouter needs MADISON_OPENROUTER=true in a self-hosted Madison')
  }
  throw new Error(`MADISON_PROVIDER must be claude, codex or gemini, not ${v}`)
}

/**
 * The Codex runtime of the install, or null when it runs on Claude. Codex reaches tools only through the MCP proxy, which
 * is the guard of every call: without it, Codex does not start.
 */
export function codexFromEnv(
  env: NodeJS.ProcessEnv,
  cfg: {
    dataDir: string
    mcp: { servers: Record<string, McpServerConfig> }
    mcpProxy?: McpProxy | null
    customMcp?: Pick<CustomMcp, 'configs'> | null
  },
  log: (msg: string) => void,
  version: string,
  typed: { keys: () => StoredCodexKeys; endpoint: () => string | null } = { keys: () => NO_KEYS, endpoint: () => null },
): { server: CodexServer; imageDir: string; access: () => CodexAccess } | null {
  if (providerOf(env) !== 'codex') return null
  const proxy = proxyForRuntime(cfg, 'codex')
  // Read at each start: a key typed in the web app can come, change or go (runtime/codex-keys.ts).
  const access = () => codexAccess(env, typed.keys(), typed.endpoint())
  const server = new CodexServer({
    bin: codexBinOf(env),
    home: join(cfg.dataDir, 'codex'),
    model: env.CODEX_MODEL?.trim() || null,
    login: () => access().login,
    apiKey: () => access().apiKey,
    proxy,
    // Read at each start: a Zernio key typed in the web app puts a new list there (zernio-key.ts).
    // The person's own servers are for chats, but one app-server runs chats and jobs. So Madison asks Codex to start the thread of a
    // job and of a scheduled run with them off, and does not count on it: the proxy refuses each call there.
    servers: () => ({ ...cfg.mcp.servers, ...cfg.customMcp?.configs() }),
    chatOnly: () => Object.keys(cfg.customMcp?.configs() ?? {}),
    log,
    version,
    // The models of OpenRouter take the tool test first (runtime/openrouter-choice.ts), and only its own choice makes it.
    ...(openRouterOn(env) ? { gate: (_model: string | null, endpoint: string | null) => endpointGate(endpoint) } : {}),
  })
  return { server, imageDir: join(cfg.dataDir, 'codex-images'), access }
}

/** Why a thread at `endpoint` can only read, or null. Another host of OpenRouter keeps the data in another place, so the words do not send the owner to the provider OpenRouter. */
function endpointGate(endpoint: string | null): string | null {
  const host = openRouterHost(endpoint)
  if (host === null) return null
  return host === OPENROUTER_HOST
    ? 'Madison did not test the model of this custom endpoint: with OpenRouter as the provider in Settings, or MADISON_PROVIDER=openrouter in .env, it does.'
    : `Madison has no tool test for the models of the custom endpoint ${host}.`
}
