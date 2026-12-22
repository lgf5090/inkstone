/**
 * Atomic multi-entity writes (§6.3). A drag that moves three cards across a column, or a multi-select
 * delete, must land as one transaction so a half-applied gesture cannot survive. Every target is read
 * and checked for board membership before any statement runs, then all statements commit in a single
 * D1 batch; the statement count is bounded because D1 caps a batch.
 */
import { z } from 'zod'
import type { ProjectBoard, ProjectCard, ProjectRole } from '@shared/project/model'
import { projectRoleAtLeast } from '@shared/project/model'
import { removeContentOrder, type ProjectContentOrder } from '@shared/project/content-order'
import { ProjectBatchDeleteSchema, ProjectBatchSchema } from '@shared/project/validation'
import { ApiError } from '../lib/errors'
import type { AppBindings } from '../env'
import { readBoardProperties } from './boards'
import { assertProjectParent, cardPatchStatements } from './cards'
import { assertProjectContentFields, cardOrderStatement, contentPatchStatements } from './contents'
import { applyCardValueEffects, readCardTodoLinks } from './enhance'
import { listProjectAutomations } from './automations'
import { assertProjectRelationValuesBatch, projectRelationTargets } from './relations'
import { viewPatchStatements } from './views'
import { assertProjectBatchStatementLimit } from './d1'
import { assertProjectValuesWritableFor } from './property-access'
import { projectParentMapHasCycle } from '@shared/project/hierarchy'
import { readCardRowsByIds, readCardsByIds, readContentsByIds, readViewsByIds } from './reads'

type ProjectBatchInput = z.infer<typeof ProjectBatchSchema>
type ProjectBatchDeleteInput = z.infer<typeof ProjectBatchDeleteSchema>

async function commit(db: D1Database, statements: D1PreparedStatement[]): Promise<D1Result[]> {
  assertProjectBatchStatementLimit(statements.length)
  if (statements.length) return db.batch(statements)
  return []
}

export function projectBatchStatementCount(input: ProjectBatchInput): number {
  const cards = input.cards ?? []
  const contents = input.contents ?? []
  const views = input.views ?? []
  return cards.reduce((total, { patch }) => total + 1 + Object.keys(patch.values ?? {}).length, 0)
    + contents.length + views.length
}

export async function batchPatchProjectBoard(
  db: D1Database,
  board: ProjectBoard,
  input: ProjectBatchInput,
  userId: string,
  now: number,
  role: ProjectRole,
  env: AppBindings['Bindings'],
): Promise<void> {
  const cards = input.cards ?? []
  const contents = input.contents ?? []
  const views = input.views ?? []
  assertProjectBatchStatementLimit(projectBatchStatementCount(input))
  const properties = await readBoardProperties(db, board.id)
  const relationTargets = projectRelationTargets(properties)
  for (const { patch } of cards) {
    assertProjectValuesWritableFor(properties, role, patch.values)
  }
  await assertProjectRelationValuesBatch(db, properties, cards.map((entry) => entry.patch.values), userId)
  const [cardsById, contentsById, viewsById, parentRowsResult] = await Promise.all([
    readCardsByIds(db, cards.map((entry) => entry.id)),
    readContentsByIds(db, contents.map((entry) => entry.id)),
    readViewsByIds(db, views.map((entry) => entry.id)),
    db.prepare('SELECT id, parent_id FROM project_cards WHERE board_id = ?1 AND delete_at = 0')
      .bind(board.id).all<{ id: string, parent_id: string }>(),
  ])
  const parents = new Map(parentRowsResult.results.map((row) => [row.id, row.parent_id]))
  for (const { id, patch } of cards) {
    const card = cardsById.get(id)
    if (!card || card.boardId !== board.id || card.deleteAt !== 0) throw ApiError.notFound('Card not found')
    if (patch.parentId !== undefined) {
      await assertProjectParent(db, card, patch.parentId)
      parents.set(id, patch.parentId)
    }
  }
  if (projectParentMapHasCycle([...parents].map(([id, parentId]) => ({ id, parentId })))) {
    throw ApiError.badRequest('Cyclic parent relationship is not allowed')
  }
  const statements: D1PreparedStatement[] = []
  const valueCards: ProjectCard[] = []
  for (const { id, patch } of cards) {
    const card = cardsById.get(id)
    if (!card || card.boardId !== board.id || card.deleteAt !== 0) throw ApiError.notFound('Card not found')
    if (patch.values !== undefined) valueCards.push(card)
    statements.push(...cardPatchStatements(db, card, patch, userId, now, relationTargets))
  }
  for (const { id, patch } of contents) {
    const content = contentsById.get(id)
    if (!content || content.boardId !== board.id || content.deleteAt !== 0) throw ApiError.notFound('Content not found')
    await assertProjectContentFields(db, content, patch.fields)
    statements.push(...contentPatchStatements(db, content, patch, userId, now))
  }
  for (const { id, patch } of views) {
    const view = viewsById.get(id)
    if (!view || view.boardId !== board.id || view.deleteAt !== 0) throw ApiError.notFound('View not found')
    if (view.fields.minimumRole && !projectRoleAtLeast(role, view.fields.minimumRole)) throw ApiError.notFound('View not found')
    statements.push(...viewPatchStatements(db, view, patch, userId, now))
  }
  await commit(db, statements)
  if (!valueCards.length) return
  const [afterById, todoLinks, automations] = await Promise.all([
    readCardsByIds(db, valueCards.map((card) => card.id)),
    readCardTodoLinks(db, valueCards.map((card) => card.id)),
    listProjectAutomations(db, board.id),
  ])
  const seen = new Set<string>()
  for (const before of valueCards) {
    const after = afterById.get(before.id)
    if (!after) continue
    await applyCardValueEffects(db, env, board, before, after, properties, userId, now, seen, true, { automations, todoLinks })
  }
}

export async function batchDeleteProjectBoard(
  db: D1Database,
  board: ProjectBoard,
  input: ProjectBatchDeleteInput,
  userId: string,
  now: number,
  role: ProjectRole,
): Promise<void> {
  const statements: D1PreparedStatement[] = []
  const [cardRows, viewsById, contentsById] = await Promise.all([
    readCardRowsByIds(db, input.cardIds),
    readViewsByIds(db, input.viewIds),
    readContentsByIds(db, input.contentIds),
  ])
  for (const cardId of input.cardIds) {
    const row = cardRows.get(cardId)
    if (!row || row.board_id !== board.id || row.delete_at !== 0) throw ApiError.notFound('Card not found')
    statements.push(db.prepare('UPDATE project_cards SET delete_at = ?1, modified_by = ?2, update_at = ?1 WHERE id = ?3')
      .bind(now, userId, cardId))
  }
  for (const viewId of input.viewIds) {
    const view = viewsById.get(viewId)
    if (!view || view.boardId !== board.id || view.deleteAt !== 0) throw ApiError.notFound('View not found')
    if (view.fields.minimumRole && !projectRoleAtLeast(role, view.fields.minimumRole)) throw ApiError.notFound('View not found')
    statements.push(db.prepare('UPDATE project_views SET delete_at = ?1, modified_by = ?2, update_at = ?1 WHERE id = ?3')
      .bind(now, userId, viewId))
  }
  const contentIdsByCard = new Map<string, string[]>()
  for (const contentId of input.contentIds) {
    const content = contentsById.get(contentId)
    if (!content || content.boardId !== board.id || content.deleteAt !== 0) throw ApiError.notFound('Content not found')
    statements.push(db.prepare('UPDATE project_card_contents SET delete_at = ?1, modified_by = ?2, update_at = ?1 WHERE id = ?3')
      .bind(now, userId, contentId))
    const ids = contentIdsByCard.get(content.cardId) ?? []
    ids.push(contentId)
    contentIdsByCard.set(content.cardId, ids)
  }
  const orderCardIds = [...contentIdsByCard.keys()]
  const orderRows = await readCardRowsByIds(db, orderCardIds)
  for (const cardId of orderCardIds) {
    if (!orderRows.has(cardId)) throw ApiError.notFound('Card not found')
  }
  const baseStatementCount = statements.length
  for (let attempt = 0; attempt < 5; attempt += 1) {
    statements.splice(baseStatementCount)
    const orderResultIndexes: Array<{ index: number, cardId: string }> = []
    for (const [cardId, contentIds] of contentIdsByCard) {
      const row = orderRows.get(cardId)
      if (!row) throw ApiError.notFound('Card not found')
      let order = JSON.parse(row.content_order) as ProjectContentOrder
      for (const contentId of contentIds) order = removeContentOrder(order, contentId)
      orderResultIndexes.push({ index: statements.length, cardId })
      statements.push(cardOrderStatement(db, cardId, order, userId, now, row.content_order_revision))
    }
    const results = await commit(db, statements)
    const failed = orderResultIndexes.filter(({ index }) => (results[index]?.meta.changes ?? 0) <= 0)
    if (!failed.length) return
    statements.splice(baseStatementCount)
    const refreshed = await readCardRowsByIds(db, failed.map((entry) => entry.cardId))
    for (const [id, row] of refreshed) orderRows.set(id, row)
  }
  throw ApiError.conflict('Card content order changed concurrently; retry the edit')
}