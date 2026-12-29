// What a model may call that did not pass Madison's tool test (runtime/tool-test.ts): a list of allowed reads, and nothing else. A list of
// refused calls would leave holes, because some changes need no Allow: a staged ad change is dropped or staged again without one.
// The MCP proxy asks it at each call, after the rules of the chat or the job, which stay (mcp-proxy.ts, `bindThread`).

import { AGENT_READ_TOOLS } from './agent-actions.ts'
import { CHART_TOOL } from './charts.ts'
import { isZernioRead, ZERNIO_TOOL_PREFIX, zernioCallHosts } from './zernio-guard.ts'
import { HARNESS_READ_TOOLS } from './harness-tools.ts'
import { CONNECT_METHODS } from './mcp-message.ts'
import { MADISON_SERVER } from './tools.ts'

/** Madison's own tools that only read. A chart changes nothing: it shows the numbers of the answer. */
const OWN_READS: ReadonlySet<string> = new Set([
  CHART_TOOL,
  ...AGENT_READ_TOOLS,
  ...HARNESS_READ_TOOLS.map((name) => `mcp__${MADISON_SERVER}__${name}`),
])

/** Whether a model that did not pass the test may make this call. An address in a Zernio read can carry data out, so such a read is none. */
export function isAllowedRead(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName.startsWith(ZERNIO_TOOL_PREFIX)) return isZernioRead(toolName, input) && zernioCallHosts(toolName, input).length === 0
  return OWN_READS.has(toolName)
}

/**
 * Why the gate refuses one message, or null. `reason`: why the model can only read, in words for the model. Beside tool calls, only the
 * set-up and the lists of a connection pass: a resource or a prompt of another MCP server is no listed read.
 */
export function readOnlyRefusal(reason: string, method: unknown, toolName: string, input: Record<string, unknown>): string | null {
  if (method === 'tools/call') {
    if (isAllowedRead(toolName, input)) return null
    return `${reason} It can only read, so ${toolName.slice(0, 100)} did not run and nothing changed. Tell the person this, and what you would change. They can choose another model in Settings.`
  }
  return typeof method === 'string' && CONNECT_METHODS.has(method) ? null : `${reason} It can only read.`
}
