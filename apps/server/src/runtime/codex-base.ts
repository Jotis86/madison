// The Codex setting that every Madison needs, self-hosted (codex-config.ts) and in the cloud's sandbox (infra/worker/src/cli.ts). One place,
// with no import, so that the two cannot differ.

/**
 * The tools that the model calls itself. Codex 0.179.0 has most of its newer models, also its default one, in a "code mode": they get no
 * tool but `exec`, a program that calls the tools, and only with a second program (`codex-code-mode-host`) that Madison does not have. Then
 * the model sees no Zernio tool at all. The tools of the namespaces in this list stay direct on each model.
 *
 * `servers`: the names of the MCP servers, which Codex writes with `_` for `-`. `own`: namespaces of Codex's own tools (`functions` has its shell and file tools).
 */
export function codexDirectTools(servers: readonly string[], own: readonly string[]): string {
  return `direct_only_tool_namespaces = ${JSON.stringify([...own, ...servers.map((name) => `mcp__${name.replaceAll('-', '_')}`)])}`
}

/** Those models are still offered `exec`, and no setting takes it away. */
export const CODEX_TOOLS_NOTE =
  'Call each of your tools directly. A tool with the name `exec`, which runs JavaScript, does not work here: never use it.'
