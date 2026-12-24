import type { NavBatchResult } from '@shared/nav/model'
import { navApi } from './api'

const BATCH_CHUNK = 500

export interface NavBatchBody {
  action: 'delete' | 'move' | 'rewrite' | 'tags'
  ids: string[]
  fallbackCategoryId?: string
  template?: string
  tags?: string[]
}

export async function chunkedBatch(
  body: NavBatchBody,
  unlocks: readonly string[] | undefined,
): Promise<NavBatchResult> {
  if (body.action === 'delete') {
    let deleted = 0
    const failed: string[] = []
    for (let index = 0; index < body.ids.length; index += BATCH_CHUNK) {
      const page = await navApi.batch({ ...body, ids: body.ids.slice(index, index + BATCH_CHUNK) }, unlocks)
      if (!('deleted' in page)) throw new Error('Unexpected batch response')
      deleted += page.deleted
      failed.push(...page.failed)
    }
    return { deleted, failed }
  }
  if (body.action === 'move') {
    let moved = 0
    const failed: string[] = []
    for (let index = 0; index < body.ids.length; index += BATCH_CHUNK) {
      const page = await navApi.batch({ ...body, ids: body.ids.slice(index, index + BATCH_CHUNK) }, unlocks)
      if (!('moved' in page)) throw new Error('Unexpected batch response')
      moved += page.moved
      failed.push(...page.failed)
    }
    return { moved, failed }
  }
  if (body.action === 'tags') {
    const tagged: string[] = []
    const failed: string[] = []
    for (let index = 0; index < body.ids.length; index += BATCH_CHUNK) {
      const page = await navApi.batch({ ...body, ids: body.ids.slice(index, index + BATCH_CHUNK) }, unlocks)
      if (!('tagged' in page)) throw new Error('Unexpected batch response')
      tagged.push(...page.tagged)
      failed.push(...page.failed)
    }
    return { tagged, failed }
  }
  const updated: Array<{ id: string; url: string }> = []
  const failed: Array<{ id: string; error: string }> = []
  for (let index = 0; index < body.ids.length; index += BATCH_CHUNK) {
    const page = await navApi.batch({ ...body, ids: body.ids.slice(index, index + BATCH_CHUNK) }, unlocks)
    if (!('updated' in page)) throw new Error('Unexpected batch response')
    updated.push(...page.updated)
    failed.push(...page.failed)
  }
  return { updated, failed }
}