import type { ProjectBoard, ProjectCard, ProjectProperty, ProjectRole } from '@shared/project/model'
import { projectPropertyEditableBy, projectPropertyVisibleTo } from '@shared/project/property-config'
import { newProjectId, PROJECT_LIMITS } from '@shared/project/limits'
import { ApiError } from '../lib/errors'
import { cardValueStatements, getProjectCard } from './cards'
import { assertProjectRelationValues, projectRelationTargets } from './relations'
import { assertProjectValuesWritableFor } from './property-access'
import { assertProjectBatchStatementLimit } from './d1'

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