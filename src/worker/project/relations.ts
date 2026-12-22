import type {
  ProjectBoardBundle,
  ProjectMinimumRole,
  ProjectProperty,
  ProjectRole,
} from '@shared/project/model'
import { effectiveProjectRole, projectMultiValueIds } from '@shared/project/model'
import { projectPropertyVisibleTo } from '@shared/project/property-config'
import { isProjectId, PROJECT_LIMITS } from '@shared/project/limits'
import type { ProjectRelationBackReference, ProjectRelationOption } from '@shared/project/relation'
import { parseProjectRelationIds } from '@shared/project/relation'
import { ApiError } from '../lib/errors'
import { readBoardProperties } from './boards'
import { projectRoleForBoard } from './visibility'

interface BoardVisibilityRow {
  owner_id: string
  type: string
  minimum_role: string
  delete_at: number
}

export function projectRelationTargets(properties: readonly ProjectProperty[]): Map<string, string> {
  const targets = new Map<string, string>()
  for (const property of properties) {
    if (property.type === 'relation' && property.config?.targetBoardId) {
      targets.set(property.id, property.config.targetBoardId)
    }
  }
  return targets
}

async function projectBoardVisibleTo(
  db: D1Database,
  boardId: string,
  viewerId: string | undefined,
): Promise<boolean> {
  if (!viewerId) return false
  const row = await db.prepare('SELECT owner_id, type, minimum_role, delete_at FROM project_boards WHERE id = ?1')
    .bind(boardId).first<BoardVisibilityRow>()
  if (!row || row.delete_at !== 0) return false
  const membership = await db.prepare('SELECT role FROM project_board_members WHERE board_id = ?1 AND user_id = ?2')
    .bind(boardId, viewerId).first<{ role: string }>()
  const minimumRole = (['viewer', 'commenter', 'editor', 'admin'].includes(row.minimum_role)
    ? row.minimum_role
    : '') as ProjectMinimumRole
  const role = effectiveProjectRole({
    ownerId: row.owner_id,
    userId: viewerId,
    boardType: row.type === 'O' ? 'O' : 'P',
    minimumRole,
    memberRole: (membership?.role as ProjectRole | undefined) ?? null,
  })
  return role !== null
}

function insertRelationStatement(
  db: D1Database,
  boardId: string,
  fromCardId: string,
  propertyId: string,
  targetBoardId: string,
  toId: string,
  now: number,
): D1PreparedStatement {
  return db.prepare(
    `INSERT OR IGNORE INTO project_card_relations (board_id, from_card_id, to_card_id, property_id, created_at)
     SELECT ?1, ?2, c.id, ?3, ?4 FROM project_cards c
     WHERE c.id = ?5 AND c.board_id = ?6 AND c.delete_at = 0`,
  ).bind(boardId, fromCardId, propertyId, now, toId, targetBoardId)
}

export function relationEdgeStatements(
  db: D1Database,
  boardId: string,
  fromCardId: string,
  propertyId: string,
  targetBoardId: string,
  rawValue: string,
  now: number,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [
    db.prepare('DELETE FROM project_card_relations WHERE from_card_id = ?1 AND property_id = ?2')
      .bind(fromCardId, propertyId),
  ]
  for (const toId of parseProjectRelationIds(rawValue)) {
    statements.push(insertRelationStatement(db, boardId, fromCardId, propertyId, targetBoardId, toId, now))
  }
  return statements
}

export async function rebuildBoardRelations(
  db: D1Database,
  boardId: string,
  properties: readonly ProjectProperty[],
  now: number,
): Promise<void> {
  const statements: D1PreparedStatement[] = [
    db.prepare('DELETE FROM project_card_relations WHERE board_id = ?1').bind(boardId),
  ]
  for (const [propertyId, targetBoardId] of projectRelationTargets(properties)) {
    const { results } = await db.prepare(
      `SELECT v.card_id, v.value FROM project_card_values v
       JOIN project_cards c ON c.id = v.card_id AND c.board_id = ?1 AND c.delete_at = 0
       WHERE v.property_id = ?2`,
    ).bind(boardId, propertyId).all<{ card_id: string, value: string }>()
    for (const row of results) {
      statements.push(...relationEdgeStatements(db, boardId, row.card_id, propertyId, targetBoardId, row.value, now))
    }
  }
  for (let at = 0; at < statements.length; at += 500) {
    await db.batch(statements.slice(at, at + 500))
  }
}

export async function listRelationOptions(
  db: D1Database,
  targetBoardId: string,
  viewerId: string | undefined,
  limit = 200,
): Promise<ProjectRelationOption[] | null> {
  if (!await projectBoardVisibleTo(db, targetBoardId, viewerId)) return null
  const capped = Math.min(Math.max(limit, 1), PROJECT_LIMITS.cardsPerBoard)
  const { results } = await db.prepare(
    'SELECT id, title FROM project_cards WHERE board_id = ?1 AND delete_at = 0 ORDER BY create_at, id LIMIT ?2',
  ).bind(targetBoardId, capped).all<{ id: string, title: string }>()
  return results.map((row) => ({ id: row.id, title: row.title }))
}

export async function projectRelationBoardIds(db: D1Database, cardId: string): Promise<string[]> {
  const { results } = await db.prepare(
    'SELECT DISTINCT board_id FROM project_card_relations WHERE from_card_id = ?1 OR to_card_id = ?2',
  ).bind(cardId, cardId).all<{ board_id: string }>()
  return results.map((row) => row.board_id)
}

export async function listBackReferences(
  db: D1Database,
  toCardId: string,
  viewerId: string | undefined,
): Promise<ProjectRelationBackReference[]> {
  if (!viewerId) return []
  const { results } = await db.prepare(
    `SELECT r.board_id, r.from_card_id, r.property_id FROM project_card_relations r
     JOIN project_cards c ON c.id = r.from_card_id AND c.delete_at = 0
     WHERE r.to_card_id = ?1 ORDER BY r.board_id, r.from_card_id, r.property_id`,
  ).bind(toCardId).all<{ board_id: string, from_card_id: string, property_id: string }>()
  const references: ProjectRelationBackReference[] = []
  const roles = new Map<string, ProjectRole | null>()
  const propertiesByBoard = new Map<string, Map<string, ProjectProperty>>()
  for (const row of results) {
    if (!roles.has(row.board_id)) roles.set(row.board_id, await projectRoleForBoard(db, row.board_id, viewerId))
    const role = roles.get(row.board_id)
    if (!role) continue
    let properties = propertiesByBoard.get(row.board_id)
    if (!properties) {
      properties = new Map((await readBoardProperties(db, row.board_id)).map((property) => [property.id, property]))
      propertiesByBoard.set(row.board_id, properties)
    }
    const property = properties.get(row.property_id)
    if (!property || !projectPropertyVisibleTo(property, role)) continue
    const card = await db.prepare('SELECT title FROM project_cards WHERE id = ?1 AND delete_at = 0')
      .bind(row.from_card_id).first<{ title: string }>()
    references.push({
      boardId: row.board_id,
      fromCardId: row.from_card_id,
      propertyId: row.property_id,
      title: card?.title ?? null,
      visible: true,
    })
  }
  return references
}

export async function assertProjectRelationValuesBatch(
  db: D1Database,
  properties: readonly ProjectProperty[],
  valuesList: readonly (Record<string, unknown> | undefined)[],
  viewerId: string,
): Promise<void> {
  const byId = new Map(properties.map((property) => [property.id, property]))
  const visible = new Map<string, boolean>()
  const targetsByBoard = new Map<string, Set<string>>()
  for (const values of valuesList) {
    if (!values) continue
    for (const [propertyId, raw] of Object.entries(values)) {
      const property = byId.get(propertyId)
      if (!property || property.type !== 'relation' || raw === null) continue
      const targetBoardId = property.config?.targetBoardId
      if (!targetBoardId) throw ApiError.badRequest('relation property has no target board')
      if (!visible.has(targetBoardId)) visible.set(targetBoardId, await projectBoardVisibleTo(db, targetBoardId, viewerId))
      if (!visible.get(targetBoardId)) throw ApiError.badRequest('relation target board is not visible')
      const ids = projectMultiValueIds(String(raw))
      if (property.config?.multiple !== true && ids.length > 1) {
        throw ApiError.badRequest('relation property is single-valued')
      }
      for (const id of ids) {
        if (!isProjectId(id)) throw ApiError.badRequest('invalid relation target id')
        let set = targetsByBoard.get(targetBoardId)
        if (!set) { set = new Set(); targetsByBoard.set(targetBoardId, set) }
        set.add(id)
      }
    }
  }
  for (const [targetBoardId, targetIds] of targetsByBoard) {
    const ids = [...targetIds]
    for (let offset = 0; offset < ids.length; offset += 90) {
      const chunk = ids.slice(offset, offset + 90)
      const marks = chunk.map((_, index) => `?${index + 2}`).join(', ')
      const { results } = await db.prepare(
        `SELECT id FROM project_cards WHERE board_id = ?1 AND delete_at = 0 AND id IN (${marks})`,
      ).bind(targetBoardId, ...chunk).all<{ id: string }>()
      const found = new Set(results.map((row) => row.id))
      for (const id of chunk) if (!found.has(id)) throw ApiError.badRequest('relation target card does not exist')
    }
  }
}

export async function assertProjectRelationValues(
  db: D1Database,
  properties: readonly ProjectProperty[],
  values: Record<string, unknown> | undefined,
  viewerId: string,
): Promise<void> {
  await assertProjectRelationValuesBatch(db, properties, [values], viewerId)
}

export async function redactHiddenRelations(
  db: D1Database,
  bundle: ProjectBoardBundle,
  viewerId: string | undefined,
  visibleCache?: Map<string, boolean>,
): Promise<void> {
  const relationProperties = bundle.properties.filter(
    (property) => property.type === 'relation' && property.config?.targetBoardId,
  )
  const rollupProperties = bundle.properties.filter(
    (property) => property.type === 'rollup' && property.config?.rollup,
  )
  if (!relationProperties.length && !rollupProperties.length) return
  const byId = new Map(bundle.properties.map((property) => [property.id, property]))
  const externalTargets = new Set<string>()
  for (const property of relationProperties) {
    const target = property.config!.targetBoardId!
    if (target !== bundle.board.id) externalTargets.add(target)
  }
  for (const property of rollupProperties) {
    const relation = byId.get(property.config!.rollup!.relationPropertyId)
    const target = relation?.config?.targetBoardId
    if (target && target !== bundle.board.id) externalTargets.add(target)
  }
  const visible = new Map<string, boolean>()
  for (const target of externalTargets) {
    if (visibleCache?.has(target)) {
      visible.set(target, visibleCache.get(target)!)
      continue
    }
    const allowed = await projectBoardVisibleTo(db, target, viewerId)
    visibleCache?.set(target, allowed)
    visible.set(target, allowed)
  }
  const hidden = new Set<string>()
  for (const property of relationProperties) {
    const target = property.config!.targetBoardId!
    if (target !== bundle.board.id && !visible.get(target)) hidden.add(property.id)
  }
  for (const property of rollupProperties) {
    const relation = byId.get(property.config!.rollup!.relationPropertyId)
    const target = relation?.config?.targetBoardId
    if (target && target !== bundle.board.id && !visible.get(target)) hidden.add(property.id)
  }
  if (!hidden.size) return
  for (const card of bundle.cards) {
    for (const propertyId of hidden) card.values[propertyId] = ''
  }
}
