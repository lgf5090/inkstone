import { CLIENT_HEADER } from '@shared/constants'
import { encodeDatabaseParams } from '@shared/development/database/schemas'
import type {
  D1DatabaseInfo,
  D1DatabasePage,
  D1RestoreResult,
  D1SqlExportResult,
  D1SqlImportResult,
  D1TimeTravelInfo,
  D1TransferResult,
  DatabaseConnectionInput,
  DatabaseConnectionPatch,
  DatabaseConnectionView,
  DatabaseExportFile,
  DatabasePreferences,
  DatabaseSettings,
  ExportFormat,
  QueryHistoryEntry,
  QueryResult,
  QueryStatement,
  SavedQuery,
  ScheduledDatabaseTask,
  TursoDatabaseCreateInput,
  TursoPlatformAccessInput,
  TursoPlatformCreateResult,
  TursoPlatformOverview,
  TursoPlatformToken,
  TursoPlatformTokenCreateInput,
  TursoPlatformTokenCreateResult,
} from '@shared/development/database/types'
import { ApiError, request, routeApiError, type RequestOptions } from '../../../lib/api'
import { getLocale, t } from '../../../lib/i18n'
import type {
  AgentChatMessage,
  AgentStreamEvent,
  AiChatInput,
  AiStatus,
  AiStreamEvent,
  ExportCreateResult,
} from './types'

const BASE = '/api/development/database'

export const MAX_BATCH_STATEMENTS = 20

export class DatabaseStreamError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'DatabaseStreamError'
  }
}

async function requestData<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const payload = await request<{ ok?: boolean; data?: T } | T>(`${BASE}${path}`, options)
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload) && 'ok' in payload) {
    const envelope = payload as { ok?: boolean; data?: T }
    if (envelope.ok === false) {
      throw new ApiError(502, 'invalid_response', t('development.database.error.invalid_response'))
    }
    return envelope.data as T
  }
  return payload as T
}

export function listConnections(): Promise<DatabaseConnectionView[]> {
  return requestData<DatabaseConnectionView[]>('/connections')
}

export function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const said = error instanceof ApiError ? error.serverMessage : undefined
  return said && said !== message ? `${message} — ${said}` : message
}

export function createConnection(input: DatabaseConnectionInput): Promise<DatabaseConnectionView> {
  return requestData<DatabaseConnectionView>('/connections', {
    method: 'POST',
    body: input,
  })
}

export function updateConnection(
  id: string,
  patch: DatabaseConnectionPatch,
): Promise<DatabaseConnectionView> {
  return requestData<DatabaseConnectionView>(`/connections/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  })
}

export async function deleteConnection(id: string): Promise<void> {
  await requestData<unknown>(`/connections/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function saveConnectionOrder(ids: string[]): Promise<void> {
  await requestData<unknown>('/connections/order', {
    method: 'PUT',
    body: { ids },
  })
}

export function updateConnectionFlags(
  id: string,
  flags: { isFavorite?: boolean; isPinned?: boolean; readOnly?: boolean; production?: boolean },
): Promise<DatabaseConnectionView> {
  return requestData<DatabaseConnectionView>(`/connections/${encodeURIComponent(id)}/flags`, {
    method: 'PATCH',
    body: flags,
  })
}

export function unlockConnection(id: string, minutes: number): Promise<DatabaseConnectionView> {
  return requestData<DatabaseConnectionView>(`/connections/${encodeURIComponent(id)}/unlock`, {
    method: 'POST',
    body: { minutes },
  })
}

export async function listD1Databases(input: {
  accountId?: string
  apiToken?: string
  connectionId?: string
}): Promise<D1DatabaseInfo[]> {
  const data = await requestData<{ databases?: D1DatabaseInfo[] }>('/d1/databases', {
    method: 'POST',
    body: input,
  })
  return data.databases ?? []
}

export interface D1DatabaseListInput {
  accountId?: string
  apiToken?: string
  connectionId?: string
  page?: number
  perPage?: number
  name?: string
}

export function listD1DatabasePage(input: D1DatabaseListInput): Promise<D1DatabasePage> {
  return requestData<D1DatabasePage>('/d1/database-page', { method: 'POST', body: input })
}

export function createD1Database(
  connectionId: string,
  name: string,
  adHoc?: { accountId: string; apiToken: string },
): Promise<D1DatabaseInfo> {
  return requestData<D1DatabaseInfo>('/d1/databases/create', {
    method: 'POST',
    body: {
      ...(connectionId ? { connectionId } : adHoc),
      name,
    },
  })
}

export async function deleteD1Database(connectionId: string, databaseId: string): Promise<void> {
  await requestData<unknown>('/d1/databases/delete', {
    method: 'POST',
    body: { connectionId, databaseId, confirmDelete: true },
  })
}

export function getD1TimeTravelInfo(connectionId: string, timestamp?: string): Promise<D1TimeTravelInfo> {
  return requestData<D1TimeTravelInfo>('/d1/time-travel', {
    method: 'POST',
    body: { connectionId, ...(timestamp ? { timestamp } : {}) },
  })
}

export function restoreD1TimeTravel(connectionId: string, bookmark: string): Promise<D1RestoreResult> {
  return requestData<D1RestoreResult>('/d1/time-travel/restore', {
    method: 'POST',
    body: { connectionId, bookmark, confirmDestructive: true },
  })
}

export function getTursoPlatformOverview(input: TursoPlatformAccessInput): Promise<TursoPlatformOverview> {
  return requestData<TursoPlatformOverview>('/turso/platform/databases', { method: 'POST', body: input })
}

export function createTursoDatabase(input: TursoDatabaseCreateInput): Promise<TursoPlatformCreateResult> {
  return requestData<TursoPlatformCreateResult>('/turso/platform/databases/create', { method: 'POST', body: input })
}

export async function deleteTursoDatabase(input: TursoPlatformAccessInput & { name: string; confirmation: string }): Promise<void> {
  await requestData<unknown>('/turso/platform/databases/delete', { method: 'POST', body: input })
}

export function createTursoDatabaseToken(input: TursoPlatformAccessInput & {
  databaseName: string
  authorization?: 'full-access' | 'read-only'
  expiration?: string
}): Promise<{ token: string }> {
  return requestData<{ token: string }>('/turso/platform/databases/token', { method: 'POST', body: input })
}

export function listTursoPlatformTokens(input: TursoPlatformAccessInput): Promise<TursoPlatformToken[]> {
  return requestData<TursoPlatformToken[]>('/turso/platform/tokens', { method: 'POST', body: input })
}

export function createTursoPlatformToken(input: TursoPlatformTokenCreateInput): Promise<TursoPlatformTokenCreateResult> {
  return requestData<TursoPlatformTokenCreateResult>('/turso/platform/tokens/create', { method: 'POST', body: input })
}

export async function revokeTursoPlatformToken(input: TursoPlatformAccessInput & { tokenId: string }): Promise<void> {
  await requestData<unknown>('/turso/platform/tokens/revoke', { method: 'POST', body: input })
}

export function saveTursoPlatformCredentials(
  connectionId: string,
  organization: string,
  platformToken: string,
): Promise<{ configured: true; organization: string }> {
  return requestData<{ configured: true; organization: string }>('/turso/platform/credentials', {
    method: 'PUT',
    body: { connectionId, organization, platformToken },
  })
}

export function updateTursoConnectionCredentials(
  connectionId: string,
  input: { name?: string; tursoUrl?: string; databaseToken: string },
): Promise<DatabaseConnectionView> {
  return requestData<DatabaseConnectionView>(`/turso/connections/${encodeURIComponent(connectionId)}/credentials`, {
    method: 'PATCH',
    body: input,
  })
}

const D1_TRANSFER_POLL_INTERVAL_MS = 2_000
const MAX_D1_TRANSFER_POLLS = 120

function abortError(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted', 'AbortError')
}

function waitForD1TransferPoll(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError(signal))
  return new Promise((resolve, reject) => {
    const finish = (): void => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(abortError(signal))
    }
    const timer = setTimeout(finish, D1_TRANSFER_POLL_INTERVAL_MS)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function completedD1Transfer(result: D1TransferResult): D1TransferResult {
  if (result.status === 'error') {
    throw new ApiError(502, 'd1_transfer_failed', result.error || 'The Cloudflare D1 transfer failed')
  }
  return result
}

export async function exportD1Sql(connectionId: string, signal?: AbortSignal): Promise<D1SqlExportResult> {
  let currentBookmark: string | undefined
  for (let attempt = 0; attempt < MAX_D1_TRANSFER_POLLS; attempt += 1) {
    const result = completedD1Transfer(await requestData<D1TransferResult>('/d1/export', {
      method: 'POST',
      body: { connectionId, ...(currentBookmark ? { currentBookmark } : {}) },
      signal,
    }))
    if (result.status === 'complete') {
      if (!result.filename || !result.signedUrl) {
        throw new ApiError(502, 'invalid_response', t('development.database.error.d1_export_incomplete'))
      }
      return {
        filename: result.filename,
        signedUrl: result.signedUrl,
        expiresInSeconds: 3_600,
      }
    }
    currentBookmark = result.currentBookmark
    if (!currentBookmark) {
      throw new ApiError(502, 'invalid_response', t('development.database.error.d1_export_no_bookmark'))
    }
    if (attempt + 1 < MAX_D1_TRANSFER_POLLS) await waitForD1TransferPoll(signal)
  }
  throw new ApiError(0, 'request_timeout', t('api.request_timed_out'))
}

export async function importD1Sql(
  connectionId: string,
  sql: string,
  signal?: AbortSignal,
): Promise<D1SqlImportResult> {
  let result = completedD1Transfer(await requestData<D1TransferResult>('/d1/import', {
    method: 'POST',
    body: { connectionId, sql, confirmImport: true },
    signal,
  }))
  for (let attempt = 0; result.status === 'pending' && attempt < MAX_D1_TRANSFER_POLLS; attempt += 1) {
    if (!result.currentBookmark) {
      throw new ApiError(502, 'invalid_response', t('development.database.error.d1_import_no_bookmark'))
    }
    await waitForD1TransferPoll(signal)
    result = completedD1Transfer(await requestData<D1TransferResult>('/d1/import/poll', {
      method: 'POST',
      body: { connectionId, currentBookmark: result.currentBookmark },
      signal,
    }))
  }
  if (result.status === 'pending') {
    throw new ApiError(0, 'request_timeout', t('api.request_timed_out'))
  }
  return {
    ...(result.finalBookmark ? { finalBookmark: result.finalBookmark } : {}),
    ...(result.numQueries === undefined ? {} : { numQueries: result.numQueries }),
  }
}

export interface ConnectionTestResult {
  ok: boolean
  latencyMs: number
}

export function testConnection(input: {
  type: 'd1' | 'turso'
  connectionId?: string
  d1AccountId?: string
  d1DatabaseId?: string
  tursoUrl?: string
  secret?: string
}): Promise<ConnectionTestResult> {
  return requestData<ConnectionTestResult>('/connections/test', { method: 'POST', body: input })
}

function encodeStatements(statements: readonly QueryStatement[]): QueryStatement[] {
  return statements.map((statement) => ({
    sql: statement.sql,
    ...(statement.params === undefined ? {} : { params: encodeDatabaseParams(statement.params) }),
  }))
}

export function runQuery(
  connectionId: string,
  sql: string,
  params: unknown[] = [],
  recordHistory = false,
  confirmProduction = false,
  signal?: AbortSignal,
): Promise<QueryResult> {
  return requestData<QueryResult>('/query', {
    method: 'POST',
    signal,
    body: {
      connectionId,
      sql,
      params: encodeDatabaseParams(params),
      ...(recordHistory ? { recordHistory: true } : {}),
      ...(confirmProduction ? { confirmProduction: true } : {}),
    },
  })
}

export async function runBatch(
  connectionId: string,
  statements: QueryStatement[],
  recordHistory = false,
  confirmProduction = false,
  signal?: AbortSignal,
): Promise<QueryResult[]> {
  const data = await requestData<{ results?: QueryResult[] }>('/query/batch', {
    method: 'POST',
    signal,
    body: {
      connectionId,
      statements: encodeStatements(statements),
      ...(recordHistory ? { recordHistory: true } : {}),
      ...(confirmProduction ? { confirmProduction: true } : {}),
    },
  })
  return data.results ?? []
}

export async function runTransaction(
  connectionId: string,
  statements: QueryStatement[],
  confirmProduction = false,
  signal?: AbortSignal,
): Promise<void> {
  await requestData<{ statements?: number }>('/query/transaction', {
    method: 'POST',
    signal,
    body: {
      connectionId,
      statements: encodeStatements(statements),
      ...(confirmProduction ? { confirmProduction: true } : {}),
    },
  })
}

export function listSavedQueries(connectionId: string): Promise<SavedQuery[]> {
  return requestData<SavedQuery[]>(
    `/saved-queries?connectionId=${encodeURIComponent(connectionId)}`,
  )
}

export function createSavedQuery(input: {
  connectionId: string
  name: string
  sql: string
  namespace?: string
}): Promise<SavedQuery> {
  return requestData<SavedQuery>('/saved-queries', {
    method: 'POST',
    body: input,
  })
}

export function updateSavedQuery(
  id: string,
  patch: { name?: string; sql?: string; namespace?: string },
): Promise<SavedQuery> {
  return requestData<SavedQuery>(`/saved-queries/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  })
}

export async function deleteSavedQuery(id: string): Promise<void> {
  await requestData<unknown>(`/saved-queries/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function listHistory(connectionId: string): Promise<QueryHistoryEntry[]> {
  return requestData<QueryHistoryEntry[]>(
    `/history?connectionId=${encodeURIComponent(connectionId)}`,
  )
}

export async function clearHistory(connectionId: string): Promise<void> {
  await requestData<unknown>(`/history?connectionId=${encodeURIComponent(connectionId)}`, {
    method: 'DELETE',
  })
}

export function getSettings(): Promise<DatabaseSettings> {
  return requestData<DatabaseSettings>('/settings')
}

export function updateSettings(historyLimit: number): Promise<DatabaseSettings> {
  return requestData<DatabaseSettings>('/settings', {
    method: 'PUT',
    body: { historyLimit },
  })
}

export function getDatabasePreferences(): Promise<DatabasePreferences> {
  return requestData<DatabasePreferences>('/preferences')
}

export function saveDatabasePreferences(preferences: Record<string, string>): Promise<DatabasePreferences> {
  return requestData<DatabasePreferences>('/preferences', {
    method: 'PUT',
    body: { preferences },
  })
}

export function listScheduledTasks(): Promise<ScheduledDatabaseTask[]> {
  return requestData<ScheduledDatabaseTask[]>('/tasks')
}

export function createScheduledTask(input: {
  connectionId: string
  name: string
  sql: string
  schedule: string
  enabled: boolean
  allowWrite: boolean
}): Promise<ScheduledDatabaseTask> {
  return requestData<ScheduledDatabaseTask>('/tasks', { method: 'POST', body: input })
}

export function updateScheduledTask(
  id: string,
  patch: Partial<{
    connectionId: string
    name: string
    sql: string
    schedule: string
    enabled: boolean
    allowWrite: boolean
  }>,
): Promise<ScheduledDatabaseTask> {
  return requestData<ScheduledDatabaseTask>(`/tasks/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
  })
}

export async function deleteScheduledTask(id: string): Promise<void> {
  await requestData<unknown>(`/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function runScheduledTask(id: string): Promise<ScheduledDatabaseTask> {
  return requestData<ScheduledDatabaseTask>(`/tasks/${encodeURIComponent(id)}/run`, { method: 'POST' })
}

export function createExport(input: {
  format: ExportFormat
  filename: string
  content: string
}): Promise<ExportCreateResult> {
  return requestData<ExportCreateResult>('/exports', {
    method: 'POST',
    body: input,
  })
}

export async function deleteExport(id: string): Promise<void> {
  await requestData<unknown>(`/exports/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function clearExports(): Promise<number> {
  const result = await requestData<{ deleted: number }>('/exports', { method: 'DELETE' })
  return result.deleted
}

export function listExports(): Promise<DatabaseExportFile[]> {
  return requestData<DatabaseExportFile[]>('/exports')
}

export function exportDownloadUrl(id: string): string {
  return `${BASE}/exports/${encodeURIComponent(id)}`
}

export async function fetchExportBlob(id: string): Promise<Blob> {
  const response = await fetch(exportDownloadUrl(id), {
    headers: {
      [CLIENT_HEADER]: '1',
      'Accept-Language': getLocale(),
    },
    credentials: 'same-origin',
  })
  if (!response.ok) {
    const body = await response.json().catch((error) => {
      console.warn('[inkstone] database export error body could not be read', error)
      return null
    })
    throw routeApiError(response.status, body)
  }
  return response.blob()
}

export function getAiStatus(): Promise<AiStatus> {
  return requestData<AiStatus>('/ai/status')
}

export function streamAiChat(
  input: AiChatInput,
  onEvent: (event: AiStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return streamRequest<AiStreamEvent>('/ai/chat', input, onEvent, signal)
}

export function streamAgentChat(
  messages: AgentChatMessage[],
  allowWrites: boolean,
  onEvent: (event: AgentStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return streamRequest<AgentStreamEvent>('/agent/chat', { messages, allowWrites }, onEvent, signal)
}

export async function streamRequest<T extends { type: string }>(
  path: string,
  body: unknown,
  onEvent: (event: T) => void,
  signal?: AbortSignal,
): Promise<void> {
  let response: Response
  try {
    response = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: {
        [CLIENT_HEADER]: '1',
        'Accept-Language': getLocale(),
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
      credentials: 'same-origin',
      signal,
    })
  } catch (error) {
    if (signal?.aborted || (error as Error)?.name === 'AbortError') throw error
    throw new ApiError(0, 'offline', t('api.no_network_connection'))
  }

  if (!response.ok) {
    const failure = await response.json().catch((error) => {
      console.warn('[inkstone] database stream error body could not be read', error)
      return null
    })
    throw routeApiError(response.status, failure)
  }
  if (!response.body) {
    throw new DatabaseStreamError('internal', t('development.database.error.no_stream'))
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const emit = (frame: string): void => {
    const data = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (!data) return
    let event: unknown
    try {
      event = JSON.parse(data)
    } catch {
      throw new DatabaseStreamError('invalid_stream', t('development.database.error.invalid_stream'))
    }
    const typed = event as { type?: string; code?: string; message?: string }
    if (typed?.type === 'error') {
      throw new DatabaseStreamError(typed.code ?? 'unknown', typed.message ?? t('development.database.error.stream_failed'))
    }
    onEvent(event as T)
  }

  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      buffer = (buffer + decoder.decode(chunk.value, { stream: true })).replace(/\r\n/g, '\n')
      let boundary = buffer.indexOf('\n\n')
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        emit(frame)
        boundary = buffer.indexOf('\n\n')
      }
    }
    buffer = (buffer + decoder.decode()).replace(/\r\n/g, '\n')
    if (buffer.trim()) emit(buffer)
  } finally {
    void reader.cancel().catch((error) => {
      console.warn('[inkstone] database stream could not be cancelled', error)
    })
  }
}
