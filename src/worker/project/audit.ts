import type { ProjectActivityChange } from '@shared/project/model'
import { newProjectId } from '@shared/project/limits'

export type ProjectAuditEntity = ProjectActivityChange['entity']

export interface ProjectAuditSnapshot {
  entity: ProjectAuditEntity
  id: string
  value: Record<string, unknown> | null
}

const AUDIT_FIELDS: Record<ProjectAuditEntity, readonly string[]> = {
  board: ['title', 'description', 'icon', 'showDescription', 'type', 'minimumRole', 'archived', 'updatedCardProperties', 'deletedCardProperties'],
  card: ['title', 'icon', 'parentId', 'isTemplate', 'contentOrder', 'recurrence', 'completedAt', 'boardId', 'values'],
  comment: ['body'],
  content: ['type', 'title', 'fields'],
  view: ['title', 'viewType', 'fields', 'position'],
}

const MAX_AUDIT_VALUE_CHARS = 2_000
export const MAX_AUDIT_CHANGES = 50

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function serializeAuditValue(value: unknown): string | undefined {
  if (value === undefined) return undefined
  return JSON.stringify(value) ?? 'null'
}

function auditValue(value: unknown): string | null {
  const serialized = serializeAuditValue(value)
  if (serialized === undefined) return null
  if (serialized.length <= MAX_AUDIT_VALUE_CHARS) return serialized
  return JSON.stringify({
    truncated: true,
    length: serialized.length,
    preview: serialized.slice(0, MAX_AUDIT_VALUE_CHARS),
  })
}

function sameValue(left: unknown, right: unknown): boolean {
  return serializeAuditValue(left) === serializeAuditValue(right)
}

function parseAuditValue(raw: string | null): { value?: unknown } {
  if (raw === null) return {}
  try {
    return { value: JSON.parse(raw) as unknown }
  } catch {
    // Rows written before truncation produced legal JSON end with an ellipsis; return that text instead of failing the page.
    return { value: raw }
  }
}

function pushChange(changes: ProjectActivityChange[], change: ProjectActivityChange): void {
  if (!sameValue(change.oldValue, change.newValue)) changes.push(change)
}

export function capProjectAuditChanges(changes: ProjectActivityChange[]): ProjectActivityChange[] {
  if (changes.length <= MAX_AUDIT_CHANGES) return changes
  const kept = changes.slice(0, MAX_AUDIT_CHANGES - 1)
  const dropped = changes.length - kept.length
  const first = changes[0]!
  kept.push({
    entity: first.entity,
    entityId: first.entityId,
    field: 'changes_truncated',
    newValue: { dropped },
  })
  console.warn('[inkstone] project audit changes truncated:', dropped)
  return kept
}

export function diffProjectAuditSnapshot(
  snapshot: ProjectAuditSnapshot,
  patch: unknown,
  next: Record<string, unknown> | null,
  method: string,
): ProjectActivityChange[] {
  const changes: ProjectActivityChange[] = []
  if (method === 'DELETE') {
    pushChange(changes, {
      entity: snapshot.entity,
      entityId: snapshot.id,
      field: 'deleted',
      oldValue: false,
      newValue: true,
    })
    return changes
  }
  if (!isRecord(patch)) return changes
  const before = snapshot.value ?? {}
  for (const field of AUDIT_FIELDS[snapshot.entity]) {
    if (!(field in patch)) continue
    if (field === 'values' && snapshot.entity === 'card') {
      const oldValues = isRecord(before.values) ? before.values : {}
      const newValues = isRecord(next?.values) ? next.values : {}
      const requested = isRecord(patch.values) ? patch.values : {}
      for (const propertyId of Object.keys(requested)) {
        pushChange(changes, {
          entity: snapshot.entity,
          entityId: snapshot.id,
          field: `values.${propertyId}`,
          oldValue: oldValues[propertyId],
          newValue: newValues[propertyId],
        })
      }
      continue
    }
    pushChange(changes, {
      entity: snapshot.entity,
      entityId: snapshot.id,
      field,
      oldValue: before[field],
      newValue: next?.[field],
    })
  }
  return changes
}

export function createProjectAuditChanges(
  entity: ProjectAuditEntity,
  id: string,
  input: unknown,
  next: Record<string, unknown> | null,
): ProjectActivityChange[] {
  if (!isRecord(input)) return []
  const changes: ProjectActivityChange[] = []
  for (const field of AUDIT_FIELDS[entity]) {
    if (!(field in input)) continue
    if (field === 'values' && entity === 'card' && isRecord(input.values)) {
      for (const propertyId of Object.keys(input.values)) {
        pushChange(changes, {
          entity,
          entityId: id,
          field: `values.${propertyId}`,
          newValue: isRecord(next?.values) ? next.values[propertyId] : input.values[propertyId],
        })
      }
      continue
    }
    pushChange(changes, { entity, entityId: id, field, newValue: next && field in next ? next[field] : input[field] })
  }
  return changes
}

export async function recordProjectActivityChanges(
  db: D1Database,
  activityId: string,
  boardId: string,
  actorId: string,
  changes: readonly ProjectActivityChange[],
  now: number,
): Promise<void> {
  if (changes.length === 0) return
  const stored = capProjectAuditChanges([...changes])
  await db.batch(stored.map((change) => db.prepare(
    `INSERT INTO project_activity_changes
      (id, activity_id, board_id, actor_id, entity_type, entity_id, field_key, old_value, new_value, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
  ).bind(
    newProjectId('activity'), activityId, boardId, actorId, change.entity, change.entityId,
    change.field, auditValue(change.oldValue), auditValue(change.newValue), now,
  )))
}

export async function listProjectActivityChanges(
  db: D1Database,
  activityIds: readonly string[],
): Promise<Map<string, ProjectActivityChange[]>> {
  const grouped = new Map<string, ProjectActivityChange[]>()
  for (let offset = 0; offset < activityIds.length; offset += 90) {
    const ids = activityIds.slice(offset, offset + 90)
    if (ids.length === 0) continue
    const placeholders = ids.map((_, index) => `?${index + 1}`).join(',')
    const { results } = await db.prepare(
      `SELECT activity_id, entity_type, entity_id, field_key, old_value, new_value
       FROM project_activity_changes WHERE activity_id IN (${placeholders}) ORDER BY created_at, id`,
    ).bind(...ids).all<{
      activity_id: string
      entity_type: ProjectAuditEntity
      entity_id: string
      field_key: string
      old_value: string | null
      new_value: string | null
    }>()
    for (const row of results) {
      const list = grouped.get(row.activity_id) ?? []
      const oldValue = parseAuditValue(row.old_value)
      const newValue = parseAuditValue(row.new_value)
      list.push({
        entity: row.entity_type,
        entityId: row.entity_id,
        field: row.field_key,
        ...('value' in oldValue ? { oldValue: oldValue.value } : {}),
        ...('value' in newValue ? { newValue: newValue.value } : {}),
      })
      grouped.set(row.activity_id, list)
    }
  }
  return grouped
}
