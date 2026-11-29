import type { MemoBatchAction, MemoBatchResult } from '@shared/memos/types'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { spaceBelongsToUser } from './space-access'
import { trashMemo } from './store/deletion'
import { parseNullableId, parseTagList } from './store/fields'
import { readMemo } from './store/hydrate'
import { patchMemo, restoreMemo } from './store/mutations'

export interface MemoBatchInput {
  ids?: unknown
  action?: unknown
  spaceId?: unknown
  tag?: unknown
}

const BATCH_ACTIONS = ['archive', 'restore', 'trash', 'move', 'tag'] as const

export async function runMemoBatch(
  db: D1Database,
  userId: string,
  input: MemoBatchInput,
): Promise<MemoBatchResult> {
  if (!Array.isArray(input.ids) || input.ids.length === 0 || input.ids.length > 100) {
    throw ApiError.badRequest('ids must contain between 1 and 100 memo ids')
  }
  const ids: string[] = []
  for (const value of input.ids) {
    if (typeof value !== 'string' || !isValidId(value)) throw ApiError.badRequest('ids must contain valid memo ids')
    if (!ids.includes(value)) ids.push(value)
  }
  if (!(BATCH_ACTIONS as readonly unknown[]).includes(input.action)) {
    throw ApiError.badRequest('action must be archive, restore, trash, move, or tag')
  }
  const action = input.action as MemoBatchAction
  const spaceId = action === 'move' ? parseNullableId(input.spaceId, 'spaceId') : null
  if (action === 'move' && spaceId && !(await spaceBelongsToUser(db, userId, spaceId))) {
    throw ApiError.badRequest('The selected space does not exist')
  }
  const tag = action === 'tag' ? parseTagList([input.tag], 'tag')[0] : null
  if (action === 'tag' && !tag) throw ApiError.badRequest('tag is required')

  const result: MemoBatchResult = { updated: 0, failed: 0 }
  for (const id of ids) {
    const current = await readMemo(db, userId, id)
    if (!current) {
      result.failed += 1
      continue
    }
    if (action === 'restore') {
      if (await restoreMemo(db, userId, id)) result.updated += 1
      else result.failed += 1
      continue
    }
    if (action === 'trash') {
      if (await trashMemo(db, userId, id)) result.updated += 1
      else result.failed += 1
      continue
    }
    const patched = await patchMemo(db, userId, id, action === 'archive'
      ? { rev: current.rev, state: 'archived' }
      : action === 'move'
        ? { rev: current.rev, spaceId }
        : current.encrypted
          ? { rev: current.rev, tags: [...current.tags, tag!] }
          : { rev: current.rev, content: `${current.content}\n\n#${tag}` })
    if (patched.status === 'updated') result.updated += 1
    else result.failed += 1
  }
  return result
}
