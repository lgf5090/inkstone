import type { Context } from 'hono'
import type { ProjectRealtimeEntity } from '@shared/types'
import type { AppBindings } from '../env'

export interface ProjectWriteTarget {
  boardId: string
  path: string
  targetId: string
  entity: ProjectRealtimeEntity
  cardId?: string
}

export async function resolveProjectWriteTarget(c: Context<AppBindings>): Promise<ProjectWriteTarget | null> {
  const method = c.req.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null
  const path = c.req.path
  let boardId: string | undefined
  let targetId = ''
  let entity: ProjectRealtimeEntity = 'card'
  let cardId: string | undefined
  const boardMatch = /^\/api\/project\/boards\/([^/]+)(?:\/|$)/.exec(path)
  if (boardMatch && boardMatch[1] !== 'import' && boardMatch[1] !== 'from-template') {
    boardId = boardMatch[1]
    targetId = boardMatch[1]
    entity = 'board'
  } else {
    const child = /^\/api\/project\/(cards|views|contents|comments)\/([^/]+)/.exec(path)
    if (child) {
      const table = { cards: 'project_cards', views: 'project_views', contents: 'project_card_contents', comments: 'project_comments' }[child[1] as 'cards' | 'views' | 'contents' | 'comments']
      const row = await c.env.DB.prepare(`SELECT board_id FROM ${table} WHERE id = ?1`).bind(child[2]).first<{ board_id: string }>()
      boardId = row?.board_id
      targetId = child[2]
      if (child[1] === 'cards') cardId = child[2]
      if (child[1] === 'comments') entity = 'comment'
      else if (child[1] === 'contents') entity = 'content'
      else if (child[1] === 'views') entity = 'view'
    }
  }
  if (!boardId) return null
  if (/\/presence$/.test(path) || /\/(default-view|card-marks)$/.test(path)) return null
  // Time entries ride their own endpoints and never enter the bundle; bumping the board cursor for a
  // timer start/stop makes every open tab refetch the whole board for data it already does not show.
  if (/\/time(?:\/|$)/.test(path)) return null

  const cardMatch = /^\/api\/project\/cards\/([^/]+)/.exec(path)
  if (cardMatch) cardId = cardMatch[1]
  if (path.includes('/comments')) entity = 'comment'
  else if (path.includes('/contents')) entity = 'content'
  else if (path.includes('/views')) entity = 'view'
  else if (path.includes('/cards')) entity = 'card'
  return { boardId, path, targetId, entity, ...(cardId ? { cardId } : {}) }
}

export async function projectWriteResponsePayload(c: Context<AppBindings>): Promise<Record<string, unknown> | null> {
  const cached = c.get('projectWritePayload')
  if (cached !== undefined) return cached
  let payload: Record<string, unknown> | null = null
  if ((c.res.headers.get('content-type') ?? '').includes('application/json')) {
    payload = await c.res.clone().json().catch((error: unknown) => {
      console.warn('[inkstone] project activity response read failed:', error instanceof Error ? error.message : error)
      return null
    }) as Record<string, unknown> | null
  }
  c.set('projectWritePayload', payload)
  return payload
}

export async function projectWriteTargetIds(c: Context<AppBindings>, target: ProjectWriteTarget): Promise<{ targetId: string; cardId?: string }> {
  let targetId = target.targetId
  let cardId = target.cardId
  const payload = await projectWriteResponsePayload(c)
  for (const value of Object.values(payload ?? {})) {
    if (value && typeof value === 'object') {
      if (typeof (value as { id?: unknown }).id === 'string') targetId = (value as { id: string }).id
      if (typeof (value as { cardId?: unknown }).cardId === 'string') cardId = (value as { cardId: string }).cardId
    }
  }
  return { targetId, ...(cardId ? { cardId } : {}) }
}