/** SQL query tab history, saved queries, and limit error helpers. */
import type { DatabaseCapabilities, QueryHistoryEntry, SavedQuery, SchemaModel } from '@shared/development/database/types'
import { MAX_SAVED_QUERIES, MAX_SAVED_SQL_LENGTH } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'
import { isAbortError, type StudioDriver } from './drivers'
import { readJsonPreference } from './preferences'
import { findPlaceholders } from './placeholders'
export const LOCAL_HISTORY_PREFIX = 'inkstone.development.database.history.'

export const LOCAL_SAVED_PREFIX = 'inkstone.development.database.saved.'

export const LOCAL_SAVED_METADATA_PREFIX = 'inkstone.development.database.saved-metadata.'

/** Drops the local history and saved-query metadata of a connection that no longer exists. */
export function clearLocalQueryStorage(connectionId: string): void {
  for (const prefix of [LOCAL_HISTORY_PREFIX, LOCAL_SAVED_PREFIX, LOCAL_SAVED_METADATA_PREFIX]) {
    try {
      localStorage.removeItem(`${prefix}${connectionId}`)
    } catch (error) {
      console.warn('[inkstone] Local query storage could not be removed', prefix, error)
    }
  }
}

export const SAVED_QUERY_NAME_MAX_CHARS = 100

export const SAVED_QUERY_NAMESPACE_MAX_CHARS = 50

export const SAVED_QUERY_PARAMETER_MAX_CHARS = 4_096

export const SAVED_QUERY_ID_MAX_CHARS = 200

export const SAVED_QUERY_IMPORT_MAX_BYTES = MAX_SAVED_SQL_LENGTH * MAX_SAVED_QUERIES * 2 + 64 * 1024

export type SavedParameterTemplate = Record<string, string>

export interface SavedQueryMetadata {
  parameters?: SavedParameterTemplate
  isFavorite?: boolean
}

export type SavedQueryMetadataMap = Record<string, SavedQueryMetadata>

export interface ImportedSavedQuery {
  name: string
  sql: string
  namespace: string
  parameters: SavedParameterTemplate
  isFavorite: boolean
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function savedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

export function parameterTemplate(value: unknown, sql: string): SavedParameterTemplate {
  if (!isRecord(value)) return {}
  const template: SavedParameterTemplate = Object.create(null) as SavedParameterTemplate
  for (const name of findPlaceholders(sql)) {
    const parameter = value[name]
    if (typeof parameter === 'string') template[name] = parameter.slice(0, SAVED_QUERY_PARAMETER_MAX_CHARS)
  }
  return template
}

export function savedQueryEntry(value: unknown, connectionId: string): SavedQuery | null {
  if (!isRecord(value)) return null
  const id = savedText(value.id, SAVED_QUERY_ID_MAX_CHARS)
  const name = savedText(value.name, SAVED_QUERY_NAME_MAX_CHARS)
  const sql = typeof value.sql === 'string' ? value.sql : ''
  if (!id || !name || !sql.trim() || sql.length > MAX_SAVED_SQL_LENGTH) return null
  const parameters = parameterTemplate(value.parameters, sql)
  return {
    id,
    connectionId,
    name,
    sql,
    namespace: savedText(value.namespace, SAVED_QUERY_NAMESPACE_MAX_CHARS) || 'default',
    updatedAt: typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? Math.max(0, value.updatedAt) : 0,
    ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
    ...(value.isFavorite === true ? { isFavorite: true } : {}),
  }
}

export function readSavedQueryMetadata(connectionId: string): SavedQueryMetadataMap {
  const value = readJsonPreference<unknown>(`${LOCAL_SAVED_METADATA_PREFIX}${connectionId}`, {})
  if (!isRecord(value)) return {}
  const metadata: SavedQueryMetadataMap = Object.create(null) as SavedQueryMetadataMap
  for (const [id, entry] of Object.entries(value)) {
    if (!id || id.length > SAVED_QUERY_ID_MAX_CHARS || !isRecord(entry)) continue
    const parameters: SavedParameterTemplate = Object.create(null) as SavedParameterTemplate
    if (isRecord(entry.parameters)) {
      for (const [name, parameter] of Object.entries(entry.parameters)) {
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && typeof parameter === 'string') {
          parameters[name] = parameter.slice(0, SAVED_QUERY_PARAMETER_MAX_CHARS)
        }
      }
    }
    metadata[id] = {
      ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
      ...(entry.isFavorite === true ? { isFavorite: true } : {}),
    }
  }
  return metadata
}

export function savedQueryMetadata(entries: SavedQuery[]): SavedQueryMetadataMap {
  const metadata: SavedQueryMetadataMap = Object.create(null) as SavedQueryMetadataMap
  for (const entry of entries) {
    const parameters = parameterTemplate(entry.parameters, entry.sql)
    metadata[entry.id] = {
      ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
      ...(entry.isFavorite ? { isFavorite: true } : {}),
    }
  }
  return metadata
}

export function mergeSavedQueryMetadata(entries: SavedQuery[], metadata: SavedQueryMetadataMap): SavedQuery[] {
  return entries.map((entry) => {
    const preferences = metadata[entry.id]
    const parameters = parameterTemplate(preferences?.parameters, entry.sql)
    return {
      ...entry,
      ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
      ...(preferences?.isFavorite ? { isFavorite: true } : {}),
    }
  })
}

export function withSavedQueryMetadata(entry: SavedQuery, parameters: SavedParameterTemplate, isFavorite = false): SavedQuery {
  const template = parameterTemplate(parameters, entry.sql)
  const next = { ...entry }
  if (Object.keys(template).length > 0) next.parameters = template
  else delete next.parameters
  if (isFavorite) next.isFavorite = true
  else delete next.isFavorite
  return next
}

export function savedQueryKey(name: string, namespace: string): string {
  return `${namespace.trim().toLowerCase()}\u0000${name.trim().toLowerCase()}`
}

export function historyEntry(value: unknown): QueryHistoryEntry {
  if (typeof value === 'string') {
    return { id: `local-${value.length}`, connectionId: 'local', query: value, executedAt: 0, durationMs: 0, error: null }
  }
  const entry = value as Partial<QueryHistoryEntry>
  return {
    id: entry.id ?? `local-${entry.executedAt ?? 0}`,
    connectionId: entry.connectionId ?? 'local',
    query: entry.query ?? '',
    executedAt: entry.executedAt ?? 0,
    durationMs: entry.durationMs ?? 0,
    error: entry.error ?? null,
  }
}

export function resultTableName(sql: string): string | null {
  const match = sql.match(/\bfrom\s+("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_$]*)/i)
  if (!match?.[1]) return null
  return match[1].replace(/^"|"$/g, '').replace(/^`|`$/g, '').replace(/^\[|\]$/g, '')
}

export function metaCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function formatByteLimit(bytes: number): string {
  return bytes % 1024 === 0 ? `${bytes / 1024} KB` : `${bytes.toLocaleString()} bytes`
}

export function queryLimitReason(
  capabilities: DatabaseCapabilities,
  label: string,
  maxSqlBytes: number,
  maxParameters: number,
): string | null {
  if (maxSqlBytes > capabilities.maxSqlBytes) {
    return `${label} SQL exceeds the ${formatByteLimit(capabilities.maxSqlBytes)} per-statement limit (${maxSqlBytes.toLocaleString()} bytes).`
  }
  if (maxParameters > capabilities.maxParameters) {
    return `${label} SQL exceeds the ${capabilities.maxParameters.toLocaleString()} parameter per-statement limit (${maxParameters.toLocaleString()} parameters).`
  }
  return null
}

export interface QueryDraftState {
  sql: string
  dirty: boolean
  revision: number
}

export function queryCancellationMessage(cause: unknown, canCancel: boolean, unavailableReason?: string): string {
  const cancelled = t('tasks.edit_cancelled')
  if (canCancel) return cancelled
  const reason = isAbortError(cause) && cause.message.includes('main-thread')
    ? t('development.database.capability.cancel_sqlite')
    : unavailableReason
  return reason ? `${cancelled} — ${reason}` : cancelled
}

export interface QueryTabProps {
  driver: StudioDriver
  connectionId: string
  connectionType: 'd1' | 'turso' | 'sqlite'
  schemaModel: SchemaModel
  initialSql?: string
  initialDirty?: boolean
  active?: boolean
  writesBlocked?: boolean
  /** Masks password/token columns in the result grid and exports when on. */
  maskSensitive?: boolean
  onDraftChange?: (sql: string) => void
  onDraftStateChange?: (state: QueryDraftState) => void
  onSchemaChanged?: () => void
  ensureWritable?: () => Promise<boolean>
  onOpenSql?: (sql: string) => void
  onSqlChange?: (sql: string) => void
  onError: (message: string) => void
}
