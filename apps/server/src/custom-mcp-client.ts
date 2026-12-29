// Madison's own MCP client for a person's own servers (custom-mcp.ts). The agent programs never talk to such a server: this
// service makes each request, so the key stays here, and the size, the time and the address are checked in one place.
//
// It speaks the version 2026-07-28 (no sessions: each request says its version) and the ones before it (`initialize`, a session
// id). `server/discover` says which one a server speaks. Streamable HTTP only: one POST for each message, answered as JSON or as
// an event stream. What a server asks of a client (questions, sampling, roots) gets no answer.

import { type IncomingMessage, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { CUSTOM_LIMITS, type CustomProblem } from '@madison/chat-tools'
import { AddressError, type AddressRules, lookupFor } from './custom-mcp-address.ts'
import { isMessage } from './mcp-message.ts'

const MODERN = '2026-07-28'
/** The older versions, the newest first. */
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
/** From this one on, a request names the version in a header. */
const HEADER_SINCE = '2025-06-18'
const UNSUPPORTED_VERSION = -32022
const CLIENT = { name: 'madison', version: '1' }
const SESSION_ID = /^[\x21-\x7e]{1,512}$/
/** The pages of a tool list that are read. */
const MAX_PAGES = 20

/** Why a request did not work: a fixed word. Its text holds nothing of the server, so it may be logged and shown. */
export class McpProblem extends Error {
  override name = 'McpProblem'
  readonly problem: CustomProblem
  constructor(problem: CustomProblem) {
    super(problem)
    this.problem = problem
  }
}

export type Target = { url: string; headers: Record<string, string>; ownNetwork: boolean }
type Json = Record<string, unknown>
type Reply = { status: number; sessionId: string | null; message: Json | null }
export type ClientOptions = AddressRules & { readBytes?: number }

/** A failed connection as a fixed word. An error of Node can carry a text that a server chose. */
function problemOf(err: unknown, signal: AbortSignal): McpProblem {
  if (err instanceof McpProblem) return err
  if (err instanceof AddressError) return new McpProblem(err.problem)
  if (signal.aborted) return new McpProblem('timeout')
  const code = String((err as NodeJS.ErrnoException | null)?.code ?? '')
  if (/CERT|TLS|SSL|^UNABLE_TO_|^EPROTO$|SELF_SIGNED|PATH_LENGTH/.test(code)) return new McpProblem('certificate')
  return new McpProblem('unreachable')
}

/** The message of an event stream that answers `id`, as the bytes come in. Each byte is looked at once, also in very small pieces. */
class EventReader {
  private readonly decoder = new TextDecoder()
  private readonly id: number
  /** The line that is not whole yet, in pieces, and the data lines of the event so far. */
  private line: string[] = []
  private data: string[] = []
  /** The last piece ended in `\r`: a `\n` at the start of the next one is the same line end. */
  private cr = false
  constructor(id: number) {
    this.id = id
  }
  push(chunk: Uint8Array | null): Json | null {
    let text = chunk ? this.decoder.decode(chunk, { stream: true }) : `${this.decoder.decode()}\n\n`
    if (text === '') return null
    if (this.cr && text.startsWith('\n')) text = text.slice(1)
    this.cr = text.endsWith('\r')
    const [first, ...others] = text.split(/\r\n|\r|\n/)
    this.line.push(first!)
    for (const next of others) {
      const answer = this.endOfLine(this.line.join(''))
      this.line = [next]
      if (answer) return answer
    }
    return null
  }
  private endOfLine(line: string): Json | null {
    if (line.startsWith('data:')) this.data.push(line.slice(5).replace(/^ /, ''))
    if (line !== '') return null
    const event = this.data.join('\n')
    this.data = []
    return answerIn(event, this.id)
  }
}

/** The answer to `id` in a JSON text: one message, or one of an old batch. Null when it is not there. */
function answerIn(text: string, id: number | null): Json | null {
  if (text === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  const answers = (Array.isArray(parsed) ? parsed : [parsed]).filter(isMessage).filter((m) => 'result' in m || 'error' in m)
  // An error can come with no id when the server did not read the message.
  return answers.find((m) => m.id === id) ?? answers.find((m) => 'error' in m && (m.id === null || m.id === undefined)) ?? null
}

/** `work`, or the end of its time: also for work that does not hear the signal, as a name lookup, or a request that Node let go. */
function within<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new McpProblem('timeout'))
    signal.addEventListener('abort', stop, { once: true })
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
    if (signal.aborted) stop()
  })
}

/** One POST. No redirect is followed: its status is a problem. `message` null: a body that is no answer. */
async function post(target: Target, headers: Record<string, string>, body: Json, signal: AbortSignal, opts: ClientOptions): Promise<Reply> {
  const id = typeof body.id === 'number' ? body.id : null
  const max = opts.readBytes ?? CUSTOM_LIMITS.readBytes
  const url = new URL(target.url)
  if (url.protocol !== 'https:' && !(target.ownNetwork && url.protocol === 'http:')) throw new McpProblem('address')
  try {
    const lookup = await within(lookupFor(url, target.ownNetwork, opts), signal)
    const sent = new Promise<Reply>((resolve, reject) => {
      let answered = false
      const send = url.protocol === 'https:' ? httpsRequest : httpRequest
      const text = JSON.stringify(body)
      const req = send(
        url,
        {
          method: 'POST',
          // A connection of its own, so that its lookup is the checked one and no other server's request is on it.
          agent: false,
          lookup,
          signal,
          headers: {
            ...target.headers,
            ...headers,
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(text)),
            accept: 'application/json, text/event-stream',
            'accept-encoding': 'identity',
            'user-agent': 'Madison-mcp/1 (+https://github.com/zernio-dev/madison)',
          },
        },
        (res: IncomingMessage) => {
          answered = true
          const status = res.statusCode ?? 0
          const session = res.headers['mcp-session-id']
          const sessionId = typeof session === 'string' && SESSION_ID.test(session) ? session : null
          const end = (message: Json | null) => {
            resolve({ status, sessionId, message })
            res.destroy()
          }
          if (status >= 300 && status < 400) {
            reject(new McpProblem('redirect'))
            return void res.destroy()
          }
          if (id === null) return end(null)
          const events = /^text\/event-stream\b/i.test(res.headers['content-type'] ?? '') ? new EventReader(id) : null
          const chunks: Buffer[] = []
          let size = 0
          res.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > max) {
              reject(new McpProblem('too_large'))
              return void res.destroy()
            }
            if (!events) return void chunks.push(chunk)
            const answer = events.push(chunk)
            if (answer) end(answer)
          })
          res.on('end', () => end(events ? events.push(null) : answerIn(Buffer.concat(chunks).toString('utf8'), id)))
          res.on('error', reject)
          // Cut off in the middle. After an answer or an error above, this changes nothing.
          res.on('close', () => reject(new McpProblem('unreachable')))
        },
      )
      req.on('error', reject)
      // A server that wants another protocol (101) gives no response and no error.
      req.on('upgrade', (_res, socket) => {
        socket.destroy()
        reject(new McpProblem('not_mcp'))
      })
      // After a response, its own `close` says it.
      req.on('close', () => {
        if (!answered) reject(new McpProblem('unreachable'))
      })
      req.end(text)
    })
    return await within(sent, signal)
  } catch (err) {
    throw problemOf(err, signal)
  }
}

/** The result of an answer, or the problem that its status or its error stands for. */
function resultOf({ status, message }: Reply): Json {
  if (status === 401 || status === 403) throw new McpProblem('refused_key')
  if (message && isMessage(message.result)) return message.result
  if (status === 404 || status === 405) throw new McpProblem('not_found')
  if (status >= 500 || (message && 'error' in message)) throw new McpProblem('server_error')
  throw new McpProblem('not_mcp')
}

/** As `resultOf`, but the server's own error of a call is a failed answer: its text can say what to change in the input. */
function callResult(reply: Reply): Json {
  const error = reply.message?.error
  if (reply.status < 401 && isMessage(error) && typeof error.message === 'string')
    return { isError: true, content: [{ type: 'text', text: error.message }] }
  return resultOf(reply)
}

type Era = 'modern' | 'legacy'
type Session = { id: string | null; version: string }

/**
 * One server. A session of the older versions belongs to one chat (`who`): what a server keeps in it does not reach another chat.
 */
export class CustomMcpClient {
  private era: Era | null = null
  private readonly sessions = new Map<string, Session>()
  private nextId = 1
  private readonly target: Target
  private readonly opts: ClientOptions

  constructor(target: Target, opts: ClientOptions = {}) {
    this.target = target
    this.opts = opts
  }

  /** Every tool that the server lists, as it sends them. */
  async listTools(signal: AbortSignal): Promise<unknown[]> {
    const tools: unknown[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.request('list', 'tools/list', cursor === undefined ? {} : { cursor }, signal)
      if (!Array.isArray(result.tools)) throw new McpProblem('not_mcp')
      tools.push(...result.tools)
      // An empty text is a cursor too.
      if (typeof result.nextCursor !== 'string' || tools.length >= CUSTOM_LIMITS.tools) break
      cursor = result.nextCursor
    }
    return tools
  }

  /** One call, sent one time: a call that may have run is never sent again. */
  callTool(who: string, tool: string, args: Json, signal: AbortSignal): Promise<Json> {
    return this.request(who, 'tools/call', { name: tool, arguments: args }, signal, callResult)
  }

  /** The chat ended, so its session is not used again. */
  forget(who: string): void {
    this.sessions.delete(who)
  }

  private async request(who: string, method: string, params: Json, signal: AbortSignal, read = resultOf): Promise<Json> {
    try {
      const reply = await this.send(who, method, params, signal)
      // The server may speak another version now: the next message asks for it again. This one is not sent again.
      const error = reply.message?.error
      if (reply.status >= 400 || (isMessage(error) && error.code === UNSUPPORTED_VERSION)) this.era = null
      return read(reply)
    } catch (err) {
      if (err instanceof McpProblem && (err.problem === 'version' || err.problem === 'not_mcp')) this.era = null
      throw err
    }
  }

  private async send(who: string, method: string, params: Json, signal: AbortSignal): Promise<Reply> {
    // An older version is sure only when a session opened (openSession): a server that is down for a moment answers in any way.
    const era = this.era ?? (await this.findEra(signal))
    if (era === 'modern') {
      this.era = era
      return this.modern(method, params, signal)
    }
    const known = this.sessions.get(who)
    const session = known ?? (await this.openSession(who, signal))
    const reply = await this.legacy(session, method, params, signal)
    if (reply.status < 400) this.era = 'legacy'
    // The server ended the session, so it did not run the message: once more in a new one.
    if (known?.id && reply.status === 404) {
      this.sessions.delete(who)
      return this.legacy(await this.openSession(who, signal), method, params, signal)
    }
    return reply
  }

  private async findEra(signal: AbortSignal): Promise<Era> {
    const reply = await this.modern('server/discover', {}, signal)
    if (reply.status === 401 || reply.status === 403) throw new McpProblem('refused_key')
    const { message } = reply
    if (message && isMessage(message.result)) return 'modern'
    if (isMessage(message?.error) && message.error.code === UNSUPPORTED_VERSION) {
      const supported = isMessage(message.error.data) ? message.error.data.supported : undefined
      if (!Array.isArray(supported) || !supported.some((v) => LEGACY.includes(v as string))) throw new McpProblem('version')
    }
    return 'legacy'
  }

  private modern(method: string, params: Json, signal: AbortSignal): Promise<Reply> {
    const headers: Record<string, string> = { 'mcp-protocol-version': MODERN, 'mcp-method': method }
    if (method === 'tools/call') headers['mcp-name'] = String(params.name)
    const _meta = {
      'io.modelcontextprotocol/protocolVersion': MODERN,
      'io.modelcontextprotocol/clientInfo': CLIENT,
      'io.modelcontextprotocol/clientCapabilities': {},
    }
    return this.post(headers, { jsonrpc: '2.0', id: this.nextId++, method, params: { ...params, _meta } }, signal)
  }

  private legacy(session: Session, method: string, params: Json, signal: AbortSignal): Promise<Reply> {
    return this.post(sessionHeaders(session), { jsonrpc: '2.0', id: this.nextId++, method, params }, signal)
  }

  private async openSession(who: string, signal: AbortSignal): Promise<Session> {
    const params = { protocolVersion: LEGACY[0]!, capabilities: {}, clientInfo: CLIENT }
    const reply = await this.post({}, { jsonrpc: '2.0', id: this.nextId++, method: 'initialize', params }, signal)
    const version = this.versionIn(reply)
    const session = { id: reply.sessionId, version }
    await this.post(sessionHeaders(session), { jsonrpc: '2.0', method: 'notifications/initialized' }, signal)
    this.sessions.set(who, session)
    this.era = 'legacy'
    return session
  }

  /** The version of a new session. Any other answer: the server may speak a newer one now, so the next message asks for it again. */
  private versionIn(reply: Reply): string {
    try {
      const version = resultOf(reply).protocolVersion
      if (typeof version !== 'string') throw new McpProblem('not_mcp')
      if (!LEGACY.includes(version)) throw new McpProblem('version')
      return version
    } catch (err) {
      this.era = null
      throw err
    }
  }

  private post(headers: Record<string, string>, body: Json, signal: AbortSignal): Promise<Reply> {
    return post(this.target, headers, body, signal, this.opts)
  }
}

const sessionHeaders = ({ id, version }: Session): Record<string, string> => ({
  ...(id ? { 'mcp-session-id': id } : {}),
  ...(version >= HEADER_SINCE ? { 'mcp-protocol-version': version } : {}),
})
