import '../../../scripts/checks/test-temp.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadEnvFile, mcpEnv, mcpKeys, readListenHost, zernioKeyNote, zernioKeyOf } from '../src/config.ts'
import { logText } from '../src/log-line.ts'
import { loadMcpServers } from '../src/mcp.ts'

test('the service listens on loopback unless MADISON_AGENT_HOST says every address', () => {
  assert.equal(readListenHost({}), '127.0.0.1')
  assert.equal(readListenHost({ MADISON_AGENT_HOST: ' ' }), '127.0.0.1')
  assert.equal(readListenHost({ MADISON_AGENT_HOST: '0.0.0.0' }), '0.0.0.0')
  assert.throws(() => readListenHost({ MADISON_AGENT_HOST: 'madison.example.com' }), /MADISON_AGENT_HOST must be/)
  assert.throws(() => readListenHost({ MADISON_AGENT_HOST: '0.0.0.0:8787' }), /MADISON_AGENT_HOST must be/)
})

test('the Zernio key is from MCP_ZERNIO_API_KEY, else from ZERNIO_API_KEY, and the log names the variable only', () => {
  const both = { ZERNIO_API_KEY: 'value-new', MCP_ZERNIO_API_KEY: 'value-old' }
  for (const [env, key, note] of [
    [{ MCP_ZERNIO_API_KEY: 'value-old', ZERNIO_API_KEY: '' }, 'value-old', 'the Zernio key is from MCP_ZERNIO_API_KEY'],
    [{ ZERNIO_API_KEY: 'value-new', MCP_ZERNIO_API_KEY: '' }, 'value-new', 'the Zernio key is from ZERNIO_API_KEY'],
    [
      both,
      'value-old',
      'warning: MCP_ZERNIO_API_KEY and ZERNIO_API_KEY are both set and differ: the Zernio key is from MCP_ZERNIO_API_KEY',
    ],
    [{ ...both, ZERNIO_API_KEY: 'value-old' }, 'value-old', 'the Zernio key is from MCP_ZERNIO_API_KEY'],
    [{}, null, null],
  ] as const) {
    assert.equal(zernioKeyOf(env), key)
    assert.equal(zernioKeyNote(env), note)
  }
  // The MCP server of the agent gets the same key.
  assert.match(JSON.stringify(loadMcpServers(undefined, mcpEnv(both)).servers.zernio), /value-old/)
  for (const name of ['ZERNIO_API_KEY', 'MCP_ZERNIO_API_KEY']) {
    assert.match(JSON.stringify(loadMcpServers(undefined, mcpEnv({ [name]: 'fake-key' })).servers.zernio), /fake-key/)
  }
  assert.ok(loadMcpServers(undefined, mcpEnv({})).skipped.zernio)
})

test('the log masks the keys of the env file from the moment that it is read', () => {
  // Made up, with no shape that says key.
  const key = 'made.up.key.of.the.file'
  const file = join(mkdtempSync(join(tmpdir(), 'env-file-')), 'env')
  writeFileSync(file, `MADE_UP_SERVICE_TOKEN=${key}\nMADE_UP_SERVICE_NAME=a.usual.name\n`)
  assert.equal(logText(`from ${key} of a.usual.name`), `from ${key} of a.usual.name`)
  try {
    loadEnvFile(file)
    assert.equal(logText(`from ${key} of a.usual.name`), 'from *** of a.usual.name')
  } finally {
    delete process.env.MADE_UP_SERVICE_TOKEN
    delete process.env.MADE_UP_SERVICE_NAME
  }
})

test('the keys of the configured MCP servers are the values of their headers and settings, and no id, path or address', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'mcp-servers-')), 'servers.json')
  const servers = {
    shop: {
      type: 'http',
      url: 'https://shop.example.com/mcp',
      headers: {
        Authorization: 'Bearer ${MCP_SHOP}',
        'X-Shop': 'in.the.file.1',
        'X-Shop-Id': 'shop-12345678',
        Accept: 'application/json',
      },
    },
    local: { command: 'node', args: ['server.mjs'], env: { SHOP_TOKEN: '${MCP_LOCAL}', SHOP_FOLDER: '/srv/shop-files', PORT: 3000 } },
  }
  writeFileSync(file, JSON.stringify(servers))
  const loaded = loadMcpServers(file, { MCP_SHOP: 'made.up.shop', MCP_LOCAL: 'made.up.local' })
  assert.deepEqual(mcpKeys(loaded.servers), ['made.up.shop', 'in.the.file.1', 'made.up.local'])
})

test('the log masks the keys of the configured MCP servers from the moment that the service reads its settings', () => {
  // A process of its own: its file with the MCP servers has a key that no setting of the service has. Made up.
  const key = ['made', 'up', 'in', 'the', 'mcp', 'file'].join('.')
  const at = (path: string) => JSON.stringify(new URL(path, import.meta.url).href)
  const code = `
    import fs, { readFileSync } from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    const servers = { shop: { type: 'http', url: 'https://shop.example.com/mcp', headers: { 'X-Shop': ${JSON.stringify(key)} } } }
    fs.readFileSync = (path, ...more) => (String(path).endsWith('mcp-servers.json') ? JSON.stringify(servers) : readBefore(path, ...more))
    const readBefore = readFileSync.bind(null)
    syncBuiltinESMExports()
    const { readConfig } = await import(${at('../src/config.ts')})
    const { logText } = await import(${at('../src/log-line.ts')})
    const before = logText('sent ' + ${JSON.stringify(key)})
    // It reads the company folder of this checkout after the keys, and stops where that one is not complete.
    try { readConfig() } catch {}
    process.stdout.write(before + ' | ' + logText('sent ' + ${JSON.stringify(key)}))`
  const home = mkdtempSync(join(tmpdir(), 'config-home-'))
  const { stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home, MADISON_AGENTD_ENV_FILE: join(home, 'none'), MADISON_AGENT_TOKEN: 'x'.repeat(24) },
    timeout: 30_000,
  })
  assert.equal(stdout, `sent ${key} | sent ***`, stderr)
})

test('an entry of the MCP file that is no server does not stop the read of the keys', () => {
  const servers = {
    _comment: 'a note',
    gone: null,
    shop: { type: 'http', url: 'https://shop.example.com', headers: { 'X-Key': 'made.up' } },
  }
  assert.deepEqual(mcpKeys(servers as unknown as Parameters<typeof mcpKeys>[0]), ['made.up'])
})
