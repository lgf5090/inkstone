/** Memo import commit, attachment materialization and parent resolution. */
import { MEMO_ATTACHMENT_MAX_BYTES, MEMO_CONTENT_MAX_BYTES, MEMO_IMPORT_COMMIT_BATCH_SIZE } from '@shared/memos/constants'
import type { MemoImportCommitReport, Memo } from '@shared/memos/types'
import { utf8ByteLength } from '@shared/text-utils'
import type { Env } from '../env'
import { hasAttachmentStorage, readAttachmentObject } from '../attachments'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { MemoAttachmentError, deleteMemoAttachments, saveMemoAttachment } from './attachments'
import { createMemo, patchMemo } from './store/mutations'
import { readArchive } from './memo-import-archive'
import { deleteSessionObjects, emptyImportProgress, importCommitReport, loadActiveSession, parseImportProgress, parsePolicy } from './memo-import-sessions'
import { COMMIT_LEASE_SECONDS, ID_ATTEMPTS, IssueLog, MAX_ATTACHMENT_SAVES_PER_COMMIT, MemoImportError, STATEMENT_CHUNK } from './memo-import-types'
import { chunks, currentAttachmentIds, loadAttachmentRows, loadMemoRows, nowSeconds, recordPath } from './memo-import-values'
import type { AttachmentRowInfo, ImportedAttachment, ImportedMemo, ImportedTarget, MemoRowInfo, PendingImport, PreparedAttachments } from './memo-import-types'
export async function commitMemoImport(
  env: Env,
  userId: string,
  sessionId: string,
  policyInput: unknown,
  onMemo?: (memo: Memo, activity: 'created' | 'updated') => void,
): Promise<MemoImportCommitReport> {
  const policy = parsePolicy(policyInput)
  const notifyMemo = (memo: Memo, activity: 'created' | 'updated'): void => {
    try {
      onMemo?.(memo, activity)
    } catch (error) {
      console.warn('[inkstone] Imported memo webhook dispatch failed:', error)
    }
  }
  const session = await loadActiveSession(env, userId, sessionId)
  const prior = parseImportProgress(session.state_json)
  if (prior && prior.policy !== policy) {
    throw new MemoImportError(400, 'memo_import_invalid', 'The conflict policy cannot change after commit starts')
  }
  if (session.status === 'completed' && prior) return importCommitReport(prior, session.cursor, prior.total, 'completed')

  const now = nowSeconds()
  if (session.status === 'committing' && session.commit_expires_at > now) {
    throw new MemoImportError(409, 'memo_import_conflict', 'Another import commit is still running')
  }
  const claimed = await env.DB.prepare(
    `UPDATE memos_import_sessions
        SET status = 'committing', commit_expires_at = ?1
      WHERE id = ?2 AND user_id = ?3
        AND (status != 'committing' OR commit_expires_at <= ?4)`,
  ).bind(now + COMMIT_LEASE_SECONDS, session.id, userId, now).run()
  if (!claimed.meta.changes) {
    throw new MemoImportError(409, 'memo_import_conflict', 'Another import commit is still running')
  }

  try {
    const archive = await readArchive(env, session)
    const ordered = orderedMemos(archive.memos)
    const archiveByUid = new Map(archive.memos.map((memo) => [memo.uid, memo]))
    const progress = prior ?? emptyImportProgress(policy)
    progress.total = ordered.length
    const warnings = new IssueLog(progress.warnings)
    for (const issue of archive.warnings.snapshot().items) warnings.add(issue)
    const failures = new IssueLog(progress.failures)
    const targets = new Map(Object.entries(progress.targets))
    const spaces = new ImportSpaceResolver(env.DB, userId, progress.spaces)
    let cursor = session.cursor
    let relationOffset = progress.relationOffset
    let pending = progress.pending
    let processed = 0

    while (processed < MEMO_IMPORT_COMMIT_BATCH_SIZE && (pending || cursor < ordered.length)) {
      const memo = pending ? archiveByUid.get(pending.uid) : ordered[cursor]
      if (!memo) throw new Error(`Imported memo ${pending?.uid ?? cursor} disappeared from the archive`)
      const batchIds = [memo.uid]
      if (memo.parent && !archiveByUid.has(memo.parent) && !targets.has(memo.parent)) batchIds.push(memo.parent)
      const memoRows = await loadMemoRows(env.DB, batchIds)
      const externalRows = new Map([...memoRows.entries()].filter(([id]) => !archiveByUid.has(id)))
      const existing = memoRows.get(memo.uid)
      const own = existing?.user_id === userId ? existing : null
      let action: 'create' | 'replace' | 'skip'
      let targetId: string
      if (pending) {
        action = pending.action
        targetId = pending.targetId
      } else if (own) {
        action = policy === 'skip' ? 'skip' : policy === 'replace' ? 'replace' : 'create'
        targetId = action === 'create' ? await newMemoId(env.DB) : own.id
      } else if (existing) {
        action = 'create'
        targetId = await newMemoId(env.DB)
      } else {
        action = 'create'
        targetId = isValidId(memo.uid) ? memo.uid : await newMemoId(env.DB)
      }

      if (action === 'skip' && own) {
        progress.skipped += 1
        targets.set(memo.uid, { id: own.id, state: own.state, parentId: own.parent_id })
        progress.relationModes[memo.uid] = 'append'
        pending = null
        cursor += 1
        processed += 1
        continue
      }

      if (utf8ByteLength(memo.content) > MEMO_CONTENT_MAX_BYTES) {
        progress.failed += 1
        failures.add({
          code: 'content_too_large',
          path: recordPath(memo),
          message: `Memo ${memo.uid} exceeds the ${MEMO_CONTENT_MAX_BYTES} byte content limit`,
        })
        pending = null
        cursor += 1
        processed += 1
        continue
      }

      const parentId = pending?.parentId ?? resolveMemoParent(memo, archiveByUid, targets, externalRows, userId, warnings)
      const spaceId = pending?.spaceId ?? (memo.space ? await spaces.resolve(memo.space) : null)
      const attachmentRows = await loadAttachmentRows(env.DB, memo.attachments.map((attachment) => attachment.uid))
      const prepared = await prepareAttachmentsResumable(
        env,
        userId,
        memo,
        targetId,
        attachmentRows,
        warnings,
        pending,
        MAX_ATTACHMENT_SAVES_PER_COMMIT,
      )
      if (!prepared.complete) {
        pending = {
          uid: memo.uid,
          action: action === 'replace' ? 'replace' : 'create',
          targetId,
          baseRev: pending?.baseRev ?? own?.rev ?? null,
          parentId,
          spaceId,
          attachmentIndex: prepared.nextIndex,
          attachmentIds: prepared.ids,
          createdIds: prepared.createdIds,
        }
        break
      }
      if (prepared.failure) {
        await discardCreatedAttachments(env, userId, prepared.createdIds)
        progress.failed += 1
        failures.add(prepared.failure)
        pending = null
        cursor += 1
        processed += 1
        continue
      }

      try {
        if (action === 'replace' && own) {
          const boundAttachments = await currentAttachmentIds(env.DB, userId, own.id)
          const result = await patchMemo(env.DB, userId, own.id, {
            rev: pending?.baseRev ?? own.rev,
            content: memo.content,
            source: memo.source,
            ...(memo.encrypted ? { encrypted: true, contentCipher: memo.contentCipher, tags: memo.tags } : {}),
            visibility: memo.visibility,
            spaceId,
            pinned: memo.pinned,
            state: memo.state,
            location: memo.location,
            attachmentIds: [...new Set([...boundAttachments, ...prepared.ids])],
            createdAt: memo.createTime,
            updatedAt: memo.updateTime,
          })
          if (result.status !== 'updated') {
            await discardCreatedAttachments(env, userId, prepared.createdIds)
            progress.failed += 1
            failures.add({
              code: result.status === 'conflict' ? 'replace_conflict' : 'replace_missing',
              path: recordPath(memo),
              message: result.status === 'conflict'
                ? `Memo ${memo.uid} changed while it was being replaced`
                : `Memo ${memo.uid} no longer exists`,
            })
            pending = null
            cursor += 1
            processed += 1
            continue
          }
          progress.updated += 1
          notifyMemo(result.memo, 'updated')
          targets.set(memo.uid, { id: own.id, state: memo.state, parentId: own.parent_id })
          progress.relationModes[memo.uid] = 'replace'
        } else {
          const memoRecord = await createMemoWithRetry(env.DB, userId, memo, targetId, parentId, spaceId, prepared.ids)
          let importedMemo = memoRecord
          if (memo.pinned || memo.state === 'archived') {
            const finalized = await patchMemo(env.DB, userId, memoRecord.id, {
              rev: memoRecord.rev,
              pinned: memo.pinned,
              state: memo.state,
              updatedAt: memo.updateTime,
            })
            if (finalized.status === 'updated') importedMemo = finalized.memo
            else {
              warnings.add({
                code: 'state_not_applied',
                path: recordPath(memo),
                message: `Memo ${memo.uid} was imported without its archived or pinned state`,
              })
            }
          }
          progress.created += 1
          notifyMemo(importedMemo, 'created')
          targets.set(memo.uid, { id: memoRecord.id, state: memo.state, parentId })
          progress.relationModes[memo.uid] = 'append'
        }
      } catch (error) {
        await discardCreatedAttachments(env, userId, prepared.createdIds)
        if (error instanceof ApiError && [400, 409, 413, 415].includes(error.status)) {
          progress.failed += 1
          failures.add({ code: action === 'replace' ? 'replace_failed' : 'create_failed', path: recordPath(memo), message: error.message })
        } else {
          throw error
        }
      }
      pending = null
      cursor += 1
      processed += 1
    }

    if (!pending && cursor >= ordered.length) {
      const relationEnd = Math.min(ordered.length, relationOffset + MEMO_IMPORT_COMMIT_BATCH_SIZE)
      const relationMemos = ordered.slice(relationOffset, relationEnd)
      const externalIds = new Set<string>()
      for (const memo of relationMemos) {
        for (const related of memo.relations) {
          if (!archiveByUid.has(related) && !targets.has(related)) externalIds.add(related)
        }
      }
      const externalRows = await loadMemoRows(env.DB, [...externalIds])
      for (const memo of relationMemos) {
        const target = targets.get(memo.uid)
        if (!target) continue
        const resolved: string[] = []
        for (const related of memo.relations) {
          const targetId = targets.get(related)?.id ?? (externalRows.get(related)?.user_id === userId ? externalRows.get(related)?.id : null)
          if (!targetId) {
            warnings.add({
              code: 'relation_missing',
              path: recordPath(memo),
              message: `Related memo ${related} was not imported`,
            })
            continue
          }
          if (targetId === target.id || resolved.includes(targetId)) continue
          resolved.push(targetId)
        }
        await writeRelations(env.DB, target.id, resolved, progress.relationModes[memo.uid] === 'replace')
      }
      relationOffset = relationEnd
    }

    const completed = !pending && cursor >= ordered.length && relationOffset >= ordered.length
    progress.failures = failures.snapshot()
    progress.warnings = warnings.snapshot()
    progress.targets = Object.fromEntries(targets)
    progress.spaces = spaces.snapshot()
    progress.relationOffset = relationOffset
    progress.pending = pending
    await env.DB.prepare(
      `UPDATE memos_import_sessions
          SET status = ?1, cursor = ?2, state_json = ?3, commit_expires_at = 0
        WHERE id = ?4 AND user_id = ?5`,
    ).bind(completed ? 'completed' : 'committing', cursor, JSON.stringify(progress), session.id, userId).run()
    if (completed) await deleteSessionObjects(env, session)
    return importCommitReport(progress, cursor, ordered.length, completed ? 'completed' : 'committing')
  } catch (error) {
    await env.DB.prepare(
      `UPDATE memos_import_sessions SET commit_expires_at = 0 WHERE id = ?1 AND user_id = ?2`,
    ).bind(session.id, userId).run()
    throw error
  }
}

export function resolveMemoParent(
  memo: ImportedMemo,
  archiveByUid: Map<string, ImportedMemo>,
  targets: Map<string, ImportedTarget>,
  externalRows: Map<string, MemoRowInfo>,
  userId: string,
  warnings: IssueLog,
): string | null {
  if (!memo.parent) return null
  const archived = archiveByUid.get(memo.parent)
  if (archived?.parent) {
    warnings.add({
      code: 'parent_not_top_level',
      path: recordPath(memo),
      message: `Parent ${memo.parent} is itself a comment; the memo was imported as a top-level memo`,
    })
    return null
  }
  const target = targets.get(memo.parent)
  if (target) {
    if (target.parentId) {
      warnings.add({
        code: 'parent_not_top_level',
        path: recordPath(memo),
        message: `Parent ${memo.parent} is itself a comment; the memo was imported as a top-level memo`,
      })
      return null
    }
    if (target.state !== 'normal') {
      warnings.add({
        code: 'parent_archived',
        path: recordPath(memo),
        message: `Parent ${memo.parent} is archived; the memo was imported as a top-level memo`,
      })
      return null
    }
    return target.id
  }
  const external = externalRows.get(memo.parent)
  if (external && external.user_id === userId) {
    if (external.parent_id) {
      warnings.add({
        code: 'parent_not_top_level',
        path: recordPath(memo),
        message: `Parent ${memo.parent} is itself a comment; the memo was imported as a top-level memo`,
      })
      return null
    }
    if (external.state !== 'normal') {
      warnings.add({
        code: 'parent_archived',
        path: recordPath(memo),
        message: `Parent ${memo.parent} is archived; the memo was imported as a top-level memo`,
      })
      return null
    }
    return external.id
  }
  warnings.add({
    code: 'parent_missing',
    path: recordPath(memo),
    message: `Parent ${memo.parent} was not imported; the memo was imported as a top-level memo`,
  })
  return null
}

export async function prepareAttachmentsResumable(
  env: Env,
  userId: string,
  memo: ImportedMemo,
  memoId: string,
  existing: Map<string, AttachmentRowInfo>,
  warnings: IssueLog,
  pending: PendingImport | null,
  maxSaves: number,
): Promise<PreparedAttachments & { nextIndex: number; complete: boolean }> {
  const attachmentIds: Array<string | null> = pending
    ? [...pending.attachmentIds]
    : Array.from({ length: memo.attachments.length }, () => null)
  const createdIds = pending ? [...pending.createdIds] : []
  let index = pending?.attachmentIndex ?? 0
  let saves = 0

  for (; index < memo.attachments.length; index += 1) {
    const attachment = memo.attachments[index]!
    if (attachment.external) {
      warnings.add({
        code: 'external_attachment',
        path: recordPath(memo),
        message: `External attachment ${attachment.uid} cannot be imported`,
      })
      continue
    }
    if (!attachment.bytes || !attachment.sha256) {
      return {
        ids: attachmentIds.filter((id): id is string => id !== null),
        createdIds,
        failure: { code: 'attachment_invalid', path: recordPath(memo), message: `Attachment ${attachment.uid} has no bytes` },
        nextIndex: index,
        complete: true,
      }
    }
    if (attachment.bytes.byteLength > MEMO_ATTACHMENT_MAX_BYTES) {
      return {
        ids: attachmentIds.filter((id): id is string => id !== null),
        createdIds,
        failure: {
          code: 'attachment_too_large',
          path: recordPath(memo),
          message: `Attachment ${attachment.uid} exceeds the ${MEMO_ATTACHMENT_MAX_BYTES} byte limit`,
        },
        nextIndex: index,
        complete: true,
      }
    }
    if (attachment.bytes.byteLength !== attachment.size) {
      return {
        ids: attachmentIds.filter((id): id is string => id !== null),
        createdIds,
        failure: {
          code: 'attachment_size_mismatch',
          path: recordPath(memo),
          message: `Attachment ${attachment.uid} does not match its recorded size`,
        },
        nextIndex: index,
        complete: true,
      }
    }
    if (await sha256Hex(attachment.bytes) !== attachment.sha256) {
      return {
        ids: attachmentIds.filter((id): id is string => id !== null),
        createdIds,
        failure: {
          code: 'attachment_digest_mismatch',
          path: recordPath(memo),
          message: `Attachment ${attachment.uid} does not match its recorded SHA-256 digest`,
        },
        nextIndex: index,
        complete: true,
      }
    }
    const reusable = await reusableAttachmentId(env, userId, attachment, memoId, existing)
    if (reusable) {
      attachmentIds[index] = reusable
      continue
    }
    if (saves >= maxSaves) {
      return {
        ids: attachmentIds.filter((id): id is string => id !== null),
        createdIds,
        failure: null,
        nextIndex: index,
        complete: false,
      }
    }
    const id = freshAttachmentId(attachment, existing)
    try {
      const saved = await saveMemoAttachment(env, {
        id,
        userId,
        memoId: null,
        filename: attachment.filename,
        reportedMime: attachment.mime,
        bytes: attachment.bytes,
        thumbnail: null,
        mediaMetadata: null,
        motionGroupId: null,
        motionRole: null,
        createdAt: attachment.createTime,
      })
      attachmentIds[index] = saved.id
      createdIds.push(saved.id)
      saves += 1
    } catch (error) {
      if (error instanceof MemoAttachmentError) {
        if (error.status === 503) throw new MemoImportError(503, 'storage_unavailable', error.message)
        return {
          ids: attachmentIds.filter((id): id is string => id !== null),
          createdIds,
          failure: {
            code: error.code,
            path: recordPath(memo),
            message: `Attachment ${attachment.uid} could not be imported: ${error.message}`,
          },
          nextIndex: index,
          complete: true,
        }
      }
      throw error
    }
  }

  return {
    ids: attachmentIds.filter((id): id is string => id !== null),
    createdIds,
    failure: null,
    nextIndex: index,
    complete: true,
  }
}

export async function reusableAttachmentId(
  env: Env,
  userId: string,
  attachment: ImportedAttachment,
  memoId: string,
  existing: Map<string, AttachmentRowInfo>,
): Promise<string | null> {
  const row = existing.get(attachment.uid)
  if (!row || row.user_id !== userId) return null
  if (row.memo_id !== null && row.memo_id !== memoId) return null
  if (!attachment.bytes || !attachment.sha256 || Number(row.size) !== attachment.bytes.byteLength) return null
  if (!hasAttachmentStorage(env, row.storage)) return null
  try {
    const stored = await readAttachmentObject(env, row.storage, row.storage_key)
    if (!stored || stored.byteLength !== attachment.bytes.byteLength) return null
    return await sha256Hex(stored) === attachment.sha256 ? row.id : null
  } catch (error) {
    console.warn('[inkstone] An existing attachment could not be verified during import:', error)
    return null
  }
}

export function freshAttachmentId(attachment: ImportedAttachment, existing: Map<string, AttachmentRowInfo>): string {
  if (!existing.has(attachment.uid) && isValidId(attachment.uid)) return attachment.uid
  const id = newId()
  return existing.has(id) ? newId() : id
}

export async function discardCreatedAttachments(env: Env, userId: string, ids: readonly string[]): Promise<void> {
  if (!ids.length) return
  try {
    await deleteMemoAttachments(env, userId, ids)
  } catch (error) {
    console.warn('[inkstone] Attachments from a failed import record could not be removed:', error)
  }
}

export async function createMemoWithRetry(
  db: D1Database,
  userId: string,
  memo: ImportedMemo,
  id: string,
  parentId: string | null,
  spaceId: string | null,
  attachmentIds: readonly string[],
): Promise<Memo> {
  let targetId = id
  for (let attempt = 0; attempt < ID_ATTEMPTS; attempt++) {
    try {
      const created = await createMemo(db, userId, {
        id: targetId,
        content: memo.content,
        source: memo.source,
        ...(memo.encrypted ? { encrypted: true, contentCipher: memo.contentCipher, tags: memo.tags } : {}),
        visibility: memo.visibility,
        spaceId,
        parentId,
        location: memo.location,
        attachmentIds,
        createdAt: memo.createTime,
        updatedAt: memo.updateTime,
      })
      return created
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && attempt < ID_ATTEMPTS - 1) {
        targetId = newId()
        continue
      }
      throw error
    }
  }
  throw ApiError.conflict('Could not allocate a memo id. Try again')
}

export async function newMemoId(db: D1Database): Promise<string> {
  for (let attempt = 0; attempt < ID_ATTEMPTS; attempt++) {
    const id = newId()
    const row = await db.prepare('SELECT id FROM memos_items WHERE id = ?1').bind(id).first<{ id: string }>()
    if (!row) return id
  }
  throw ApiError.conflict('Could not allocate a memo id. Try again')
}

export async function writeRelations(
  db: D1Database,
  memoId: string,
  relatedIds: readonly string[],
  replace: boolean,
): Promise<void> {
  const statements: D1PreparedStatement[] = []
  if (replace) {
    statements.push(db.prepare('DELETE FROM memos_relations WHERE memo_id = ?1').bind(memoId))
  }
  const createdAt = nowSeconds()
  for (const relatedId of relatedIds) {
    statements.push(
      db
        .prepare('INSERT OR IGNORE INTO memos_relations (memo_id, related_memo_id, created_at) VALUES (?1, ?2, ?3)')
        .bind(memoId, relatedId, createdAt),
    )
  }
  for (const chunk of chunks(statements, STATEMENT_CHUNK)) await db.batch(chunk)
}

export function orderedMemos(memos: readonly ImportedMemo[]): ImportedMemo[] {
  const byTime = (left: ImportedMemo, right: ImportedMemo): number =>
    left.createTime - right.createTime || left.uid.localeCompare(right.uid)
  return [
    ...memos.filter((memo) => !memo.parent).sort(byTime),
    ...memos.filter((memo) => memo.parent).sort(byTime),
  ]
}

export class ImportSpaceResolver {
  private readonly cache: Map<string, string>

  constructor(
    private readonly db: D1Database,
    private readonly userId: string,
    initial: Record<string, string> = {},
  ) {
    this.cache = new Map(Object.entries(initial))
  }

  snapshot(): Record<string, string> {
    return Object.fromEntries(this.cache)
  }

  async resolve(space: { uid: string; title: string | null }): Promise<string> {
    const cached = this.cache.get(space.uid)
    if (cached) return cached

    const own = await this.db.prepare(
      'SELECT id FROM memos_spaces WHERE id = ?1 AND user_id = ?2',
    )
      .bind(space.uid, this.userId)
      .first<{ id: string }>()
    if (own) {
      this.cache.set(space.uid, own.id)
      return own.id
    }

    const title = (space.title?.trim() || space.uid).slice(0, 120)
    const byTitle = await this.db.prepare(
      `SELECT id FROM memos_spaces
        WHERE user_id = ?1 AND lower(title) = lower(?2)
        ORDER BY created_at ASC, id ASC LIMIT 1`,
    )
      .bind(this.userId, title)
      .first<{ id: string }>()
    if (byTitle) {
      this.cache.set(space.uid, byTitle.id)
      return byTitle.id
    }

    const taken = await this.db.prepare('SELECT id FROM memos_spaces WHERE id = ?1')
      .bind(space.uid)
      .first<{ id: string }>()
    let id = !taken && isValidId(space.uid) ? space.uid : newId()
    const now = nowSeconds()
    for (let attempt = 0; attempt < ID_ATTEMPTS; attempt++) {
      if (attempt > 0) id = newId()
      const { meta } = await this.db.prepare(
        `INSERT OR IGNORE INTO memos_spaces (id, user_id, title, description, icon, created_at, updated_at)
         VALUES (?1, ?2, ?3, '', '', ?4, ?4)`,
      )
        .bind(id, this.userId, title, now)
        .run()
      if (meta.changes) {
        this.cache.set(space.uid, id)
        return id
      }
      const raced = await this.db.prepare(
        'SELECT id FROM memos_spaces WHERE id = ?1 AND user_id = ?2',
      )
        .bind(id, this.userId)
        .first<{ id: string }>()
      if (raced) {
        this.cache.set(space.uid, raced.id)
        return raced.id
      }
    }
    throw ApiError.conflict('Could not allocate a space id. Try again')
  }
}
