import { z } from 'zod'
import type { Env } from '../../env'
import { MAX_SQL_LENGTH } from '@shared/development/database/types'
import { executeQuery } from './query'
import { listObjectsSql, previewSql } from './tool-core'
import { isWriteSql, splitSqlStatements } from '@shared/development/database/sql-utils'

export const MCP_PROTOCOL_VERSION = '2025-03-26'

export interface McpRequest {
  jsonrpc: '2.0'
  id?: string | number | null
  method: string
  params?: unknown
}

export interface McpResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string }
}

export class McpProtocolError extends Error {
  code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

export const mcpToolDefinitions = [
  {
    name: 'list_objects',
    description: 'List tables, views and triggers of a database connection.',
    inputSchema: {
      type: 'object',
      properties: { connectionId: { type: 'string' } },
      required: ['connectionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'preview_rows',
    description: 'Preview up to 200 rows from a table or view.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string' },
        table: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      required: ['connectionId', 'table'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_read_query',
    description: 'Run one read-only SQL statement and return columns and rows.',
    inputSchema: {
      type: 'object',
      properties: {
        connectionId: { type: 'string' },
        sql: { type: 'string' },
        params: { type: 'array' },
      },
      required: ['connectionId', 'sql'],
      additionalProperties: false,
    },
  },
] as const

export const McpRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1).max(200),
  params: z.unknown().optional(),
}).strict()

const ConnectionArgs = z.object({ connectionId: z.string().min(1).max(200) })
const PreviewArgs = ConnectionArgs.extend({
  table: z.string().min(1).max(200),
  limit: z.number().int().min(1).max(200).optional(),
})
const RunArgs = ConnectionArgs.extend({
  sql: z.string().min(1).max(MAX_SQL_LENGTH),
  params: z.array(z.unknown()).max(100).optional(),
})

function assertAllowed(connectionId: string, allowed: string | undefined): void {
  if (!allowed) return
  const set = new Set(allowed.split(',').map((value) => value.trim()).filter(Boolean))
  if (set.size > 0 && !set.has(connectionId)) throw new McpProtocolError(-32602, 'Connection is not in the MCP allowlist.')
}

function assertSingleReadQuery(sql: string): string {
  const statements = splitSqlStatements(sql)
  if (statements.length !== 1) throw new McpProtocolError(-32602, 'Run one read-only statement at a time.')
  const statement = statements[0]!
  if (isWriteSql(statement)) throw new McpProtocolError(-32602, 'Only read-only statements are allowed.')
  return statement
}

function toolError(message: string): McpResponse['result'] {
  return { isError: true, content: [{ type: 'text', text: message }] }
}

function toolResult(value: unknown): McpResponse['result'] {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

async function runTool(env: Env, db: D1Database, userId: string, name: string, rawArgs: unknown, allowed: string | undefined): Promise<unknown> {
  if (name === 'list_objects') {
    const args = ConnectionArgs.parse(rawArgs)
    assertAllowed(args.connectionId, allowed)
    const result = await executeQuery(env, db, userId, args.connectionId, listObjectsSql())
    return result.rows.map((row) => ({ type: row[0], name: row[1], table: row[2] }))
  }
  if (name === 'preview_rows') {
    const args = PreviewArgs.parse(rawArgs)
    assertAllowed(args.connectionId, allowed)
    const exists = await executeQuery(env, db, userId, args.connectionId, "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name = ? AND name NOT LIKE 'sqlite_%' LIMIT 1", [args.table])
    if (exists.rows.length === 0) throw new McpProtocolError(-32602, 'Table or view not found.')
    return await executeQuery(env, db, userId, args.connectionId, previewSql(args.table, args.limit ?? 50))
  }
  if (name === 'run_read_query') {
    const args = RunArgs.parse(rawArgs)
    assertAllowed(args.connectionId, allowed)
    const statement = assertSingleReadQuery(args.sql)
    return await executeQuery(env, db, userId, args.connectionId, statement, args.params ?? [], { confirmProduction: false })
  }
  throw new McpProtocolError(-32602, `Unknown tool: ${name}`)
}

export async function handleDatabaseMcp(env: Env, db: D1Database, userId: string, request: McpRequest, allowed?: string): Promise<McpResponse | null> {
  const notification = request.id === undefined
  const respond = (response: Omit<McpResponse, 'jsonrpc' | 'id'>): McpResponse | null => notification ? null : { jsonrpc: '2.0', id: request.id ?? null, ...response }
  try {
    if (request.method === 'initialize') {
      return respond({
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'inkstone-database', version: '1.0.0' },
        },
      })
    }
    if (request.method === 'notifications/initialized' || request.method === 'ping') {
      return respond({ result: {} })
    }
    if (request.method === 'tools/list') {
      return respond({ result: { tools: mcpToolDefinitions } })
    }
    if (request.method === 'tools/call') {
      const params = request.params
      if (!params || typeof params !== 'object' || Array.isArray(params)) throw new McpProtocolError(-32602, 'Invalid tool call parameters.')
      const record = params as Record<string, unknown>
      const name = typeof record.name === 'string' ? record.name : ''
      try {
        const value = await runTool(env, db, userId, name, record.arguments ?? {}, allowed)
        return respond({ result: toolResult(value) })
      } catch (error) {
        if (error instanceof McpProtocolError && error.code === -32602) return respond({ result: toolError(error.message) })
        if (error instanceof z.ZodError) return respond({ result: toolError('Invalid tool arguments.') })
        return respond({ result: toolError(error instanceof Error ? error.message : 'Tool execution failed.') })
      }
    }
    throw new McpProtocolError(-32601, `Method not found: ${request.method}`)
  } catch (error) {
    const known = error instanceof McpProtocolError ? error : new McpProtocolError(-32603, 'Internal error')
    return respond({ error: { code: known.code, message: known.message } })
  }
}