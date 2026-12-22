import type { ProjectAutomation } from '@shared/project/automation'
import type { ProjectBoard, ProjectCard, ProjectProperty } from '@shared/project/model'
import { isProjectCardDone, projectDonePatch, projectMultiValueIds, projectRoleAtLeast } from '@shared/project/model'
import { projectPropertyEditableBy } from '@shared/project/property-config'
import type { AppBindings } from '../env'
import { getProjectCard, spawnRecurringCard } from './cards'
import { notifyProjectAssignment } from './notify'
import { readBoardProperties } from './boards'
import { runProjectAutomations } from './automations'
import { projectRoleForBoard } from './visibility'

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