import type { ProjectBoard, ProjectCard, ProjectContent, ProjectRole, ProjectView } from '@shared/project/model'
import { effectiveProjectRole } from '@shared/project/model'
import { rowToBoard, type ProjectBoardRow } from './permissions'
import { rowToCard, rowToContent, rowToView, type CardRow, type ContentRow, type ValueRow, type ViewRow } from './bundle'
import { projectIdChunks, projectPlaceholders } from './d1'

export async function readCardRowsByIds(db: D1Database, ids: readonly string[]): Promise<Map<string, CardRow>> {
  const map = new Map<string, CardRow>()
  for (const chunk of projectIdChunks(ids)) {
    const { results } = await db.prepare(`SELECT * FROM project_cards WHERE id IN (${projectPlaceholders(chunk.length)})`).bind(...chunk).all<CardRow>()
    for (const row of results) map.set(row.id, row)
  }
  return map
}

export async function readCardsByIds(db: D1Database, ids: readonly string[]): Promise<Map<string, ProjectCard>> {
  const map = new Map<string, ProjectCard>()
  const valuesByCard = new Map<string, Record<string, string>>()
  for (const chunk of projectIdChunks(ids)) {
    const marks = projectPlaceholders(chunk.length)
    const [{ results: rows }, { results: valueRows }] = await Promise.all([
      db.prepare(`SELECT * FROM project_cards WHERE id IN (${marks})`).bind(...chunk).all<CardRow>(),
      db.prepare(`SELECT card_id, property_id, value FROM project_card_values WHERE card_id IN (${marks})`).bind(...chunk).all<ValueRow>(),
    ])
    for (const row of valueRows) {
      let values = valuesByCard.get(row.card_id)
      if (!values) { values = {}; valuesByCard.set(row.card_id, values) }
      values[row.property_id] = row.value
    }
    for (const row of rows) map.set(row.id, rowToCard(row, valuesByCard.get(row.id) ?? {}))
  }
  return map
}

export async function readCardValuesByIds(db: D1Database, ids: readonly string[]): Promise<Map<string, Record<string, string>>> {
  const map = new Map<string, Record<string, string>>()
  for (const chunk of projectIdChunks(ids)) {
    const { results } = await db.prepare(`SELECT card_id, property_id, value FROM project_card_values WHERE card_id IN (${projectPlaceholders(chunk.length)})`)
      .bind(...chunk).all<ValueRow>()
    for (const row of results) {
      let values = map.get(row.card_id)
      if (!values) { values = {}; map.set(row.card_id, values) }
      values[row.property_id] = row.value
    }
  }
  return map
}

export async function readContentsByIds(db: D1Database, ids: readonly string[]): Promise<Map<string, ProjectContent>> {
  const map = new Map<string, ProjectContent>()
  for (const chunk of projectIdChunks(ids)) {
    const { results } = await db.prepare(`SELECT * FROM project_card_contents WHERE id IN (${projectPlaceholders(chunk.length)})`).bind(...chunk).all<ContentRow>()
    for (const row of results) map.set(row.id, rowToContent(row))
  }
  return map
}

export async function readActiveContentsByCardIds(db: D1Database, cardIds: readonly string[]): Promise<Map<string, ContentRow[]>> {
  const map = new Map<string, ContentRow[]>()
  for (const chunk of projectIdChunks(cardIds)) {
    const { results } = await db.prepare(
      `SELECT * FROM project_card_contents WHERE card_id IN (${projectPlaceholders(chunk.length)}) AND delete_at = 0 ORDER BY card_id, position, id`,
    ).bind(...chunk).all<ContentRow>()
    for (const row of results) {
      const list = map.get(row.card_id) ?? []
      list.push(row)
      map.set(row.card_id, list)
    }
  }
  return map
}

export async function readViewsByIds(db: D1Database, ids: readonly string[]): Promise<Map<string, ProjectView>> {
  const map = new Map<string, ProjectView>()
  for (const chunk of projectIdChunks(ids)) {
    const { results } = await db.prepare(`SELECT * FROM project_views WHERE id IN (${projectPlaceholders(chunk.length)})`).bind(...chunk).all<ViewRow>()
    for (const row of results) map.set(row.id, rowToView(row))
  }
  return map
}

export async function readBoardsByIds(db: D1Database, ids: readonly string[]): Promise<Map<string, ProjectBoard>> {
  const map = new Map<string, ProjectBoard>()
  for (const chunk of projectIdChunks(ids)) {
    const { results } = await db.prepare(`SELECT * FROM project_boards WHERE id IN (${projectPlaceholders(chunk.length)})`).bind(...chunk).all<ProjectBoardRow>()
    for (const row of results) map.set(row.id, rowToBoard(row))
  }
  return map
}

export async function readBoardMemberships(db: D1Database, userId: string, boardIds: readonly string[]): Promise<Map<string, ProjectRole>> {
  const map = new Map<string, ProjectRole>()
  for (const chunk of projectIdChunks(boardIds)) {
    const marks = projectPlaceholders(chunk.length, 2)
    const { results } = await db.prepare(`SELECT board_id, role FROM project_board_members WHERE user_id = ?1 AND board_id IN (${marks})`)
      .bind(userId, ...chunk).all<{ board_id: string, role: string }>()
    for (const row of results) map.set(row.board_id, row.role as ProjectRole)
  }
  return map
}

export function effectiveRoleForMember(board: ProjectBoard, userId: string, memberRole: ProjectRole | null): ProjectRole | null {
  return effectiveProjectRole({
    ownerId: board.ownerId,
    userId,
    boardType: board.type,
    minimumRole: board.minimumRole,
    memberRole,
  })
}