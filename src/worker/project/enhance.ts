/**
 * Board activity trail (X-7) and card dependencies (X-3). Activity rows are append-only facts about
 * who changed what; the dependency graph is a set of directed 'blocks' edges with cycle detection so
 * a board can never deadlock itself. Both reuse tables created with the core schema.
 */
import type { ProjectActivityEntry, ProjectBoard, ProjectCard, ProjectCardLink, ProjectCardLinkKind, ProjectProperty, ProjectRole } from '@shared/project/model'
import type { ProjectAutomation } from '@shared/project/automation'
import { isProjectCardDone, projectDonePatch, projectMultiValueIds, projectRoleAtLeast } from '@shared/project/model'
import { projectPropertyEditableBy, projectPropertyVisibleTo } from '@shared/project/property-config'
import { newProjectId, PROJECT_LIMITS } from '@shared/project/limits'
import { ApiError } from '../lib/errors'
import type { AppBindings } from '../env'
import { cardValueStatements, getProjectCard, spawnRecurringCard } from './cards'
import { notifyProjectAssignment } from './notify'
import { assertProjectRelationValues, projectRelationTargets } from './relations'
import { readBoardProperties } from './boards'
import { runProjectAutomations } from './automations'
import { projectRoleForBoard } from './visibility'
import { assertProjectValuesWritableFor } from './property-access'
import { assertProjectBatchStatementLimit } from './d1'
import { listProjectActivityChanges } from './audit'

export type { ProjectActivityEntry, ProjectCardLink }

export async function saveCardAsTemplate(db: D1Database, cardId: string, now: number): Promise<void> {
  await db.prepare('UPDATE project_cards SET is_template = 1, update_at = ?1 WHERE id = ?2').bind(now, cardId).run()
}

export async function createCardFromTemplate(
  db: D1Database,
  board: ProjectBoard,
  userId: string,
  templateId: string,
  now: number,
  options: { properties: readonly ProjectProperty[], role: ProjectRole },
): Promise<ProjectCard> {
  const template = await getProjectCard(db, templateId)
  if (!template || !template.isTemplate || template.boardId !== board.id) throw ApiError.notFound('Template not found')
  const copyable = new Map(options.properties
    .filter((property) => projectPropertyVisibleTo(property, options.role) && projectPropertyEditableBy(property, options.role))
    .map((property) => [property.id, property]))
  const values: Record<string, string> = {}
  for (const [propertyId, value] of Object.entries(template.values)) {
    if (copyable.has(propertyId)) values[propertyId] = value
  }
  assertProjectValuesWritableFor(options.properties, options.role, values)
  await assertProjectRelationValues(db, options.properties, values, userId)
  const count = await db.prepare('SELECT COUNT(*) AS n FROM project_cards WHERE board_id = ?1 AND delete_at = 0').bind(board.id).first<{ n: number }>()
  if ((count?.n ?? 0) >= PROJECT_LIMITS.cardsPerBoard) throw ApiError.conflict('PROJECT_MAX_CARDS_PER_BOARD')
  const { results: contentRows } = await db.prepare(
    'SELECT type, title, fields FROM project_card_contents WHERE card_id = ?1 AND delete_at = 0 ORDER BY position, id LIMIT ?2',
  ).bind(templateId, PROJECT_LIMITS.contentsPerCard + 1).all<{ type: string, title: string, fields: string }>()
  if (contentRows.length > PROJECT_LIMITS.contentsPerCard) throw ApiError.conflict('PROJECT_MAX_CONTENTS_PER_CARD')
  const cardId = newProjectId('card')
  const contents = contentRows.map((row, position) => ({
    id: newProjectId('content'),
    type: row.type as 'text',
    title: row.title,
    fields: JSON.parse(row.fields) as { checked?: boolean },
    position,
  }))
  const contentOrder = contents.map((content) => content.id)
  const relationTargets = projectRelationTargets(options.properties)
  const statements: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO project_cards
         (id, board_id, parent_id, title, icon, is_template, content_order, recurrence, recurrence_source_id,
          created_by, modified_by, create_at, update_at, delete_at)
       VALUES (?1, ?2, '', ?3, ?4, 0, ?5, NULL, NULL, ?6, ?6, ?7, ?7, 0)`,
    ).bind(cardId, board.id, template.title, template.icon, JSON.stringify(contentOrder), userId, now),
    ...cardValueStatements(db, cardId, board.id, values, relationTargets, now),
  ]
  for (const content of contents) {
    statements.push(db.prepare(
      `INSERT INTO project_card_contents
         (id, card_id, board_id, type, title, fields, position, created_by, modified_by, create_at, update_at, delete_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?9, 0)`,
    ).bind(content.id, cardId, board.id, content.type, content.title, JSON.stringify(content.fields), content.position, userId, now))
  }
  assertProjectBatchStatementLimit(statements.length)
  await db.batch(statements)
  return {
    id: cardId,
    boardId: board.id,
    parentId: '',
    title: template.title,
    icon: template.icon,
    isTemplate: false,
    contentOrder,
    values,
    recurrence: null,
    createdBy: userId,
    modifiedBy: userId,
    createAt: now,
    updateAt: now,
    deleteAt: 0,
  }
}

export async function recordProjectActivity(
  db: D1Database,
  boardId: string,
  actorId: string,
  type: string,
  targetId: string,
  summary: string,
  now: number,
): Promise<string> {
  const id = newProjectId('activity')
  await db.prepare(
    'INSERT INTO project_activity (board_id, id, actor_id, type, target_id, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)',
  ).bind(boardId, id, actorId, type, targetId, summary, now).run()
  return id
}

export async function listProjectActivity(db: D1Database, boardId: string, limit: number): Promise<ProjectActivityEntry[]> {
  const { results } = await db
    .prepare('SELECT id, actor_id, type, target_id, summary, created_at FROM project_activity WHERE board_id = ?1 ORDER BY created_at DESC LIMIT ?2')
    .bind(boardId, limit)
    .all<{ id: string, actor_id: string, type: string, target_id: string, summary: string, created_at: number }>()
  const entries = results.map((row) => ({ id: row.id, actorId: row.actor_id, type: row.type, targetId: row.target_id, summary: row.summary, createdAt: row.created_at }))
  const changes = await listProjectActivityChanges(db, entries.map((entry) => entry.id))
  return entries.map((entry) => {
    const entryChanges = changes.get(entry.id)
    return entryChanges?.length ? { ...entry, changes: entryChanges } : entry
  })
}

export async function listCardLinks(db: D1Database, cardId: string): Promise<ProjectCardLink[]> {
  const { results } = await db
    .prepare('SELECT from_card_id, to_card_id, kind FROM project_card_links WHERE from_card_id = ?1 OR to_card_id = ?1')
    .bind(cardId)
    .all<{ from_card_id: string, to_card_id: string, kind: string }>()
  return results.map((row) => ({ fromCardId: row.from_card_id, toCardId: row.to_card_id, kind: row.kind as ProjectCardLinkKind }))
}

export async function listBoardLinks(db: D1Database, boardId: string): Promise<ProjectCardLink[]> {
  const { results } = await db
    .prepare('SELECT from_card_id, to_card_id, kind FROM project_card_links WHERE board_id = ?1')
    .bind(boardId)
    .all<{ from_card_id: string, to_card_id: string, kind: string }>()
  return results.map((row) => ({ fromCardId: row.from_card_id, toCardId: row.to_card_id, kind: row.kind as ProjectCardLinkKind }))
}

/** Adding a 'blocks' edge that would close a cycle is refused, keeping the dependency graph acyclic. */
export async function addCardLink(db: D1Database, boardId: string, fromId: string, toId: string, kind: ProjectCardLinkKind, now: number): Promise<void> {
  if (fromId === toId) throw ApiError.badRequest('a card cannot depend on itself')
  const targetCard = await getProjectCard(db, toId)
  if (!targetCard || targetCard.boardId !== boardId || targetCard.deleteAt !== 0) {
    throw ApiError.badRequest('Target card does not exist on this board')
  }
  if (kind === 'blocks') {
    const { results } = await db.prepare('SELECT from_card_id, to_card_id FROM project_card_links WHERE board_id = ?1 AND kind = ?2').bind(boardId, 'blocks').all<{ from_card_id: string, to_card_id: string }>()
    const edges = new Map<string, string[]>()
    for (const row of results) edges.set(row.from_card_id, [...(edges.get(row.from_card_id) ?? []), row.to_card_id])
    edges.set(fromId, [...(edges.get(fromId) ?? []), toId])
    const seen = new Set<string>()
    const stack = [toId]
    while (stack.length) {
      const node = stack.pop()!
      if (node === fromId) throw ApiError.conflict('dependency would create a cycle')
      if (seen.has(node)) continue
      seen.add(node)
      for (const next of edges.get(node) ?? []) stack.push(next)
    }
  }
  await db.prepare(
    'INSERT INTO project_card_links (from_card_id, to_card_id, kind, board_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(from_card_id, to_card_id, kind) DO NOTHING',
  ).bind(fromId, toId, kind, boardId, now).run()
}

export async function removeCardLink(db: D1Database, fromId: string, toId: string, kind: ProjectCardLinkKind): Promise<void> {
  await db.prepare('DELETE FROM project_card_links WHERE from_card_id = ?1 AND to_card_id = ?2 AND kind = ?3').bind(fromId, toId, kind).run()
}

/** X-5: a card ↔ /todo task mapping, one task per card. */
export async function linkCardTodo(db: D1Database, cardId: string, todoId: string, userId: string, now: number): Promise<void> {
  const todo = await db.prepare('SELECT id FROM todos_tasks WHERE id = ?1 AND user_id = ?2').bind(todoId, userId).first<{ id: string }>()
  if (!todo) throw ApiError.badRequest('Todo task not found')
  await db.prepare(
    'INSERT INTO project_todo_links (card_id, todo_id, user_id, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(card_id, todo_id) DO NOTHING',
  ).bind(cardId, todoId, userId, now).run()
}

export async function unlinkCardTodo(db: D1Database, cardId: string, userId: string): Promise<void> {
  await db.prepare('DELETE FROM project_todo_links WHERE card_id = ?1 AND user_id = ?2').bind(cardId, userId).run()
}

export async function getCardTodoLink(db: D1Database, cardId: string): Promise<string | null> {
  const row = await db.prepare('SELECT todo_id FROM project_todo_links WHERE card_id = ?1').bind(cardId).first<{ todo_id: string }>()
  return row?.todo_id ?? null
}

export interface CardValueEffectContext {
  automations?: readonly ProjectAutomation[]
  todoLinks?: Map<string, { todoId: string, userId: string }>
}

/** X-5 card→todo: mirror the card's completion onto its linked task. */
export async function syncCardCompletionToTodo(
  db: D1Database,
  card: ProjectCard,
  properties: readonly ProjectProperty[],
  now: number,
  links?: Map<string, { todoId: string, userId: string }>,
): Promise<void> {
  const cached = links?.get(card.id)
  const row = links
    ? (cached ? { todo_id: cached.todoId, user_id: cached.userId } : null)
    : await db.prepare('SELECT todo_id, user_id FROM project_todo_links WHERE card_id = ?1').bind(card.id).first<{ todo_id: string, user_id: string }>()
  if (!row) return
  const done = isProjectCardDone(card, properties)
  await db.prepare('UPDATE todos_tasks SET status = ?1, completed_at = ?2 WHERE id = ?3 AND user_id = ?4')
    .bind(done ? 'done' : 'todo', done ? now : null, row.todo_id, row.user_id).run()
}

export function newlyAssignedPeople(
  before: ProjectCard,
  after: ProjectCard,
  properties: readonly ProjectProperty[],
): string[] {
  const added = new Set<string>()
  for (const property of properties) {
    if (property.type !== 'person' && property.type !== 'multiPerson') continue
    const previous = new Set(projectMultiValueIds(before.values[property.id] ?? ''))
    for (const id of projectMultiValueIds(after.values[property.id] ?? '')) {
      if (!previous.has(id)) added.add(id)
    }
  }
  return [...added]
}

/**
 * Every writer of card values owes the same follow-up work: the linked todo, the next occurrence of a
 * repeating card, and a notice to anyone newly assigned. Keeping it here stops the single-card and
 * batch routes from drifting apart.
 */
export async function readCardTodoLinks(db: D1Database, cardIds: readonly string[]): Promise<Map<string, { todoId: string, userId: string }>> {
  const links = new Map<string, { todoId: string, userId: string }>()
  for (let offset = 0; offset < cardIds.length; offset += 90) {
    const chunk = cardIds.slice(offset, offset + 90)
    if (!chunk.length) continue
    const marks = chunk.map((_, index) => `?${index + 1}`).join(', ')
    const { results } = await db.prepare(`SELECT card_id, todo_id, user_id FROM project_todo_links WHERE card_id IN (${marks})`)
      .bind(...chunk).all<{ card_id: string, todo_id: string, user_id: string }>()
    for (const row of results) links.set(row.card_id, { todoId: row.todo_id, userId: row.user_id })
  }
  return links
}

export async function applyCardValueEffects(
  db: D1Database,
  env: AppBindings['Bindings'],
  board: ProjectBoard,
  before: ProjectCard,
  after: ProjectCard,
  properties: readonly ProjectProperty[],
  userId: string,
  now: number,
  seen: Set<string> = new Set(),
  runAutomations = true,
  context: CardValueEffectContext = {},
): Promise<ProjectCard> {
  const wasDone = isProjectCardDone(before, properties)
  const nowDone = isProjectCardDone(after, properties)
  if (nowDone !== wasDone) {
    await db.prepare('UPDATE project_cards SET completed_at = ?1 WHERE id = ?2').bind(nowDone ? now : null, after.id).run()
  }
  await syncCardCompletionToTodo(db, after, properties, now, context.todoLinks)
  if (after.recurrence && nowDone && !wasDone) {
    await spawnRecurringCard(db, board, after, properties, userId, now)
  }
  const assigned = newlyAssignedPeople(before, after, properties)
  if (assigned.length) {
    try {
      await notifyProjectAssignment(db, env, {
        boardId: board.id, cardId: after.id, cardTitle: after.title, actorId: userId, assigneeIds: assigned,
      })
    } catch (error) {
      console.warn('[inkstone] project assignment notice failed:', error instanceof Error ? error.message : error)
    }
  }
  if (!runAutomations) return after
  return runProjectAutomations(db, env, board, before, after, properties, now, seen, async (automationBefore, automationAfter) => {
    await applyCardValueEffects(db, env, board, automationBefore, automationAfter, properties, userId, now, seen, false, context)
  }, context.automations)
}

/** X-5 todo→card: mirror a task's completion onto the linked card's checkbox/status property. */
export async function syncTodoCompletionToCard(db: D1Database, todoId: string, done: boolean, now: number): Promise<void> {
  const row = await db.prepare('SELECT card_id, user_id FROM project_todo_links WHERE todo_id = ?1').bind(todoId).first<{ card_id: string, user_id: string }>()
  if (!row) return
  const card = await getProjectCard(db, row.card_id)
  if (!card || card.deleteAt !== 0) return
  const role = await projectRoleForBoard(db, card.boardId, row.user_id)
  if (!role || !projectRoleAtLeast(role, 'editor')) return
  const properties = await readBoardProperties(db, card.boardId)
  const editableStatuses = properties.filter((property) => property.type === 'select' && projectPropertyEditableBy(property, role))
  const patch = projectDonePatch(editableStatuses, done)
  if (!patch) return
  for (const [propertyId, value] of Object.entries(patch)) {
    if (value === null) {
      await db.prepare('DELETE FROM project_card_values WHERE card_id = ?1 AND property_id = ?2').bind(card.id, propertyId).run()
    } else {
      await db.prepare(
        'INSERT INTO project_card_values (card_id, property_id, value, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(card_id, property_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      ).bind(card.id, propertyId, value, now).run()
    }
  }
  await db.prepare('UPDATE project_cards SET completed_at = ?1 WHERE id = ?2').bind(done ? now : null, card.id).run()
}