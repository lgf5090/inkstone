import type { Env } from '../../env'
import { INKSTONE_BLOB_KEY, MAX_TOOL_CELL_CHARS, MAX_TOOL_ROWS, type QueryResult } from '@shared/development/database/types'
import { databaseToolDef } from '@shared/development/database/tools'
import { isDestructiveSql, isWriteSql, splitSqlStatements } from '@shared/development/database/sql-utils'
import { EN_US_DEVELOPMENT_DATABASE_NOTIFY } from '../../../shared/locales/en-US-development-database-notify'
import { ZH_CN_DEVELOPMENT_DATABASE_NOTIFY } from '../../../shared/locales/zh-CN-development-database-notify'
import { ApiError } from '../../lib/errors'
import { findConnection, listConnections } from './store'
import { executeQuery, failureToApiError, QueryFailure } from './query'
import {
  assertReadOnlyStatement,
  escapeLike,
  explainSql,
  foreignKeysSql,
  indexListSql,
  listObjectsSql,
  previewSql,
  rowCountSql,
  searchObjectsSql,
  tableDdlSql,
  tableInfoSql,
} from './tool-core'

function tableName(args: Record<string, unknown>): string {
  const value = String(args.table ?? '').trim()
  if (!value) throw ApiError.badRequest('Missing table')
  return value
}

function displayCell(value: unknown): unknown {
  if (value instanceof Uint8Array) return `[BLOB ${value.byteLength} bytes]`
  if (value && typeof value === 'object' && INKSTONE_BLOB_KEY in value) return '[BLOB]'
  if (typeof value === 'string' && value.length > MAX_TOOL_CELL_CHARS) return `${value.slice(0, MAX_TOOL_CELL_CHARS)}…`
  if (typeof value === 'bigint') return value.toString()
  return value
}

export function formatToolResult(result: QueryResult): {
  columns: string[]
  rows: Array<Record<string, unknown>>
  total: number
  truncated: boolean
} {
  const rows = result.rows.slice(0, MAX_TOOL_ROWS).map((row) => {
    const object: Record<string, unknown> = {}
    result.columns.forEach((column, index) => {
      object[column] = displayCell(row[index] ?? null)
    })
    return object
  })
  return {
    columns: result.columns,
    rows,
    total: result.rows.length,
    truncated: result.rows.length > MAX_TOOL_ROWS || Boolean(result.truncated),
  }
}

async function query(env: Env, userId: string, connectionId: string, sql: string, params: unknown[] = []): Promise<QueryResult> {
  try {
    return await executeQuery(env, env.DB, userId, connectionId, sql, params)
  } catch (error) {
    if (error instanceof QueryFailure) throw failureToApiError(error)
    throw error
  }
}

export type DatabaseToolLocale = 'zh-CN' | 'en-US'

export const AGENT_PRODUCTION_WRITE_CODE = 'database_production_readonly_for_agent'

const AGENT_PRODUCTION_WRITE_MESSAGES: Record<DatabaseToolLocale, string> = {
  'zh-CN': ZH_CN_DEVELOPMENT_DATABASE_NOTIFY['development.database.agent.production_write_blocked'],
  'en-US': EN_US_DEVELOPMENT_DATABASE_NOTIFY['development.database.agent.production_write_blocked'],
}

export class DatabaseToolTerminalError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'DatabaseToolTerminalError'
  }
}

export async function executeDatabaseTool(
  env: Env,
  userId: string,
  name: string,
  args: Record<string, unknown>,
  locale: DatabaseToolLocale = 'zh-CN',
): Promise<unknown> {
  const definition = databaseToolDef(name)
  if (!definition) throw ApiError.badRequest(`Unknown database tool: ${name}`)
  const parsed = definition.schema.safeParse(args)
  if (!parsed.success) {
    throw ApiError.badRequest(parsed.error.issues[0]?.message ?? 'Invalid tool arguments')
  }
  const input = parsed.data as Record<string, unknown>
  const connectionId = String(input.connectionId ?? '')

  switch (name) {
    case 'list_connections': {
      const connections = await listConnections(env.DB, userId)
      return connections.map((connection) => ({
        id: connection.id,
        name: connection.name,
        type: connection.type,
        d1DatabaseName: connection.d1DatabaseName,
      }))
    }
    case 'list_tables': {
      const result = await query(env, userId, connectionId, listObjectsSql())
      return formatToolResult(result)
    }
    case 'search_tables': {
      const keyword = String(input.keyword ?? '').trim()
      const result = await query(env, userId, connectionId, searchObjectsSql(), [`%${escapeLike(keyword)}%`])
      return formatToolResult(result)
    }
    case 'get_table_schema': {
      const table = tableName(input)
      const columns = await query(env, userId, connectionId, tableInfoSql(table))
      const indexes = await query(env, userId, connectionId, indexListSql(table))
      const foreignKeys = await query(env, userId, connectionId, foreignKeysSql(table))
      return {
        table,
        columns: formatToolResult(columns),
        indexes: formatToolResult(indexes),
        foreignKeys: formatToolResult(foreignKeys),
      }
    }
    case 'get_table_ddl': {
      const table = tableName(input)
      const result = await query(env, userId, connectionId, tableDdlSql(), [table])
      return result.rows[0]?.[0] ?? `No DDL found for ${table}`
    }
    case 'list_indexes': {
      const table = input.table ? tableName(input) : ''
      return formatToolResult(await query(env, userId, connectionId, indexListSql(table || undefined)))
    }
    case 'get_table_foreign_keys': {
      return formatToolResult(await query(env, userId, connectionId, foreignKeysSql(tableName(input))))
    }
    case 'preview_table': {
      const table = tableName(input)
      const limit = Math.max(1, Math.min(200, Number(input.limit ?? 50) || 50))
      return formatToolResult(await query(env, userId, connectionId, previewSql(table, limit)))
    }
    case 'get_table_row_count': {
      const table = tableName(input)
      const result = await query(env, userId, connectionId, rowCountSql(table))
      return { table, rowCount: Number(result.rows[0]?.[0] ?? 0) }
    }
    case 'run_query': {
      const sql = String(input.sql ?? '').trim()
      if (splitSqlStatements(sql).length !== 1) {
        throw ApiError.badRequest('Run one statement at a time.')
      }
      const write = isWriteSql(sql)
      if (isDestructiveSql(sql)) {
        throw ApiError.badRequest('The agent refuses destructive statements. Run this one from the query editor, which asks for confirmation.')
      }
      if (write && input.confirm !== true) {
        throw ApiError.badRequest('Writing requires confirm: true after the user agrees')
      }
      if (write) {
        const connection = await findConnection(env.DB, userId, connectionId)
        if (!connection) throw ApiError.notFound('Database connection not found')
        if (connection.production) {
          throw new DatabaseToolTerminalError(AGENT_PRODUCTION_WRITE_CODE, AGENT_PRODUCTION_WRITE_MESSAGES[locale])
        }
      }
      const params = Array.isArray(input.params) ? input.params : []
      const result = await query(env, userId, connectionId, sql, params)
      return { ...formatToolResult(result), rowsAffected: result.rowsAffected, meta: result.meta }
    }
    case 'explain_query': {
      const sql = assertReadOnlyStatement(String(input.sql ?? '').trim())
      return formatToolResult(await query(env, userId, connectionId, explainSql(sql)))
    }
    default:
      throw ApiError.badRequest(`Unknown database tool: ${name}`)
  }
}
