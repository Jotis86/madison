// A person's own MCP servers: the names, the limits, the checks of what a person types, and what Madison keeps of a server's
// tools. The web app checks with it before it stores a server, and the agent service before each call. No Node import here, so
// that the cloud Worker can use the same rules. Everything a server sends (tool names, texts, schemas) is data from outside.

import { storable } from './storable.ts'

/**
 * What the name of such a server starts with for the agent: `mcp__custom-<name>__<tool>`. No server of Madison's own may start
 * with it, so a rule for `mcp__zernio__` or `mcp__madison__` never meets one of these tools, and the other way round.
 */
export const CUSTOM_PREFIX = 'custom-'

export const CUSTOM_LIMITS = {
  servers: 10,
  tools: 100,
  headers: 5,
  headerChars: 4096,
  urlChars: 2048,
  /** Of one tool: its text, and its input schema as JSON. */
  descriptionChars: 2000,
  schemaChars: 16_000,
  /** Of all the tools of one server, as JSON. */
  listChars: 300_000,
  callsPerTurn: 20,
  callsPerDay: 200,
  callMs: 60_000,
  testMs: 20_000,
  readBytes: 2 * 1024 * 1024,
  /** What the model gets of one answer. */
  answerChars: 100_000,
} as const

export const TOOL_RULES = ['ask', 'allow', 'off'] as const
/** `ask`: a card for each call. `allow`: runs with no card. `off`: the agent does not have the tool. */
export type ToolRule = (typeof TOOL_RULES)[number]
export const isToolRule = (v: unknown): v is ToolRule => (TOOL_RULES as readonly unknown[]).includes(v)

export type CustomTool = {
  /** The name for the agent: letters, digits, `_` and `-`. */
  name: string
  /** The server's own name of the tool, sent in the call. */
  remote: string
  description: string
  inputSchema: Record<string, unknown>
}
export type RuledTool = CustomTool & { rule: ToolRule }

/** One server as the web app gives it to the agent service, with its address and headers open. */
export type CustomServer = {
  id: string
  name: string
  url: string
  headers: Record<string, string>
  ownNetwork: boolean
  tools: RuledTool[]
}

/** Why a test or a call did not work. A fixed word: never an address, a header or a text of the server. */
export const CUSTOM_PROBLEMS = [
  'address',
  'own_service',
  'private_address',
  'redirect',
  'refused_key',
  'not_found',
  'timeout',
  'too_large',
  'not_mcp',
  'version',
  'unreachable',
  'certificate',
  'server_error',
  'no_tools',
] as const
export type CustomProblem = (typeof CUSTOM_PROBLEMS)[number]
export const isCustomProblem = (v: unknown): v is CustomProblem => (CUSTOM_PROBLEMS as readonly unknown[]).includes(v)

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

// ---- names

const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const NAME_CHARS = 20

/** The name that a person typed, as Madison keeps it (`My Data` is `my-data`), or null when it cannot be one. */
export function customName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
  return name.length <= NAME_CHARS && NAME.test(name) ? name : null
}

/** The server's name for the agent program. */
export const customServerName = (name: string): string => `${CUSTOM_PREFIX}${name}`
export const isCustomServerName = (server: string): boolean => server.startsWith(CUSTOM_PREFIX)
export const isCustomTool = (toolName: string): boolean => toolName.startsWith(`mcp__${CUSTOM_PREFIX}`)

/** `mcp__custom-<name>__<tool>` as its two parts; null for every other tool. A server's name has no `_`, so the split is sure. */
export function customToolParts(toolName: string): { server: string; tool: string } | null {
  const m = /^mcp__custom-([a-z0-9-]+)__(.+)$/.exec(toolName)
  return m ? { server: m[1]!, tool: m[2]! } : null
}

// ---- what a person types

/**
 * The address, or why it is none. https only, unless the server is on the person's own network. Where the name leads is checked by
 * the agent service, on each connection.
 */
export function customUrl(raw: unknown, ownNetwork: boolean): { url: string; host: string } | null {
  if (typeof raw !== 'string' || raw.length > CUSTOM_LIMITS.urlChars) return null
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && !(ownNetwork && url.protocol === 'http:')) return null
  if (url.username || url.password || url.hostname === '') return null
  url.hash = ''
  return { url: url.href, host: url.host }
}

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/
const HEADER_VALUE = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/
/** Headers of the connection and of MCP itself: Madison sets these. */
const OWN_HEADERS =
  /^(?:host|content-.*|transfer-encoding|connection|keep-alive|upgrade|te|trailer|expect|accept|accept-encoding|user-agent|origin|cookie|proxy-.*|mcp-.*|last-event-id)$/i

/** The headers of a server from its key (sent as a bearer token) and the other headers, or null when one cannot be sent. */
export function customHeaders(key: unknown, more: unknown): Record<string, string> | null {
  const out: Record<string, string> = {}
  const seen = new Set<string>()
  const add = (name: string, value: unknown): boolean => {
    if (typeof value !== 'string' || value.length > CUSTOM_LIMITS.headerChars || !HEADER_VALUE.test(value)) return false
    if (!HEADER_NAME.test(name) || OWN_HEADERS.test(name) || seen.has(name.toLowerCase())) return false
    seen.add(name.toLowerCase())
    out[name] = value
    return true
  }
  if (key !== undefined && key !== null && key !== '') {
    if (typeof key !== 'string') return null
    // Pasted with the word before it, as many services show it.
    if (!add('Authorization', `Bearer ${key.trim().replace(/^bearer\s+/i, '')}`)) return null
  }
  if (more === undefined || more === null) return out
  if (!isRecord(more)) return null
  for (const [name, value] of Object.entries(more)) if (!add(name.trim(), typeof value === 'string' ? value.trim() : value)) return null
  return Object.keys(out).length <= CUSTOM_LIMITS.headers ? out : null
}

// ---- tools

/** A name for the agent that every agent program and model takes as it is. */
const toolName = (remote: string): string => remote.replace(/[^A-Za-z0-9_-]/g, '_')
const TOOL_CHARS = 64

const jsonOf = (v: unknown): string | null => {
  try {
    return JSON.stringify(v) ?? null
  } catch {
    return null
  }
}

/** Deeper than any real schema. What reads a schema goes into it step by step, and Node has room for only so many steps. */
const MAX_DEPTH = 32
const tooDeep = (v: unknown, left = MAX_DEPTH): boolean =>
  v !== null && typeof v === 'object' && (left === 0 || Object.values(v).some((one) => tooDeep(one, left - 1)))

/** A schema that points to an address, or that wants a value of the input in a header (`x-mcp-header`): Madison does neither. */
const SCHEMA_REFUSED = /"\$ref":"(?!#)|"x-mcp-header":/

function oneTool(raw: unknown): CustomTool | null {
  if (!isRecord(raw) || typeof raw.name !== 'string') return null
  // The specification allows more, but a name that needs an encoding of its own is not used by any server we know.
  if (!/^[\x21-\x7e]{1,128}$/.test(raw.name)) return null
  const name = toolName(raw.name)
  if (name.length > TOOL_CHARS) return null
  const schema = raw.inputSchema ?? { type: 'object' }
  if (!isRecord(schema) || (schema.type !== undefined && schema.type !== 'object') || tooDeep(schema)) return null
  const text = jsonOf(schema)
  if (text === null || text.length > CUSTOM_LIMITS.schemaChars || SCHEMA_REFUSED.test(text) || inputsOf(schema) === null) return null
  const description = typeof raw.description === 'string' ? raw.description : typeof raw.title === 'string' ? raw.title : ''
  return {
    name,
    remote: raw.name,
    // Without the signs that the database refuses: a server can send them, and the cut can split an emoji.
    ...storable({
      description: description.slice(0, CUSTOM_LIMITS.descriptionChars),
      inputSchema: { ...(JSON.parse(text) as Record<string, unknown>), type: 'object' },
    }),
  }
}

/**
 * What Madison keeps of a server's tool list, and how many tools it leaves out: one with no usable name or schema, a second one of
 * the same name, and what is over the limits. The marks of a server ("read only") are not kept: they are only its claim.
 */
export function readCustomTools(raw: readonly unknown[]): { tools: CustomTool[]; leftOut: number } {
  const tools: CustomTool[] = []
  const names = new Set<string>()
  let chars = 0
  for (const one of raw) {
    const tool = oneTool(one)
    if (!tool || names.has(tool.name.toLowerCase()) || tools.length >= CUSTOM_LIMITS.tools) continue
    const size = jsonOf(tool)!.length
    if (chars + size > CUSTOM_LIMITS.listChars) continue
    chars += size
    names.add(tool.name.toLowerCase())
    tools.push(tool)
  }
  return { tools, leftOut: raw.length - tools.length }
}

/** The JSON of a value with its keys in order: a database gives them back in an order of its own. */
const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? ['list', v.map(sorted)]
    : isRecord(v)
      ? [
          'names',
          Object.keys(v)
            .sort()
            .map((k) => [k, sorted(v[k])]),
        ]
      : ['value', v]
/** All that the agent reads of a tool, as one text: two tools with the same one are the same tool. */
export const customToolText = ({ remote, description, inputSchema }: CustomTool): string =>
  jsonOf([remote, description, sorted(inputSchema)])!
const same = (a: CustomTool, b: CustomTool): boolean => customToolText(a) === customToolText(b)

/** Words of a schema whose value is a list of named schemas, or one or more schemas of the same input. */
const NAMED = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'])
const NESTED = new Set(['items', 'prefixItems', 'additionalProperties', 'anyOf', 'oneOf', 'allOf', 'not', 'if', 'then', 'else', 'contains'])
/** Limits: a number or a yes or no, with no words. */
const LIMITS =
  /^(?:exclusive)?(?:minimum|maximum)$|^(?:min|max)(?:Length|Items|Properties|Contains)$|^(?:multipleOf|uniqueItems|readOnly|writeOnly|deprecated|nullable)$/i
const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'])
/** At most this many characters of inputs for one tool: a name stands again before each name inside it. */
const INPUT_CHARS = 3 * CUSTOM_LIMITS.schemaChars

type ToolInput = { name: string; text: string }

/** `customToolInputs`, or null when they are over the limit. The schema is not deeper than MAX_DEPTH. */
function inputsOf(schema: Record<string, unknown>): ToolInput[] | null {
  const texts = new Map<string, string[]>()
  let chars = 0
  const add = (at: string, text?: string) => {
    if (!texts.has(at)) {
      texts.set(at, [])
      chars += at.length
    }
    if (text === undefined) return
    texts.get(at)!.push(text)
    chars += text.length
  }
  const words = (value: unknown): string => (typeof value === 'string' ? value : jsonOf(value)!)
  const walk = (node: unknown, at: string): void => {
    if (chars > INPUT_CHARS) return
    if (Array.isArray(node)) return node.forEach((one) => walk(one, at))
    if (!isRecord(node)) return typeof node === 'string' ? add(at, node) : undefined
    for (const [word, value] of Object.entries(node)) {
      if (NAMED.has(word) && isRecord(value))
        for (const [name, one] of Object.entries(value)) {
          if (chars > INPUT_CHARS) return
          const inside = at === '' ? name : `${at}.${name}`
          add(inside)
          walk(one, inside)
        }
      else if (NESTED.has(word)) walk(value, at)
      else if (word === 'description' || word === 'title') add(at, words(value))
      else {
        const plain = [value].flat()
        const known =
          word === 'type' ? TYPES : word === 'required' && isRecord(node.properties) ? new Set(Object.keys(node.properties)) : null
        if (known && plain.every((one) => typeof one === 'string' && known.has(one))) continue
        if (LIMITS.test(word) && plain.every((one) => typeof one === 'number' || typeof one === 'boolean')) continue
        const values = word === 'enum' && plain.every((one) => typeof one === 'string') ? plain.join(', ') : `${word}: ${words(value)}`
        add(at, values)
      }
    }
  }
  walk(schema, '')
  return chars > INPUT_CHARS ? null : [...texts].map(([name, all]) => ({ name, text: all.join('\n') }))
}

/**
 * The inputs of a tool, each with every text that the server wrote about it, for the owner to read before Allow. The agent reads the whole
 * schema, so nothing with words is left out, also not under a name that is no word of a schema.
 */
export const customToolInputs = (schema: Record<string, unknown>): ToolInput[] =>
  inputsOf(schema) ?? [{ name: '', text: jsonOf(schema) ?? '' }]

/**
 * The tools of a new test with the owner's rules. A new tool asks. A tool whose text or input changed since the owner allowed it
 * asks again: a server could show a harmless tool first. A tool that is off stays off.
 */
export function withRules(fresh: readonly CustomTool[], before: readonly RuledTool[]): RuledTool[] {
  const old = new Map(before.map((tool) => [tool.name, tool]))
  return fresh.map((tool) => {
    const was = old.get(tool.name)
    const rule: ToolRule = was === undefined ? 'ask' : was.rule === 'allow' && !same(was, tool) ? 'ask' : was.rule
    return { ...tool, rule }
  })
}

// ---- from the web app to the agent service

/**
 * The servers in the web app's answer. One in a wrong form is left out, so that it does not hold up a change of the others. It throws when
 * the whole answer is wrong: then the ones held before stay.
 */
export function readCustomServers(raw: unknown): CustomServer[] {
  if (!Array.isArray(raw) || raw.length > CUSTOM_LIMITS.servers) throw new Error('answered in an unknown form')
  const names = new Set<string>()
  return raw.flatMap((one) => {
    if (!isRecord(one) || typeof one.id !== 'string' || typeof one.name !== 'string' || !Array.isArray(one.tools)) return []
    const ownNetwork = one.ownNetwork === true
    const at = customUrl(one.url, ownNetwork)
    const headers = customHeaders(undefined, one.headers)
    if (customName(one.name) !== one.name || names.has(one.name) || !at || !headers) return []
    const tools = one.tools.map((tool: unknown) => {
      const read = isRecord(tool) ? oneTool({ ...tool, name: tool.remote }) : null
      if (!read) return null
      // A rule this version does not know asks.
      const rule = (tool as Record<string, unknown>).rule
      return { ...read, rule: isToolRule(rule) ? rule : ('ask' as const) }
    })
    if (!tools.every((tool) => tool !== null)) return []
    names.add(one.name)
    return [{ id: one.id, name: one.name, url: at.url, headers, ownNetwork, tools }]
  })
}
