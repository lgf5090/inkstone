import type { Context } from 'hono'
import type { ProjectBoard, ProjectRole } from '@shared/project/model'
import { projectRoleAtLeast } from '@shared/project/model'
import type { AppBindings } from '../env'
import { projectUserId } from './auth'
import type { ProjectAuditEntity, ProjectAuditSnapshot } from './audit'
import { rowToCard, rowToComment, rowToContent, rowToView, type CardRow, type CommentRow, type ContentRow, type ViewRow } from './bundle'
import { readBoardPropertiesForBoards } from './boards'
import { projectCardForRole } from './visibility'
import { readBoardsByIds, readBoardMemberships, readCardRowsByIds, readCardValuesByIds, effectiveRoleForMember } from './reads'
import { projectIdChunks, projectPlaceholders } from './d1'

export interface ProjectAuditTarget {
  entity: ProjectAuditEntity
  id: string
}

async function readRowsByIds<T extends { id: string }>(db: D1Database, table: string, ids: readonly string[]): Promise<Map<string, T>> {
  const map = new Map<string, T>()
  for (const chunk of projectIdChunks([...new Set(ids)])) {
    const { results } = await db.prepare(`SELECT * FROM ${table} WHERE id IN (${projectPlaceholders(chunk.length)})`).bind(...chunk).all<T>()
    for (const row of results) map.set(row.id, row)
  }
  return map
}

export async function readProjectAuditSnapshots(c: Context<AppBindings>, targets: readonly ProjectAuditTarget[]): Promise<ProjectAuditSnapshot[]> {
  if (!targets.length) return []
  const db = c.env.DB
  const userId = projectUserId(c)
  const idsOf = (entity: ProjectAuditEntity): string[] => [...new Set(targets.filter((target) => target.entity === entity).map((target) => target.id))]
  const cardIds = idsOf('card')
  const contentIds = idsOf('content')
  const commentIds = idsOf('comment')
  const viewIds = idsOf('view')
  const [boardRows, cardRows, contentRows, commentRows, viewRows] = await Promise.all([
    readBoardsByIds(db, idsOf('board')),
    readCardRowsByIds(db, cardIds),
    readRowsByIds<ContentRow>(db, 'project_card_contents', contentIds),
    readRowsByIds<CommentRow>(db, 'project_comments', commentIds),
    readRowsByIds<ViewRow>(db, 'project_views', viewIds),
  ])
  const extraCardIds = new Set<string>()
  for (const row of contentRows.values()) extraCardIds.add(row.card_id)
  for (const row of commentRows.values()) extraCardIds.add(row.card_id)
  for (const id of cardRows.keys()) extraCardIds.delete(id)
  const extraCards = await readCardRowsByIds(db, [...extraCardIds])
  const allCards = new Map<string, CardRow>([...extraCards, ...cardRows])

  const boardIds = new Set<string>(boardRows.keys())
  for (const row of cardRows.values()) boardIds.add(row.board_id)
  for (const row of contentRows.values()) boardIds.add(row.board_id)
  for (const row of commentRows.values()) boardIds.add(row.board_id)
  for (const row of viewRows.values()) boardIds.add(row.board_id)
  const missingBoardIds = [...boardIds].filter((id) => !boardRows.has(id))
  if (missingBoardIds.length) {
    const extraBoards = await readBoardsByIds(db, missingBoardIds)
    for (const [id, board] of extraBoards) boardRows.set(id, board)
  }
  const [memberships, propertiesByBoard, valuesByCard] = await Promise.all([
    readBoardMemberships(db, userId, [...boardRows.keys()]),
    readBoardPropertiesForBoards(db, [...boardRows.keys()]),
    readCardValuesByIds(db, cardIds),
  ])
  const roleForBoard = (boardId: string): { board: ProjectBoard, role: ProjectRole } | null => {
    const board = boardRows.get(boardId)
    if (!board || board.deleteAt !== 0) return null
    const role = effectiveRoleForMember(board, userId, memberships.get(boardId) ?? null)
    return role ? { board, role } : null
  }
  const snapshots = new Map<string, ProjectAuditSnapshot>()
  for (const [id, board] of boardRows) {
    const role = effectiveRoleForMember(board, userId, memberships.get(id) ?? null)
    if (role) snapshots.set(`board:${id}`, { entity: 'board', id, value: board as unknown as Record<string, unknown> })
  }
  for (const [id, row] of cardRows) {
    const access = roleForBoard(row.board_id)
    if (!access) continue
    const values = valuesByCard.get(id) ?? {}
    const card = projectCardForRole(rowToCard(row, values), propertiesByBoard.get(row.board_id) ?? [], access.role)
    snapshots.set(`card:${id}`, { entity: 'card', id, value: card as unknown as Record<string, unknown> })
  }
  for (const [id, row] of contentRows) {
    const access = roleForBoard(row.board_id)
    const card = allCards.get(row.card_id)
    if (!access || !card || card.delete_at !== 0) continue
    snapshots.set(`content:${id}`, { entity: 'content', id, value: rowToContent(row) as unknown as Record<string, unknown> })
  }
  for (const [id, row] of commentRows) {
    const access = roleForBoard(row.board_id)
    const card = allCards.get(row.card_id)
    if (!access || row.delete_at !== 0 || !card || card.delete_at !== 0) continue
    snapshots.set(`comment:${id}`, { entity: 'comment', id, value: rowToComment(row) as unknown as Record<string, unknown> })
  }
  for (const [id, row] of viewRows) {
    const access = roleForBoard(row.board_id)
    if (!access) continue
    const view = rowToView(row)
    if (view.fields.minimumRole && !projectRoleAtLeast(access.role, view.fields.minimumRole)) continue
    snapshots.set(`view:${id}`, { entity: 'view', id, value: view as unknown as Record<string, unknown> })
  }
  const result: ProjectAuditSnapshot[] = []
  const seen = new Set<string>()
  for (const target of targets) {
    const key = `${target.entity}:${target.id}`
    if (seen.has(key)) continue
    seen.add(key)
    const snapshot = snapshots.get(key)
    if (snapshot) result.push(snapshot)
  }
  return result
}