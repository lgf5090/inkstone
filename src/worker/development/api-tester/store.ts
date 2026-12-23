import { HISTORY_LIMIT, HISTORY_PINNED_LIMIT, MAX_WORKSPACES } from '@shared/development/api-tester/limits'
import { newApiTesterId } from '@shared/development/api-tester/ids'
import { DEFAULT_WORKSPACE_COLOR } from '@shared/development/api-tester/keywords'
import type { Workspace } from '@shared/development/api-tester/types'
import { ApiError } from '../../lib/errors'

interface WorkspaceRow {
  id: string
  name: string
  color: string
  sort_order: number
  created_at: number
}

interface StateRow {
  data: string
  rev: number
  updated_at: number
}

export interface HistoryRow {
  id: string
  data: string
  ts: number
  pinned: number
}

function toWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
  }
}

export async function listWorkspaces(db: D1Database, userId: string): Promise<Workspace[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, color, sort_order, created_at
         FROM development_apitester_workspaces
        WHERE user_id = ?
        ORDER BY sort_order ASC, created_at ASC`,
    )
    .bind(userId)
    .all<WorkspaceRow>()
  return results.map(toWorkspace)
}

export async function ensureDefaultWorkspace(db: D1Database, userId: string): Promise<Workspace[]> {
  const existing = await listWorkspaces(db, userId)
  if (existing.length > 0) return existing
  const now = Date.now()
  const id = newApiTesterId()
  await db
    .prepare(
      `INSERT INTO development_apitester_workspaces (user_id, id, name, color, sort_order, created_at, updated_at)
       SELECT ?, ?, ?, ?, 0, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM development_apitester_workspaces WHERE user_id = ?)`,
    )
    .bind(userId, id, 'Default workspace', DEFAULT_WORKSPACE_COLOR, now, now, userId)
    .run()
  return listWorkspaces(db, userId)
}

export async function createWorkspace(
  db: D1Database,
  userId: string,
  input: { name: string; color?: string },
): Promise<{ workspace: Workspace; workspaces: Workspace[] }> {
  const now = Date.now()
  const id = newApiTesterId()
  const workspace: Workspace = {
    id,
    name: input.name,
    color: input.color || DEFAULT_WORKSPACE_COLOR,
    sortOrder: 0,
    createdAt: now,
  }
  // One conditional INSERT is the quota decision: reading the count first and inserting after would
  // let two concurrent creates both pass the check and leave the reader over the limit.
  const inserted = await db
    .prepare(
      `INSERT INTO development_apitester_workspaces (user_id, id, name, color, sort_order, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, (SELECT COUNT(*) FROM development_apitester_workspaces WHERE user_id = ?1), ?5, ?5
        WHERE (SELECT COUNT(*) FROM development_apitester_workspaces WHERE user_id = ?1) < ?6`,
    )
    .bind(userId, id, workspace.name, workspace.color, now, MAX_WORKSPACES)
    .run()
  if (!inserted.meta.changes) {
    throw new ApiError(409, 'apitester_workspace_limit', `A workspace limit of ${MAX_WORKSPACES} is in force`)
  }
  const existing = await listWorkspaces(db, userId)
  return { workspace: existing.find((entry) => entry.id === id) ?? workspace, workspaces: existing }
}

export async function updateWorkspace(
  db: D1Database,
  userId: string,
  id: string,
  patch: { name?: string; color?: string },
): Promise<Workspace[]> {
  const sets: string[] = []
  const values: unknown[] = []
  if (patch.name !== undefined) {
    sets.push('name = ?')
    values.push(patch.name)
  }
  if (patch.color !== undefined) {
    sets.push('color = ?')
    values.push(patch.color)
  }
  if (sets.length > 0) {
    values.push(Date.now(), userId, id)
    const result = await db
      .prepare(
        `UPDATE development_apitester_workspaces SET ${sets.join(', ')}, updated_at = ?
          WHERE user_id = ? AND id = ?`,
      )
      .bind(...values)
      .run()
    if (!result.meta.changes) throw ApiError.notFound('Workspace not found')
  }
  return listWorkspaces(db, userId)
}

export async function deleteWorkspace(db: D1Database, userId: string, id: string): Promise<Workspace[]> {
  // The guard is part of the DELETE: two concurrent deletes of the last two workspaces would both
  // pass a read-then-delete check and leave the reader with none.
  const result = await db
    .prepare(
      `DELETE FROM development_apitester_workspaces
        WHERE user_id = ?1 AND id = ?2
          AND (SELECT COUNT(*) FROM development_apitester_workspaces WHERE user_id = ?1) > 1`,
    )
    .bind(userId, id)
    .run()
  if (!result.meta.changes) {
    const existing = await listWorkspaces(db, userId)
    if (!existing.some((workspace) => workspace.id === id)) throw ApiError.notFound('Workspace not found')
    throw new ApiError(400, 'apitester_last_workspace', 'The last workspace cannot be removed')
  }
  await db.batch([
    db.prepare('DELETE FROM development_apitester_state WHERE user_id = ? AND workspace_id = ?').bind(userId, id),
    db.prepare('DELETE FROM development_apitester_history WHERE user_id = ? AND workspace_id = ?').bind(userId, id),
    db.prepare('DELETE FROM development_apitester_mocks WHERE workspace_id = ?').bind(id),
    db.prepare('DELETE FROM development_apitester_mock_tokens WHERE workspace_id = ?').bind(id),
  ])
  return listWorkspaces(db, userId)
}

export async function findWorkspace(db: D1Database, userId: string, id: string): Promise<Workspace | null> {
  const row = await db
    .prepare(
      `SELECT id, name, color, sort_order, created_at
         FROM development_apitester_workspaces
        WHERE user_id = ? AND id = ?`,
    )
    .bind(userId, id)
    .first<WorkspaceRow>()
  return row ? toWorkspace(row) : null
}

export async function assertWorkspace(db: D1Database, userId: string, id: string): Promise<void> {
  const workspace = await findWorkspace(db, userId, id)
  if (!workspace) throw ApiError.notFound('Workspace not found')
}

export async function getStateRow(db: D1Database, userId: string, workspaceId: string): Promise<StateRow | null> {
  return db
    .prepare(
      `SELECT data, rev, updated_at
         FROM development_apitester_state
        WHERE user_id = ? AND workspace_id = ?`,
    )
    .bind(userId, workspaceId)
    .first<StateRow>()
}

export interface SaveStateResult {
  rev: number
}

export async function saveState(
  db: D1Database,
  userId: string,
  workspaceId: string,
  ciphertext: string,
  baseRev: number,
): Promise<SaveStateResult> {
  const now = Date.now()
  if (baseRev === 0) {
    const result = await db
      .prepare(
        `INSERT INTO development_apitester_state (user_id, workspace_id, data, rev, updated_at)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(user_id, workspace_id) DO NOTHING`,
      )
      .bind(userId, workspaceId, ciphertext, now)
      .run()
    if (result.meta.changes) return { rev: 1 }
    const current = await getStateRow(db, userId, workspaceId)
    throw new ApiError(409, 'apitester_state_conflict', 'The workspace was saved elsewhere', { rev: current?.rev ?? 0 })
  }
  const result = await db
    .prepare(
      `UPDATE development_apitester_state
          SET data = ?, rev = rev + 1, updated_at = ?
        WHERE user_id = ? AND workspace_id = ? AND rev = ?`,
    )
    .bind(ciphertext, now, userId, workspaceId, baseRev)
    .run()
  if (result.meta.changes) return { rev: baseRev + 1 }
  const current = await getStateRow(db, userId, workspaceId)
  if (!current) throw ApiError.notFound('Saved workspace not found')
  throw new ApiError(409, 'apitester_state_conflict', 'The workspace was saved elsewhere', { rev: current.rev })
}

export async function listHistoryRows(
  db: D1Database,
  userId: string,
  workspaceId: string,
  limit = HISTORY_LIMIT,
): Promise<HistoryRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, data, ts, pinned
         FROM development_apitester_history
        WHERE user_id = ? AND workspace_id = ?
        ORDER BY pinned DESC, ts DESC
        LIMIT ?`,
    )
    .bind(userId, workspaceId, limit + HISTORY_PINNED_LIMIT)
    .all<HistoryRow>()
  return results
}

export async function insertHistory(
  db: D1Database,
  userId: string,
  workspaceId: string,
  entry: { id: string; ts: number; ciphertext: string },
): Promise<void> {
  const upsert = await db
    .prepare(
      `INSERT INTO development_apitester_history (id, user_id, workspace_id, data, ts)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, id) DO UPDATE SET data = excluded.data, ts = excluded.ts
        WHERE development_apitester_history.workspace_id = excluded.workspace_id`,
    )
    .bind(entry.id, userId, workspaceId, entry.ciphertext, entry.ts)
    .run()
  // The `WHERE` on the conflict branch makes a row that already belongs to another workspace a
  // silent no-op. Without this check the reader is told the entry was stored when nothing was.
  if (!upsert.meta.changes) {
    throw new ApiError(409, 'apitester_history_conflict', 'That history entry belongs to another workspace')
  }
  await db
    .prepare(
      `DELETE FROM development_apitester_history
        WHERE user_id = ? AND workspace_id = ? AND pinned = 0
          AND id NOT IN (
            SELECT id FROM development_apitester_history
             WHERE user_id = ? AND workspace_id = ? AND pinned = 0
             ORDER BY ts DESC
             LIMIT ${HISTORY_LIMIT}
          )`,
    )
    .bind(userId, workspaceId, userId, workspaceId)
    .run()
}

export async function deleteHistoryEntry(
  db: D1Database,
  userId: string,
  workspaceId: string,
  id: string,
): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM development_apitester_history WHERE user_id = ? AND workspace_id = ? AND id = ?')
    .bind(userId, workspaceId, id)
    .run()
  return result.meta.changes > 0
}

export type HistoryPinResult = 'ok' | 'not_found' | 'limit'

/** Pins or unpins one entry; pinned entries do not count toward the rolling limit but stay capped. */
export async function setHistoryPinned(
  db: D1Database,
  userId: string,
  workspaceId: string,
  id: string,
  pinned: boolean,
): Promise<HistoryPinResult> {
  const row = await db
    .prepare(
      'SELECT pinned FROM development_apitester_history WHERE user_id = ? AND workspace_id = ? AND id = ?',
    )
    .bind(userId, workspaceId, id)
    .first<{ pinned: number }>()
  if (!row) return 'not_found'
  if (pinned && !row.pinned) {
    const existing = await db
      .prepare(
        'SELECT COUNT(*) AS count FROM development_apitester_history WHERE user_id = ? AND workspace_id = ? AND pinned = 1',
      )
      .bind(userId, workspaceId)
      .first<{ count: number }>()
    if (Number(existing?.count ?? 0) >= HISTORY_PINNED_LIMIT) return 'limit'
  }
  await db
    .prepare(
      'UPDATE development_apitester_history SET pinned = ? WHERE user_id = ? AND workspace_id = ? AND id = ?',
    )
    .bind(pinned ? 1 : 0, userId, workspaceId, id)
    .run()
  return 'ok'
}

export async function clearHistory(db: D1Database, userId: string, workspaceId: string): Promise<void> {
  await db
    .prepare('DELETE FROM development_apitester_history WHERE user_id = ? AND workspace_id = ?')
    .bind(userId, workspaceId)
    .run()
}
