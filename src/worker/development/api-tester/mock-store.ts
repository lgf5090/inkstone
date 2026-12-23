import { MAX_MOCKS_PER_WORKSPACE } from '@shared/development/api-tester/limits'
import { newApiTesterId } from '@shared/development/api-tester/ids'
import type { MockHeader, MockRoute, MockRouteInput, MockWorkspace } from '@shared/development/api-tester/types'
import { ApiError } from '../../lib/errors'

interface MockRouteRow {
  id: string
  name: string
  method: string
  path: string
  status: number
  delay_ms: number
  headers: string
  body: string
  enabled: number
  created_at: number
  updated_at: number
}

function parseHeaders(raw: string): MockHeader[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((entry): entry is MockHeader => Boolean(entry) && typeof entry === 'object' && typeof (entry as MockHeader).key === 'string')
      .map((entry) => ({ key: entry.key, value: typeof entry.value === 'string' ? entry.value : '' }))
  } catch {
    return []
  }
}

function toRoute(row: MockRouteRow): MockRoute {
  return {
    id: row.id,
    name: row.name,
    method: row.method as MockRoute['method'],
    path: row.path,
    status: row.status,
    delayMs: row.delay_ms,
    headers: parseHeaders(row.headers),
    body: row.body,
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function ensureMockToken(db: D1Database, workspaceId: string): Promise<string> {
  const existing = await db
    .prepare('SELECT token FROM development_apitester_mock_tokens WHERE workspace_id = ?')
    .bind(workspaceId)
    .first<{ token: string }>()
  if (existing?.token) return existing.token
  const token = newApiTesterId()
  await db
    .prepare(
      `INSERT INTO development_apitester_mock_tokens (workspace_id, token, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(workspace_id) DO NOTHING`,
    )
    .bind(workspaceId, token, Date.now())
    .run()
  const row = await db
    .prepare('SELECT token FROM development_apitester_mock_tokens WHERE workspace_id = ?')
    .bind(workspaceId)
    .first<{ token: string }>()
  if (!row?.token) throw new ApiError(500, 'internal', 'Mock token could not be created')
  return row.token
}

export async function findMockWorkspaceByToken(db: D1Database, workspaceId: string, token: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT workspace_id FROM development_apitester_mock_tokens WHERE workspace_id = ? AND token = ?')
    .bind(workspaceId, token)
    .first<{ workspace_id: string }>()
  return row ? row.workspace_id : null
}

export async function listMockRoutes(db: D1Database, workspaceId: string): Promise<MockRoute[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, method, path, status, delay_ms, headers, body, enabled, created_at, updated_at
         FROM development_apitester_mocks
        WHERE workspace_id = ?
        ORDER BY created_at ASC`,
    )
    .bind(workspaceId)
    .all<MockRouteRow>()
  return results.map(toRoute)
}

export async function listMockWorkspace(db: D1Database, workspaceId: string): Promise<MockWorkspace> {
  const token = await ensureMockToken(db, workspaceId)
  return { token, routes: await listMockRoutes(db, workspaceId) }
}

export async function createMockRoute(db: D1Database, input: MockRouteInput): Promise<MockRoute[]> {
  const now = Date.now()
  const id = newApiTesterId()
  const inserted = await db
    .prepare(
      `INSERT INTO development_apitester_mocks
         (id, workspace_id, name, method, path, status, delay_ms, headers, body, enabled, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11
        WHERE (SELECT COUNT(*) FROM development_apitester_mocks WHERE workspace_id = ?2) < ?12`,
    )
    .bind(
      id,
      input.workspaceId,
      input.name,
      input.method,
      input.path,
      input.status,
      input.delayMs,
      JSON.stringify(input.headers),
      input.body,
      input.enabled ? 1 : 0,
      now,
      MAX_MOCKS_PER_WORKSPACE,
    )
    .run()
  if (!inserted.meta.changes) {
    throw new ApiError(409, 'apitester_mock_limit', `A mock route limit of ${MAX_MOCKS_PER_WORKSPACE} is in force`)
  }
  return listMockRoutes(db, input.workspaceId)
}

export async function updateMockRoute(
  db: D1Database,
  workspaceId: string,
  id: string,
  input: Omit<MockRouteInput, 'workspaceId'>,
): Promise<MockRoute[]> {
  const result = await db
    .prepare(
      `UPDATE development_apitester_mocks
          SET name = ?, method = ?, path = ?, status = ?, delay_ms = ?, headers = ?, body = ?, enabled = ?, updated_at = ?
        WHERE workspace_id = ? AND id = ?`,
    )
    .bind(
      input.name,
      input.method,
      input.path,
      input.status,
      input.delayMs,
      JSON.stringify(input.headers),
      input.body,
      input.enabled ? 1 : 0,
      Date.now(),
      workspaceId,
      id,
    )
    .run()
  if (!result.meta.changes) throw ApiError.notFound('Mock route not found')
  return listMockRoutes(db, workspaceId)
}

export async function deleteMockRoute(db: D1Database, workspaceId: string, id: string): Promise<MockRoute[]> {
  const result = await db
    .prepare('DELETE FROM development_apitester_mocks WHERE workspace_id = ? AND id = ?')
    .bind(workspaceId, id)
    .run()
  if (!result.meta.changes) throw ApiError.notFound('Mock route not found')
  return listMockRoutes(db, workspaceId)
}