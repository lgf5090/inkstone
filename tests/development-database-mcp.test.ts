// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { InMemoryTransport, type JSONObject } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { Env } from '../src/worker/env'
import { createInkstoneMcpServer, mcpServerToolCatalog } from '../src/worker/mcp/server'
import { grantedMcpScopes, MCP_SCOPES, putMcpPreferences } from '../src/worker/mcp/settings'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const executor = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock('../src/worker/development/database/executor', () => ({
  executeDatabaseTool: executor.execute,
}))

const USER = '0123456789abcdefghjkmnpqrs'
const CONNECTION_ID = '0123456789abcdefghjkmnpqrt'
const READ = [MCP_SCOPES.databaseRead]
const READ_WRITE = [MCP_SCOPES.databaseRead, MCP_SCOPES.databaseWrite]

const databaseTools = [
  'list_connections',
  'list_tables',
  'search_tables',
  'get_table_schema',
  'get_table_ddl',
  'list_indexes',
  'get_table_foreign_keys',
  'preview_table',
  'get_table_row_count',
  'run_query',
  'explain_query',
]

let sqlite: DatabaseSync
let env: Env

interface RpcMessage {
  id?: number | string
  result?: {
    isError?: boolean
    content?: Array<{ type: string; text?: string }>
    tools?: Array<Record<string, unknown>>
  }
  error?: { code: number; message: string }
}

async function withServer<T>(
  scopes: readonly string[],
  use: (ask: (method: string, params?: JSONObject) => Promise<RpcMessage>) => Promise<T>,
): Promise<T> {
  const server = createInkstoneMcpServer({
    env,
    auth: { userId: USER, role: 'owner', scopes: [...scopes] },
    origin: 'https://database.test',
    ftsEnabled: false,
    executionCtx: { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext,
  })
  const [client, serverSide] = InMemoryTransport.createLinkedPair()
  const waiting = new Map<number, (message: RpcMessage) => void>()
  client.onmessage = (message) => {
    const id = (message as RpcMessage).id
    if (typeof id === 'number') waiting.get(id)?.(message as RpcMessage)
  }
  await server.connect(serverSide)
  await client.start()
  let nextId = 1
  const ask = (method: string, params: JSONObject = {}) => new Promise<RpcMessage>((resolve) => {
    const id = nextId++
    waiting.set(id, resolve)
    void client.send({ jsonrpc: '2.0', id, method, params })
  })
  try {
    await ask('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'inkstone-test', version: '1' },
    })
    await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    return await use(ask)
  } finally {
    await client.close()
    await server.close()
  }
}

async function callTool(
  scopes: readonly string[],
  name: string,
  args: JSONObject = {},
): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  const message = await withServer(scopes, (ask) => ask('tools/call', { name, arguments: args }))
  const text = message.result?.content?.[0]?.text ?? '{}'
  let body: Record<string, unknown>
  try {
    body = JSON.parse(text) as Record<string, unknown>
  } catch {
    body = { error: { code: 'invalid_request', message: text } }
  }
  return { ok: !(message.result?.isError ?? false) && !message.error, body }
}

async function failureOf(
  scopes: readonly string[],
  name: string,
  args: JSONObject = {},
): Promise<{ code: string; message: string; status: number }> {
  const outcome = await callTool(scopes, name, args)
  expect(outcome.ok).toBe(false)
  const error = outcome.body.error as { code: string; message: string; status: number } | undefined
  expect(error, `the refusal carries an error body: ${JSON.stringify(outcome.body)}`).toBeDefined()
  return error!
}

function seedBudget(scope: string, attempts: number): void {
  sqlite.prepare(
    'INSERT INTO login_attempts (key, fails, last_fail_at, locked_until) VALUES (?, ?, ?, NULL)',
  ).run(`mcp-tool:${scope}:${USER}`, attempts, Date.now())
}

async function enableWrites(): Promise<void> {
  await putMcpPreferences(env.DB, USER, {
    writeEnabled: true,
    trashEnabled: false,
    todoReadEnabled: true,
    emailEnabled: false,
    disabledTools: [],
    updatedAt: Date.now(),
  })
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  env = testBindings(makeD1(sqlite))
  executor.execute.mockReset()
  executor.execute.mockResolvedValue({ ok: true })
})

afterEach(() => {
  sqlite.close()
})

describe('database MCP integration', () => {
  it('publishes the database tools in the shared catalog', () => {
    const catalog = mcpServerToolCatalog({ env: {} as Env, origin: 'https://example.test', ftsEnabled: false })
    const names = new Set(catalog.map((tool) => tool.name))
    for (const name of databaseTools) expect(names.has(name), name).toBe(true)
  })

  it('grants database reads by request and writes only when account writes are on', () => {
    const base = {
      writeEnabled: false,
      trashEnabled: false,
      todoReadEnabled: true,
      emailEnabled: false,
      disabledTools: [],
      updatedAt: 0,
    }
    expect(grantedMcpScopes([MCP_SCOPES.databaseRead], base)).toContain(MCP_SCOPES.databaseRead)
    expect(grantedMcpScopes([MCP_SCOPES.databaseWrite], base)).not.toContain(MCP_SCOPES.databaseWrite)
    expect(grantedMcpScopes([MCP_SCOPES.databaseWrite], { ...base, writeEnabled: true })).toContain(MCP_SCOPES.databaseWrite)
  })

  it('requires the database read scope before spending a read budget', async () => {
    const failure = await failureOf([MCP_SCOPES.read], 'list_connections')
    expect(failure.status).toBe(403)
    expect(executor.execute).not.toHaveBeenCalled()
    expect((sqlite.prepare('SELECT COUNT(*) AS count FROM login_attempts').get() as { count: number }).count).toBe(0)
  })

  it('rejects database reads after the MCP read budget is exhausted', async () => {
    seedBudget(MCP_SCOPES.databaseRead, 600)

    const failure = await failureOf(READ, 'list_connections')

    expect(failure).toMatchObject({ status: 429, code: 'too_many_attempts' })
    expect(executor.execute).not.toHaveBeenCalled()
  })

  it('charges a read-only run_query to the read budget', async () => {
    seedBudget(MCP_SCOPES.databaseRead, 600)

    const failure = await failureOf(READ, 'run_query', {
      connectionId: CONNECTION_ID,
      sql: 'SELECT 1',
    })

    expect(failure).toMatchObject({ status: 429, code: 'too_many_attempts' })
    expect(executor.execute).not.toHaveBeenCalled()
  })

  it('rejects database writes after the MCP write budget is exhausted', async () => {
    await enableWrites()
    seedBudget(MCP_SCOPES.databaseWrite, 120)

    const failure = await failureOf(READ_WRITE, 'run_query', {
      connectionId: CONNECTION_ID,
      sql: 'DELETE FROM items WHERE id = ?',
      params: [1],
      confirm: true,
    })

    expect(failure).toMatchObject({ status: 429, code: 'too_many_attempts' })
    expect(executor.execute).not.toHaveBeenCalled()
  })

  it('does not charge a confirmed write to the read budget', async () => {
    await enableWrites()
    seedBudget(MCP_SCOPES.databaseRead, 600)

    const outcome = await callTool(READ_WRITE, 'run_query', {
      connectionId: CONNECTION_ID,
      sql: 'DELETE FROM items WHERE id = ?',
      params: [1],
      confirm: true,
    })

    expect(outcome.ok).toBe(true)
    expect(executor.execute).toHaveBeenCalledTimes(1)
  })

  it('preserves write scope, account switch and confirmation checks', async () => {
    const args = {
      connectionId: CONNECTION_ID,
      sql: 'DELETE FROM items WHERE id = ?',
      params: [1],
      confirm: true,
    }
    expect((await failureOf(READ, 'run_query', args)).status).toBe(403)
    expect((await failureOf(READ_WRITE, 'run_query', args)).status).toBe(403)

    await enableWrites()
    expect((await failureOf(READ_WRITE, 'run_query', { ...args, confirm: false })).status).toBe(400)
    expect(executor.execute).not.toHaveBeenCalled()
  })
})
