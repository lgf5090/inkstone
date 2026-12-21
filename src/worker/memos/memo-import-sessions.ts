/** Memo import session creation, chunk upload and lifecycle cleanup. */
import { MEMO_IMPORT_CHUNK_BYTES, MEMO_IMPORT_MAX_ACTIVE_SESSIONS, MEMO_IMPORT_MAX_STAGED_BYTES } from '@shared/memos/constants'
import type { MemoImportConflictPolicy, MemoImportCommitReport, MemoImportPlan, MemoImportSession } from '@shared/memos/types'
import type { Env } from '../env'
import { deleteAttachmentObjects, putAttachmentObject, selectAttachmentStorage } from '../attachments'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { readArchive } from './memo-import-archive'
import { ARCHIVE_MAX_BYTES, IMPORT_SESSION_COLUMNS, IssueLog, MemoImportError, SESSION_ID_ATTEMPTS, SESSION_TTL_SECONDS } from './memo-import-types'
import { loadMemoRows, nowSeconds, stagedPartKey, stagingKey, unixSeconds } from './memo-import-values'
import type { ImportProgressState, ImportSessionRow } from './memo-import-types'
export async function createMemoImportSession(
  env: Env,
  userId: string,
  input: { filename?: unknown; totalSize?: unknown },
): Promise<MemoImportSession> {
  const filename = typeof input.filename === 'string' ? input.filename.trim() : ''
  if (!filename || filename.length > 255 || /[\u0000-\u001f]/.test(filename)) {
    throw new MemoImportError(400, 'memo_import_invalid', 'filename must be a non-empty string of at most 255 characters')
  }
  const totalSize = input.totalSize
  if (typeof totalSize !== 'number' || !Number.isSafeInteger(totalSize) || totalSize <= 0) {
    throw new MemoImportError(400, 'memo_import_invalid', 'totalSize must be a positive integer')
  }
  if (totalSize > ARCHIVE_MAX_BYTES) {
    throw new MemoImportError(
      413,
      'memo_import_too_large',
      `The archive exceeds the ${ARCHIVE_MAX_BYTES} byte limit`,
    )
  }
  if (!selectAttachmentStorage(env)) {
    throw new MemoImportError(
      503,
      'storage_unavailable',
      'Attachment storage is not configured. Bind R2 or Workers KV before importing.',
    )
  }

  const now = nowSeconds()
  await purgeExpiredSessions(env, userId, now)

  for (let attempt = 0; attempt < SESSION_ID_ATTEMPTS; attempt++) {
    const id = newId()
    const storageKey = stagingKey(userId, id)
    const expiresAt = now + SESSION_TTL_SECONDS
    const { meta } = await env.DB.prepare(
      `INSERT OR IGNORE INTO memos_import_sessions (
         id, user_id, filename, total_size, received, storage_key, created_at, expires_at
       )
       SELECT ?1, ?2, ?3, ?4, 0, ?5, ?6, ?7
        WHERE (SELECT COUNT(*) FROM memos_import_sessions WHERE user_id = ?2 AND expires_at > ?6 AND status <> 'completed') < ?8
          AND (SELECT COALESCE(SUM(total_size), 0) FROM memos_import_sessions WHERE user_id = ?2 AND expires_at > ?6 AND status <> 'completed') + ?4 <= ?9`,
    )
      .bind(
        id,
        userId,
        filename,
        totalSize,
        storageKey,
        now,
        expiresAt,
        MEMO_IMPORT_MAX_ACTIVE_SESSIONS,
        MEMO_IMPORT_MAX_STAGED_BYTES,
      )
      .run()
    if (meta.changes) {
      return { id, filename, totalSize, received: 0, chunkSize: MEMO_IMPORT_CHUNK_BYTES, expiresAt }
    }
  }
  const usage = await env.DB.prepare(
    `SELECT COUNT(*) AS active, COALESCE(SUM(total_size), 0) AS staged
       FROM memos_import_sessions WHERE user_id = ?1 AND expires_at > ?2 AND status <> 'completed'`,
  ).bind(userId, now).first<{ active: number; staged: number }>()
  if (Number(usage?.active ?? 0) >= MEMO_IMPORT_MAX_ACTIVE_SESSIONS
    || Number(usage?.staged ?? 0) + totalSize > MEMO_IMPORT_MAX_STAGED_BYTES) {
    throw new MemoImportError(409, 'memo_import_conflict', 'The account has too many active import sessions or too much staged data')
  }
  throw ApiError.conflict('Could not create an import session. Try again')
}

export async function appendMemoImportChunk(
  env: Env,
  userId: string,
  sessionId: string,
  offset: number,
  bytes: Uint8Array,
): Promise<{ received: number }> {
  const session = await loadActiveSession(env, userId, sessionId)
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new MemoImportError(400, 'memo_import_invalid', 'The chunk offset must be a non-negative integer')
  }
  if (bytes.byteLength === 0) {
    throw new MemoImportError(400, 'memo_import_invalid', 'The chunk must not be empty')
  }
  if (bytes.byteLength > MEMO_IMPORT_CHUNK_BYTES) {
    throw new MemoImportError(
      413,
      'memo_import_too_large',
      `Each chunk must be at most ${MEMO_IMPORT_CHUNK_BYTES} bytes`,
    )
  }

  const received = Number(session.received)
  const totalSize = Number(session.total_size)
  const end = offset + bytes.byteLength
  if (offset < received && end <= received) return { received }
  if (offset !== received) {
    throw new MemoImportError(
      409,
      'memo_import_conflict',
      `The upload offset ${offset} does not match the expected offset ${received}`,
      { expectedOffset: received, received },
    )
  }
  if (end > totalSize) {
    throw new MemoImportError(
      413,
      'memo_import_too_large',
      'The chunk extends past the declared archive size',
    )
  }
  if (end < totalSize && bytes.byteLength !== MEMO_IMPORT_CHUNK_BYTES) {
    throw new MemoImportError(
      400,
      'memo_import_invalid',
      `Every chunk except the last must be ${MEMO_IMPORT_CHUNK_BYTES} bytes`,
    )
  }

  const storage = selectAttachmentStorage(env)
  if (!storage) {
    throw new MemoImportError(
      503,
      'storage_unavailable',
      'Attachment storage is not configured. Bind R2 or Workers KV before importing.',
    )
  }
  await putAttachmentObject(env, storage, stagedPartKey(session.storage_key, offset), bytes, {
    userId,
    objectId: session.id,
    kind: 'import',
    filename: session.filename,
    mime: 'application/zip',
    sha256: await sha256Hex(bytes),
  })

  const expiresAt = nowSeconds() + SESSION_TTL_SECONDS
  const { meta } = await env.DB.prepare(
    `UPDATE memos_import_sessions
        SET received = ?1, expires_at = ?2
      WHERE id = ?3 AND user_id = ?4 AND received = ?5`,
  )
    .bind(end, expiresAt, session.id, userId, offset)
    .run()
  if (meta.changes) return { received: end }

  const latest = await env.DB.prepare(
    'SELECT received FROM memos_import_sessions WHERE id = ?1 AND user_id = ?2',
  )
    .bind(session.id, userId)
    .first<{ received: number }>()
  if (!latest) throw ApiError.notFound('Import session not found or expired')
  if (Number(latest.received) === end) return { received: end }
  throw new MemoImportError(
    409,
    'memo_import_conflict',
    'The upload offset changed while the chunk was stored',
    { expectedOffset: Number(latest.received), received: Number(latest.received) },
  )
}

export async function buildMemoImportPlan(
  env: Env,
  userId: string,
  sessionId: string,
): Promise<MemoImportPlan> {
  const session = await loadActiveSession(env, userId, sessionId)
  const archive = await readArchive(env, session)
  const memoRows = await loadMemoRows(env.DB, archive.memos.map((memo) => memo.uid))

  let newCount = 0
  let existingCount = 0
  let renamedCount = 0
  for (const memo of archive.memos) {
    const row = memoRows.get(memo.uid)
    if (!row) newCount += 1
    else if (row.user_id === userId) existingCount += 1
    else renamedCount += 1
  }

  return {
    exporter: archive.manifest.scope.user.username,
    exportTime: unixSeconds(archive.manifest.exportTime),
    memoCount: archive.memos.length,
    attachmentCount: archive.attachmentCount,
    newCount,
    renamedCount,
    existingCount,
    warnings: archive.warnings.finish(),
  }
}

export function emptyImportProgress(policy: MemoImportConflictPolicy): ImportProgressState {
  return {
    created: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    failures: { items: [], dropped: 0 },
    warnings: { items: [], dropped: 0 },
    targets: {},
    relationModes: {},
    spaces: {},
    relationOffset: 0,
    total: 0,
    policy,
    pending: null,
  }
}

export function parseImportProgress(value: string): ImportProgressState | null {
  try {
    const parsed = JSON.parse(value) as Partial<ImportProgressState>
    if (!parsed || typeof parsed !== 'object' || !['skip', 'replace', 'duplicate'].includes(parsed.policy ?? '')) return null
    return {
      ...emptyImportProgress(parsed.policy!),
      ...parsed,
      failures: parsed.failures ?? { items: [], dropped: 0 },
      warnings: parsed.warnings ?? { items: [], dropped: 0 },
      targets: parsed.targets ?? {},
      relationModes: parsed.relationModes ?? {},
      spaces: parsed.spaces ?? {},
      pending: parsed.pending ?? null,
    }
  } catch {
    return null
  }
}

export function importCommitReport(
  progress: ImportProgressState,
  cursor: number,
  total: number,
  status: 'committing' | 'completed',
): MemoImportCommitReport {
  const failures = new IssueLog(progress.failures)
  const warnings = new IssueLog(progress.warnings)
  return {
    created: progress.created,
    updated: progress.updated,
    skipped: progress.skipped,
    failed: progress.failed,
    failures: failures.finish(),
    warnings: warnings.finish(),
    status,
    cursor,
    total,
  }
}

export async function cancelMemoImportSession(
  env: Env,
  userId: string,
  sessionId: string,
): Promise<void> {
  if (!isValidId(sessionId)) throw ApiError.notFound('Import session not found')
  const session = await env.DB.prepare(
    `SELECT ${IMPORT_SESSION_COLUMNS}
       FROM memos_import_sessions
      WHERE id = ?1 AND user_id = ?2`,
  )
    .bind(sessionId, userId)
    .first<ImportSessionRow>()
  if (!session) throw ApiError.notFound('Import session not found')
  await removeSession(env, session)
}

export function parsePolicy(value: unknown): MemoImportConflictPolicy {
  if (value === undefined || value === null) return 'skip'
  if (value === 'skip' || value === 'replace' || value === 'duplicate') return value
  throw new MemoImportError(400, 'memo_import_invalid', 'conflictPolicy must be skip, replace, or duplicate')
}

export async function loadActiveSession(
  env: Env,
  userId: string,
  sessionId: string,
): Promise<ImportSessionRow> {
  if (!isValidId(sessionId)) throw ApiError.notFound('Import session not found or expired')
  const session = await env.DB.prepare(
    `SELECT ${IMPORT_SESSION_COLUMNS}
       FROM memos_import_sessions
      WHERE id = ?1 AND user_id = ?2`,
  )
    .bind(sessionId, userId)
    .first<ImportSessionRow>()
  if (!session) throw ApiError.notFound('Import session not found or expired')
  if (Number(session.expires_at) <= nowSeconds()) {
    try {
      await removeSession(env, session)
    } catch (error) {
      console.warn('[inkstone] An expired import session could not be cleaned up:', error)
    }
    throw ApiError.notFound('Import session not found or expired')
  }
  return session
}

export async function pruneExpiredMemoImportSessions(env: Env, now: number, limit = 20): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT ${IMPORT_SESSION_COLUMNS} FROM memos_import_sessions
      WHERE expires_at <= ?1 ORDER BY expires_at ASC, id ASC LIMIT ?2`,
  )
    .bind(now, Math.max(1, Math.min(100, limit)))
    .all<ImportSessionRow>()
  for (const session of results) {
    const { meta } = await env.DB.prepare('DELETE FROM memos_import_sessions WHERE id = ?1 AND user_id = ?2')
      .bind(session.id, session.user_id)
      .run()
    if (!meta.changes) continue
    try {
      await deleteSessionObjects(env, session)
    } catch (error) {
      console.warn('[inkstone] Expired import staging could not be removed:', error)
    }
  }
  return results.length
}

export async function purgeExpiredSessions(env: Env, userId: string, now: number): Promise<void> {
  const { results } = await env.DB.prepare(
    `DELETE FROM memos_import_sessions
      WHERE user_id = ?1 AND expires_at <= ?2
      RETURNING ${IMPORT_SESSION_COLUMNS}`,
  )
    .bind(userId, now)
    .all<ImportSessionRow>()
  for (const session of results) {
    try {
      await deleteSessionObjects(env, session)
    } catch (error) {
      console.warn('[inkstone] Expired import staging could not be removed:', error)
    }
  }
}

export async function removeSession(env: Env, session: ImportSessionRow): Promise<void> {
  await env.DB.prepare('DELETE FROM memos_import_sessions WHERE id = ?1 AND user_id = ?2')
    .bind(session.id, session.user_id)
    .run()
  await deleteSessionObjects(env, session)
}

export async function deleteSessionObjects(env: Env, session: ImportSessionRow): Promise<void> {
  const storage = selectAttachmentStorage(env)
  if (!storage) return
  const keys: string[] = []
  for (let offset = 0; offset <= Number(session.received); offset += MEMO_IMPORT_CHUNK_BYTES) {
    keys.push(stagedPartKey(session.storage_key, offset))
  }
  await deleteAttachmentObjects(env, storage, keys)
}

