import type { Context } from 'hono'
import {
  attachmentCleanupTarget,
  deleteAttachmentObjects,
  type AttachmentObjectStorage,
} from '../attachments'
import type { AppBindings, Env } from '../env'
import type { MemoAttachmentObjectRef } from './store'

const OBJECT_DELETE_BATCH = 500
const CLEANUP_QUEUE_BATCH = 100

async function queueFailedObjects(
  env: Env,
  userId: string,
  storage: AttachmentObjectStorage,
  keys: readonly string[],
): Promise<void> {
  for (let offset = 0; offset < keys.length; offset += CLEANUP_QUEUE_BATCH) {
    const chunk = keys.slice(offset, offset + CLEANUP_QUEUE_BATCH)
    try {
      await env.DB.batch(chunk.map((key) =>
        env.DB.prepare(
          `INSERT OR IGNORE INTO attachment_cleanup (object_key, user_id, created_at)
           VALUES (?1, ?2, ?3)`,
        ).bind(attachmentCleanupTarget(storage, key), userId, Date.now()),
      ))
    } catch (error) {
      console.warn('[inkstone] Memo attachment cleanup could not be queued:', error)
    }
  }
}

export async function deleteMemoObjects(
  env: Env,
  refs: readonly MemoAttachmentObjectRef[],
  userId: string,
): Promise<void> {
  const grouped = new Map<AttachmentObjectStorage, string[]>()
  for (const ref of refs) {
    const keys = grouped.get(ref.storage)
    if (keys) keys.push(ref.key)
    else grouped.set(ref.storage, [ref.key])
  }
  for (const [storage, keys] of grouped) {
    for (let offset = 0; offset < keys.length; offset += OBJECT_DELETE_BATCH) {
      const chunk = keys.slice(offset, offset + OBJECT_DELETE_BATCH)
      try {
        await deleteAttachmentObjects(env, storage, chunk)
      } catch (error) {
        await queueFailedObjects(env, userId, storage, chunk)
        console.warn('[inkstone] Memo attachment objects could not be deleted:', error)
      }
    }
  }
}

export function scheduleMemoObjectCleanup(
  c: Context<AppBindings>,
  refs: readonly MemoAttachmentObjectRef[],
): void {
  const cleanup = deleteMemoObjects(c.env, refs, c.get('userId'))
  try {
    c.executionCtx.waitUntil(cleanup)
  } catch (error) {
    console.warn('[inkstone] Memo attachment cleanup has no execution context:', error)
    void cleanup
  }
}
