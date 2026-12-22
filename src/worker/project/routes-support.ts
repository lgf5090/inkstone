/** Shared token permission, audit, authorization and export helpers for project routes. */
import { type Context } from 'hono'
import type { ProjectRole } from '@shared/project/model'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readStreamTextWithinLimit } from '../lib/request'
import { projectUserId, requireBoard } from './auth'
import type { ProjectActivityChange } from '@shared/project/model'
import { capProjectAuditChanges, createProjectAuditChanges, diffProjectAuditSnapshot, type ProjectAuditEntity } from './audit'
import { type ProjectWriteReceipt } from './idempotency'
import { prepareProjectCardVersions, saveProjectCardVersions, type ProjectCardVersionDraft } from './versions'
import { readBoardProperties } from './boards'
import { ProjectStore } from './store'
import { readProjectAuditSnapshots, type ProjectAuditTarget } from './audit-snapshots'
export const TOKEN_SESSION_ONLY_PATH = /(?:\/tokens(?:\/|$)|\/webhooks(?:\/|$)|\/integrations(?:\/|$)|\/members(?:\/|$)|\/share$|\/save-as-template$|\/automations(?:\/|$)|\/import(?:-account)?$)/

export const TOKEN_ACCOUNT_EXPORT_PATH = /^\/api\/project\/export$/

export function projectTokenValueMaps(value: unknown): Record<string, unknown>[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const record = value as Record<string, unknown>
  const maps: Record<string, unknown>[] = []
  if (record.values && typeof record.values === 'object' && !Array.isArray(record.values)) {
    maps.push(record.values as Record<string, unknown>)
  }
  if (Array.isArray(record.cards)) {
    for (const card of record.cards) maps.push(...projectTokenValueMaps(card))
  }
  if (record.patch) maps.push(...projectTokenValueMaps(record.patch))
  return maps
}

export async function assertProjectTokenBodyScope(c: Context<AppBindings>, boardId: string): Promise<void> {
  const raw = await readStreamTextWithinLimit(c.req.raw.clone().body, JSON_BODY_LIMITS.project)
  if (!raw) return
  let body: unknown
  try { body = JSON.parse(raw) as unknown } catch { return }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return
  const record = body as Record<string, unknown>
  if (typeof record.targetBoardId === 'string' && record.targetBoardId !== boardId) {
    throw ApiError.notFound('Board not found')
  }
  const maps = projectTokenValueMaps(body)
  if (!maps.length) return
  const properties = await readBoardProperties(c.env.DB, boardId)
  for (const property of properties) {
    if (property.type !== 'relation' || !property.config?.targetBoardId || property.config.targetBoardId === boardId) continue
    if (maps.some((values) => Object.hasOwn(values, property.id))) throw ApiError.notFound('Board not found')
  }
}

export const WRITE_CHILD_TABLES = {
  cards: 'project_cards',
  views: 'project_views',
  contents: 'project_card_contents',
  comments: 'project_comments',
  files: 'project_attachments',
} as const

export async function projectWriteBoardId(c: Context<AppBindings>): Promise<string> {
  const board = /^\/api\/project\/boards\/([^/]+)(?:\/|$)/.exec(c.req.path)?.[1]
  if (board && board !== 'import' && board !== 'from-template') return board
  const child = /^\/api\/project\/(cards|views|contents|comments|files)\/([^/]+)/.exec(c.req.path)
  if (!child) return ''
  const table = WRITE_CHILD_TABLES[child[1] as keyof typeof WRITE_CHILD_TABLES]
  const row = await c.env.DB.prepare(`SELECT board_id FROM ${table} WHERE id = ?1`).bind(child[2]).first<{ board_id: string }>()
  return row?.board_id ?? ''
}

export function isAuditRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function projectAuditTargets(path: string, method: string, input: unknown): Array<{ entity: ProjectAuditEntity, id: string }> {
  const targets: Array<{ entity: ProjectAuditEntity, id: string }> = []
  const add = (entity: ProjectAuditEntity, id: string): void => { targets.push({ entity, id }) }
  const board = /^\/api\/project\/boards\/([^/]+)$/.exec(path)?.[1]
  if (board && (method === 'PATCH' || method === 'DELETE')) add('board', board)
  if (/^\/api\/project\/boards\/[^/]+\/batch$/.test(path) && isAuditRecord(input)) {
    for (const [key, entity] of [['cards', 'card'], ['contents', 'content'], ['views', 'view']] as const) {
      const rows = input[key]
      if (!Array.isArray(rows)) continue
      for (const row of rows) if (isAuditRecord(row) && typeof row.id === 'string') add(entity, row.id)
    }
  }
  if (/^\/api\/project\/boards\/[^/]+\/batch-delete$/.test(path) && isAuditRecord(input)) {
    for (const [key, entity] of [['cardIds', 'card'], ['contentIds', 'content'], ['viewIds', 'view']] as const) {
      const ids = input[key]
      if (!Array.isArray(ids)) continue
      for (const id of ids) if (typeof id === 'string') add(entity, id)
    }
  }
  if (method === 'PATCH' || method === 'DELETE') {
    const card = /^\/api\/project\/cards\/([^/]+)$/.exec(path)?.[1]
    const comment = /^\/api\/project\/comments\/([^/]+)$/.exec(path)?.[1]
    const content = /^\/api\/project\/contents\/([^/]+)$/.exec(path)?.[1]
    const view = /^\/api\/project\/views\/([^/]+)$/.exec(path)?.[1]
    if (card) add('card', card)
    if (comment) add('comment', comment)
    if (content) add('content', content)
    if (view) add('view', view)
  }
  const versionCard = /^\/api\/project\/cards\/([^/]+)\/versions\/[^/]+\/restore$/.exec(path)?.[1]
  if (versionCard && method === 'POST') add('card', versionCard)
  return targets
}

export function projectAuditPatch(input: unknown, entity: ProjectAuditEntity, id: string): unknown {
  if (!isAuditRecord(input)) return input
  const key = entity === 'card' ? 'cards' : entity === 'content' ? 'contents' : entity === 'view' ? 'views' : ''
  if (!key) return input
  const rows = input[key]
  if (!Array.isArray(rows)) return input
  for (const row of rows) {
    if (isAuditRecord(row) && row.id === id && 'patch' in row) return row.patch
  }
  return undefined
}

export async function projectVersionCardIds(c: Context<AppBindings>, input: unknown): Promise<string[]> {
  if (c.req.path.includes('/versions/')) return []
  const ids = new Set<string>()
  const add = (id: string | undefined): void => { if (id) ids.add(id) }
  const addContentCards = async (contentIds: readonly string[]): Promise<void> => {
    for (let offset = 0; offset < contentIds.length; offset += 90) {
      const chunk = contentIds.slice(offset, offset + 90)
      if (chunk.length === 0) continue
      const marks = chunk.map((_, index) => `?${index + 1}`).join(',')
      const { results } = await c.env.DB.prepare(`SELECT card_id FROM project_card_contents WHERE id IN (${marks})`).bind(...chunk).all<{ card_id: string }>()
      for (const row of results) add(row.card_id)
    }
  }
  const card = /^\/api\/project\/cards\/([^/]+)$/.exec(c.req.path)?.[1]
  if (card && (c.req.method === 'PATCH' || c.req.method === 'DELETE')) add(card)
  const nestedCreate = /^\/api\/project\/cards\/([^/]+)\/contents$/.exec(c.req.path)?.[1]
  if (nestedCreate && c.req.method === 'POST') add(nestedCreate)
  const content = /^\/api\/project\/contents\/([^/]+)$/.exec(c.req.path)?.[1]
  if (content && (c.req.method === 'PATCH' || c.req.method === 'DELETE')) await addContentCards([content])
  const movedContent = /^\/api\/project\/contents\/([^/]+)\/move$/.exec(c.req.path)?.[1]
  if (movedContent && c.req.method === 'POST') await addContentCards([movedContent])
  if (/^\/api\/project\/contents\/[^/]+\/undelete$/.test(c.req.path) && c.req.method === 'POST') {
    const id = /^\/api\/project\/contents\/([^/]+)\/undelete$/.exec(c.req.path)?.[1]
    if (id) await addContentCards([id])
  }
  if (isAuditRecord(input)) {
    if (Array.isArray(input.cards)) for (const row of input.cards) if (isAuditRecord(row) && typeof row.id === 'string') add(row.id)
    if (Array.isArray(input.contents)) {
      const contentIds = input.contents.filter((row): row is { id: string } => isAuditRecord(row) && typeof row.id === 'string').map((row) => row.id)
      await addContentCards(contentIds)
    }
    if (Array.isArray(input.cardIds)) for (const id of input.cardIds) if (typeof id === 'string') add(id)
    if (Array.isArray(input.contentIds)) await addContentCards(input.contentIds.filter((id): id is string => typeof id === 'string'))
  }
  return [...ids]
}

export interface PreparedProjectVersions {
  drafts: ProjectCardVersionDraft[]
  actorId: string
}

export async function prepareProjectRequestVersions(c: Context<AppBindings>, input: unknown): Promise<PreparedProjectVersions> {
  const actorId = projectUserId(c)
  try {
    const ids = await projectVersionCardIds(c, input)
    if (!ids.length) return { drafts: [], actorId }
    return { drafts: await prepareProjectCardVersions(c.env.DB, ids), actorId }
  } catch (error) {
    console.warn('[inkstone] project card version snapshot failed:', error instanceof Error ? error.message : error)
    return { drafts: [], actorId }
  }
}

export async function commitProjectRequestVersions(c: Context<AppBindings>, prepared: PreparedProjectVersions): Promise<void> {
  if (!prepared.drafts.length) return
  try {
    await saveProjectCardVersions(c.env.DB, prepared.drafts, prepared.actorId, Date.now())
  } catch (error) {
    console.warn('[inkstone] project card version snapshot failed:', error instanceof Error ? error.message : error)
  }
}

export async function snapshotProjectRequestVersions(c: Context<AppBindings>, input: unknown): Promise<void> {
  await commitProjectRequestVersions(c, await prepareProjectRequestVersions(c, input))
}

export async function collectProjectAuditChanges(c: Context<AppBindings>, payload: Record<string, unknown> | null): Promise<ProjectActivityChange[]> {
  const before = c.get('projectAuditBefore') ?? []
  const input = c.get('projectAuditInput')
  const method = c.req.path.endsWith('/batch-delete') ? 'DELETE' : c.req.method.toUpperCase()
  const afterValues = new Map<string, Record<string, unknown>>()
  const missing: ProjectAuditTarget[] = []
  for (const snapshot of before) {
    const key = `${snapshot.entity}:${snapshot.id}`
    const responseValue = payload?.[snapshot.entity]
    if (isAuditRecord(responseValue) && responseValue.id === snapshot.id) afterValues.set(key, responseValue)
    else if (method !== 'DELETE') missing.push({ entity: snapshot.entity, id: snapshot.id })
  }
  if (missing.length) {
    for (const snapshot of await readProjectAuditSnapshots(c, missing)) {
      if (snapshot.value) afterValues.set(`${snapshot.entity}:${snapshot.id}`, snapshot.value)
    }
  }
  const changes: ProjectActivityChange[] = []
  for (const snapshot of before) {
    const key = `${snapshot.entity}:${snapshot.id}`
    const next = afterValues.get(key) ?? null
    if (!next && method !== 'DELETE') continue
    const patch = c.req.path.includes('/versions/') && c.req.path.endsWith('/restore') ? next : projectAuditPatch(input, snapshot.entity, snapshot.id)
    changes.push(...diffProjectAuditSnapshot(snapshot, patch, next, method))
  }
  for (const entity of ['board', 'card', 'comment', 'content', 'view'] as const) {
    const value = payload?.[entity]
    if (!isAuditRecord(value) || typeof value.id !== 'string' || before.some((snapshot) => snapshot.entity === entity && snapshot.id === value.id)) continue
    changes.push(...createProjectAuditChanges(entity, value.id, input, value))
  }
  return capProjectAuditChanges(changes)
}

export function projectWriteOwnerRequired(c: Context<AppBindings>, body: string): boolean {
  const method = c.req.method.toUpperCase()
  if (method === 'DELETE' && /^\/api\/project\/boards\/[^/]+$/.test(c.req.path)) return true
  if (method === 'POST' && c.req.path.endsWith('/save-as-template')) return true
  if (c.req.path.endsWith('/share')) return true
  if (method !== 'PATCH' || !/^\/api\/project\/boards\/[^/]+$/.test(c.req.path)) return false
  try {
    const patch = JSON.parse(body) as Record<string, unknown>
    return ['type', 'minimumRole', 'archived', 'updatedCardProperties', 'deletedCardProperties']
      .some((key) => patch[key] !== undefined)
  } catch {
    return false
  }
}

export function projectWriteRequiredRole(c: Context<AppBindings>, boardId: string): ProjectRole | '' {
  if (!boardId) return ''
  if (/\/(members|automations|webhooks)(\/|$)/.test(c.req.path)) return 'admin'
  if (/\/(card-marks|default-view|duplicate|join|leave)$/.test(c.req.path)) return 'viewer'
  return 'editor'
}

export async function assertProjectReceiptAccess(c: Context<AppBindings>, receipt: ProjectWriteReceipt, body: string): Promise<void> {
  const userId = projectUserId(c)
  if (receipt.boardId) {
    const access = await requireBoard(c, receipt.boardId, receipt.requiredRole || 'viewer')
    if (receipt.ownerRequired && access.board.ownerId !== userId) throw ApiError.forbidden()
  }
  if (/^\/api\/project\/cards\/[^/]+\/move$/.test(c.req.path)) {
    try {
      const targetBoardId = (JSON.parse(body) as { targetBoardId?: unknown }).targetBoardId
      if (typeof targetBoardId === 'string') await requireBoard(c, targetBoardId, 'editor')
    } catch (error) {
      if (error instanceof ApiError) throw error
      throw ApiError.badRequest('Invalid move request')
    }
  }
  try {
    const payload = JSON.parse(receipt.body) as { board?: { id?: unknown }, card?: { boardId?: unknown }, boards?: { id?: unknown }[] }
    const responseBoardIds = [
      payload.board?.id,
      payload.card?.boardId,
      ...(payload.boards ?? []).map((board) => board.id),
    ].filter((id): id is string => typeof id === 'string' && id !== receipt.boardId)
    for (const boardId of responseBoardIds) await requireBoard(c, boardId, 'viewer')
  } catch (error) {
    if (error instanceof ApiError) throw error
  }
}

export function projectExportFilename(id: string, extension: string): string {
  return `${id.replace(/[^A-Za-z0-9_-]/g, '_')}.${extension}`
}

export function store(c: Context<AppBindings>): ProjectStore {
  return new ProjectStore(c.env.DB, projectUserId(c))
}

