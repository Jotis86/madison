import type { CustomProblem, ToolRule } from '@madison/chat-tools';

/** What the page may know of a person's own MCP server: never its whole address, its key or another header. */
export interface McpServerView {
  id: string;
  name: string;
  host: string;
  enabled: boolean;
  hasKey: boolean;
  ownNetwork: boolean;
  /** `inputs`: what the server wrote about each input. `seen`: a digest of all that the agent reads of the tool, which Allow sends back. */
  tools: { name: string; description: string; inputs: { name: string; text: string }[]; seen: string; rule: ToolRule }[];
  checkedAt: string;
  /** Why the last check did not work, in words for the person; null when it did. */
  problem: string | null;
}

/** What a change answers. `heard` false: it is stored, but the agent service did not take it, and works as before until it asks by itself. */
export interface McpChange {
  heard: boolean;
}
export interface McpServerChange extends McpChange {
  server: McpServerView;
}

/** Why a server cannot be used, and what the person can do. */
export const MCP_PROBLEM_TEXT: Record<CustomProblem, string> = {
  address: 'This address cannot be used. It must start with https://, or be on your own network.',
  own_service: 'This is an address of Madison itself.',
  private_address: 'This address is on a private network. Turn on "On my own network" to use it.',
  redirect: 'This server sends Madison to another address. Use that address here.',
  refused_key: 'The server refused the key. Check the key.',
  not_found: 'There is no MCP server at this address. Check the path, which is often /mcp',
  timeout: 'The server did not answer in time. Try again.',
  too_large: 'The answer of the server is too large for Madison.',
  not_mcp: 'This address does not answer as an MCP server over HTTP.',
  version: 'This server speaks a version of MCP that Madison does not know.',
  unreachable: 'Madison cannot reach this address.',
  certificate: 'The certificate of this server is not valid.',
  server_error: 'The server answered with an error. Try again later.',
  no_tools: 'This server has no tool that Madison can use.',
};
