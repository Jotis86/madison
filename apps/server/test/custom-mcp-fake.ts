// A stand-in for a person's own MCP server, on this computer: it speaks the version 2026-07-28 or an older one, and it can be slow,
// dead, too large, hostile, or send the client away. It keeps what it got.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export const KEY = 'sk-fake-CUSTOM-0123456789'

export type FakeTool = { name: string; description?: string; inputSchema?: unknown; [more: string]: unknown }
export type FakeOptions = {
  version?: '2026-07-28' | '2025-11-25' | '2025-06-18' | '2024-11-05'
  /** Answers as an event stream. */
  events?: boolean
  tools?: FakeTool[]
  /** The answer to a call; a function gets the name and the arguments. */
  answer?: unknown | ((name: string, args: Record<string, unknown>) => unknown)
  /** Without this key in Authorization: 401. */
  key?: string
  /** Takes the request over: true when it did. */
  first?: (req: IncomingMessage, res: ServerResponse, message: Record<string, unknown>) => boolean
}

export const TOOLS: FakeTool[] = [
  {
    name: 'search',
    description: 'Searches the documents.',
    inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
    annotations: { readOnlyHint: true },
  },
  { name: 'delete_all', description: 'Deletes the documents.', inputSchema: { type: 'object' } },
]

export async function fakeMcp(opts: FakeOptions = {}) {
  const seen: { headers: IncomingMessage['headers']; message: Record<string, unknown> }[] = []
  const state = { tools: opts.tools ?? TOOLS, sessions: new Set<string>(), opened: 0 }
  const version = opts.version ?? '2026-07-28'
  const modern = version === '2026-07-28'
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const message = JSON.parse(body || '{}') as Record<string, unknown>
      seen.push({ headers: req.headers, message })
      if (opts.first?.(req, res, message)) return
      const reply = (status: number, content: Record<string, unknown>, headers: Record<string, string> = {}) => {
        const text = JSON.stringify({ jsonrpc: '2.0', id: message.id ?? null, ...content })
        res.writeHead(status, { 'content-type': opts.events ? 'text/event-stream' : 'application/json', ...headers })
        if (!opts.events) return void res.end(text)
        res.write(`: a comment\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n`)
        // The stream stays open after the answer, as a server may do.
        res.write(`event: message\r\ndata: ${text}\r\n\r\n`)
      }
      if (opts.key && req.headers.authorization !== `Bearer ${opts.key}`) return reply(401, { error: { code: -32001, message: 'no' } })
      const params = (message.params ?? {}) as Record<string, unknown>
      if (modern) {
        const meta = (params._meta ?? {}) as Record<string, unknown>
        const right =
          meta['io.modelcontextprotocol/protocolVersion'] === version &&
          req.headers['mcp-protocol-version'] === version &&
          req.headers['mcp-method'] === message.method &&
          (message.method !== 'tools/call' || req.headers['mcp-name'] === params.name)
        if (!right) return reply(400, { error: { code: -32020, message: 'the headers do not match' } })
        if (message.method === 'server/discover')
          return reply(200, { result: { resultType: 'complete', supportedVersions: [version], capabilities: { tools: {} } } })
      } else {
        if (message.method === 'initialize') {
          const id = `s${++state.opened}`
          state.sessions.add(id)
          return reply(
            200,
            { result: { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } },
            { 'mcp-session-id': id },
          )
        }
        const id = String(req.headers['mcp-session-id'] ?? '')
        if (!id) return reply(400, { error: { code: -32000, message: 'no session' } })
        if (!state.sessions.has(id)) return reply(404, { error: { code: -32001, message: 'the session ended' } })
      }
      if (message.id === undefined) return void res.writeHead(202).end()
      if (message.method === 'tools/list') return reply(200, { result: { tools: state.tools } })
      if (message.method === 'tools/call') {
        const { answer = { content: [{ type: 'text', text: 'three documents' }] } } = opts
        const result = typeof answer === 'function' ? answer(String(params.name), params.arguments) : answer
        return reply(200, { result })
      }
      return reply(404, { error: { code: -32601, message: 'no such method' } })
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  return {
    seen,
    state,
    port,
    url: `http://127.0.0.1:${port}/mcp`,
    /** The calls that reached the server: [tool, arguments]. */
    calls: () =>
      seen
        .filter(({ message }) => message.method === 'tools/call')
        .map(({ message }) => {
          const { name, arguments: args } = message.params as { name: string; arguments: unknown }
          return [name, args]
        }),
    close: () =>
      new Promise<void>((r) => {
        server.close(() => r())
        server.closeAllConnections()
      }),
  }
}
