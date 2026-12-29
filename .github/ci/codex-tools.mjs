/**
 * Runs inside a finished image: the image's own Codex gives each model the Zernio tools, and a call arrives. OpenAI and Zernio are fakes
 * in this program: no key, no network.
 *
 *   docker run --rm -i --network none $CLAUDE madison-agent node --input-type=module - < .github/ci/codex-tools.mjs
 *
 * $CLAUDE: the volumes with Claude Code and its SDK, as images.yml makes them. The settings of Codex import a file that needs the SDK.
 * It uses Madison's own config.toml of Codex (apps/server/src/runtime/codex-config.ts of the image).
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A file of the image, not of this folder. */
const CONFIG = '/app/apps/server/src/runtime/codex-config.ts';
/** `null` is Codex's own default model. */
const MODELS = [null, 'gpt-6-sol', 'gpt-5.5', 'gpt-5.2'];

let asked = [];
let called = [];
const ACCOUNTS = { name: 'accounts_list', description: 'The ad accounts', inputSchema: { type: 'object', properties: {} } };
const fakes = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  if (/\/mcp(\/|$)/.test(request.url)) {
    const message = body ? JSON.parse(body) : {};
    if (message.id === undefined) return response.writeHead(request.method === 'POST' ? 202 : 405).end();
    if (message.method === 'tools/call') called.push(message.params.name);
    const result = {
      initialize: {
        protocolVersion: message.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fake', version: '1' },
      },
      'tools/list': { tools: [ACCOUNTS] },
      'tools/call': { content: [{ type: 'text', text: 'Two ad accounts.' }] },
    }[message.method];
    return response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: result ?? {} }));
  }
  if (!request.url.endsWith('/responses')) return response.writeHead(404).end('{}');
  asked.push(JSON.parse(body));
  const item =
    asked.length === 1
      ? { type: 'function_call', id: 'f1', call_id: 'c1', namespace: 'mcp__zernio', name: 'accounts_list', arguments: '{}' }
      : { type: 'message', role: 'assistant', id: 'm1', content: [{ type: 'output_text', text: 'Done.' }] };
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of [
    { type: 'response.created', response: { id: 'r1' } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'r1', output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
  ])
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
});
await new Promise((listening) => fakes.listen(0, '127.0.0.1', listening));
const base = `http://127.0.0.1:${fakes.address().port}`;

/** A command with Madison's own config.toml, as the agent service writes it. */
async function command(model) {
  const { codexConfigToml } = await import(CONFIG);
  const home = mkdtempSync(join(tmpdir(), 'codex-'));
  const login = { kind: 'apiKey', baseUrl: `${base}/v1` };
  writeFileSync(join(home, 'config.toml'), codexConfigToml({ model, login, mcpServers: { zernio: `${base}/mcp/zernio` } }));
  const env = { CODEX_HOME: home, HOME: home, MADISON_OPENAI_API_KEY: 'made-up', MADISON_PROXY_KEY: 'made-up' };
  return { argv: ['codex', 'exec', '--json', '--skip-git-repo-check', '-'], env };
}

let failed = 0;
for (const { argv, env } of await Promise.all(MODELS.map(command))) {
  asked = [];
  called = [];
  const codex = spawn(argv[0], argv.slice(1), { cwd: tmpdir(), env: { PATH: process.env.PATH, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let said = '';
  for (const stream of [codex.stdout, codex.stderr]) stream.on('data', (data) => (said += data));
  codex.stdin.end('How are my ads doing?');
  const timer = setTimeout(() => codex.kill('SIGKILL'), 60_000);
  await new Promise((closed) => codex.on('close', closed));
  clearTimeout(timer);
  const [first] = asked;
  const given = JSON.stringify([first?.tools ?? [], first?.input.filter(({ type }) => type === 'additional_tools')]);
  const sees = given.includes('"name":"accounts_list"');
  const ok = sees && called.length === 1 && JSON.stringify(asked[1]?.input ?? '').includes('Two ad accounts.');
  console.log(
    `${ok ? 'ok' : 'FAILED'}: ${first?.model ?? 'no model call'}: the Zernio tool is ${sees ? '' : 'NOT '}given, calls: ${called.length}`,
  );
  if (!ok) {
    failed += 1;
    console.log(said.slice(-2_000));
  }
}
fakes.closeAllConnections();
fakes.close();
process.exitCode = failed ? 1 : 0;
