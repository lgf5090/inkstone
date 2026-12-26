/** MCP backup runs and share link helpers. */
import { sharePasscodeProblem } from '@shared/share-passcode'
import type { BackupRun } from '@shared/types'
import { runBackup } from '../backup/engine'
import { ApiError } from '../lib/errors'
import { newSlug } from '../lib/id'
import { hashPassword } from '../lib/password'
import { runIdempotent } from './operations'
import { loadShare, parseArray, requireOwnedNote, shareResult } from './mcp-library-support'
import type { LibraryContext } from './mcp-library-types'
export async function listMcpBackupRuns(db: D1Database, userId: string, limit = 10) {
  const { results } = await db.prepare(
    `SELECT id, trigger, status, started_at, finished_at, note_count, file_count, bytes, detail
       FROM backup_runs WHERE user_id = ?1 ORDER BY started_at DESC LIMIT ?2`,
  ).bind(userId, Math.max(1, Math.min(20, limit))).all<{
    id: string
    trigger: 'manual' | 'cron'
    status: BackupRun['status']
    started_at: number
    finished_at: number | null
    note_count: number
    file_count: number
    bytes: number
    detail: string
  }>()
  return {
    runs: results.map((row) => ({
      id: row.id,
      trigger: row.trigger,
      status: row.status,
      started_at: new Date(row.started_at).toISOString(),
      finished_at: row.finished_at ? new Date(row.finished_at).toISOString() : null,
      note_count: row.note_count,
      file_count: row.file_count,
      bytes: row.bytes,
      results: parseArray(row.detail),
    })),
  }
}

export function runMcpBackup(
  context: LibraryContext,
  operationId: string,
  targetIds?: string[],
) {
  return runIdempotent({
    db: context.env.DB,
    userId: context.userId,
    operationId,
    tool: 'run_backup',
    request: { targetIds },
    execute: () => runBackup(context.env, context.userId, { trigger: 'manual', targetIds }),
  })
}

export async function getMcpShare(db: D1Database, userId: string, origin: string, noteId: string) {
  await requireOwnedNote(db, userId, noteId)
  const row = await loadShare(db, userId, noteId)
  return { share: row ? shareResult(row, origin) : null }
}

export async function createMcpShare(
  context: LibraryContext,
  input: {
    operationId: string
    noteId: string
    password?: string | null
    expiresIn?: number | null
  },
) {
  await requireOwnedNote(context.env.DB, context.userId, input.noteId)
  const passcodeProblem = sharePasscodeProblem(input.password)
  if (passcodeProblem) throw ApiError.badRequest(passcodeProblem)
  return runIdempotent({
    db: context.env.DB,
    userId: context.userId,
    operationId: input.operationId,
    tool: 'create_note_share',
    noteId: input.noteId,
    request: input,
    execute: async () => {
      const expiresAt = typeof input.expiresIn === 'number' && input.expiresIn > 0
        ? Date.now() + Math.min(input.expiresIn, 365 * 24 * 60 * 60 * 1000)
        : null
      const replacePassword = input.password === null || typeof input.password === 'string'
      const passwordHash = typeof input.password === 'string' && input.password
        ? await hashPassword(input.password)
        : null
      const written = await context.env.DB.prepare(
        `INSERT INTO shares (slug, note_id, user_id, password_hash, expires_at, views, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)
         ON CONFLICT(note_id) DO UPDATE SET
           password_hash = CASE WHEN ?7 = 1 THEN excluded.password_hash ELSE shares.password_hash END,
           expires_at = CASE WHEN ?8 = 1 THEN excluded.expires_at ELSE shares.expires_at END
         WHERE shares.user_id = excluded.user_id`,
      ).bind(
        newSlug(),
        input.noteId,
        context.userId,
        passwordHash,
        expiresAt,
        Date.now(),
        replacePassword ? 1 : 0,
        input.expiresIn !== undefined ? 1 : 0,
      ).run()
      if (!written.meta.changes) throw ApiError.conflict('Share state changed')
      return { share: shareResult((await loadShare(context.env.DB, context.userId, input.noteId))!, context.origin) }
    },
  })
}

export async function revokeMcpShare(
  context: LibraryContext,
  input: { operationId: string; noteId: string },
) {
  return runIdempotent({
    db: context.env.DB,
    userId: context.userId,
    operationId: input.operationId,
    tool: 'revoke_note_share',
    noteId: input.noteId,
    request: input,
    recover: async () => {
      const row = await loadShare(context.env.DB, context.userId, input.noteId)
      return row ? null : { ok: true, note_id: input.noteId }
    },
    execute: async () => {
      await context.env.DB.prepare(`DELETE FROM shares WHERE note_id = ?1 AND user_id = ?2`)
        .bind(input.noteId, context.userId).run()
      return { ok: true, note_id: input.noteId }
    },
  })
}
