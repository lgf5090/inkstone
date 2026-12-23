import { describe, expect, it } from 'vitest'
import type { Env } from '../../env'
import { handleDatabaseMcp, mcpToolDefinitions, type McpRequest } from './mcp'

const env = {} as Env
const db = {} as D1Database

function request(method: string, id: number, params?: unknown): McpRequest {
  return { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }
}

describe('database MCP handler', () => {
  it('advertises the read-only tools through initialize and tools/list', async () => {
    const initialized = await handleDatabaseMcp(env, db, 'u1', request('initialize', 1))
    expect(initialized?.result).toMatchObject({ capabilities: { tools: { listChanged: false } } })
    const listed = await handleDatabaseMcp(env, db, 'u1', request('tools/list', 2))
    expect((listed?.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name)).toEqual(['list_objects', 'preview_rows', 'run_read_query'])
    expect(mcpToolDefinitions).toHaveLength(3)
  })

  it('rejects write queries and unknown tools as tool errors', async () => {
    const write = await handleDatabaseMcp(env, db, 'u1', request('tools/call', 3, {
      name: 'run_read_query',
      arguments: { connectionId: 'c1', sql: 'DELETE FROM users' },
    }))
    expect((write?.result as { isError: boolean }).isError).toBe(true)
    const unknown = await handleDatabaseMcp(env, db, 'u1', request('tools/call', 4, { name: 'drop_database', arguments: {} }))
    expect((unknown?.result as { isError: boolean }).isError).toBe(true)
  })

  it('enforces the optional connection allowlist and ignores notifications', async () => {
    const blocked = await handleDatabaseMcp(env, db, 'u1', request('tools/call', 5, {
      name: 'list_objects',
      arguments: { connectionId: 'c2' },
    }), 'c1')
    expect((blocked?.result as { content: Array<{ text: string }> }).content[0]?.text).toContain('allowlist')
    const notification = await handleDatabaseMcp(env, db, 'u1', { jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(notification).toBeNull()
  })
})