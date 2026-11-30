import { newId } from '../lib/id'

export async function recordBlogAudit(
  db: D1Database,
  userId: string,
  action: string,
  entity: string,
  entityId: string,
  detail: unknown = {},
  now = Date.now(),
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO blog_audit (id, user_id, action, entity, entity_id, detail, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
    )
    .bind(newId(), userId, action, entity, entityId, JSON.stringify(detail), now)
    .run()
}

export async function listBlogAudit(
  db: D1Database,
  userId: string,
  limit = 50,
): Promise<import('@shared/blog/model').BlogAuditEntry[]> {
  const { results } = await db.prepare(
    `SELECT id, action, entity, entity_id, detail, created_at FROM blog_audit
     WHERE user_id = ?1 ORDER BY created_at DESC, id DESC LIMIT ?2`,
  ).bind(userId, Math.min(Math.max(limit, 1), 200)).all<{
    id: string; action: string; entity: string; entity_id: string; detail: string; created_at: number
  }>()
  return results.map((row) => {
    let detail: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(row.detail) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) detail = parsed as Record<string, unknown>
    } catch {
      detail = {}
    }
    return {
      id: row.id, action: row.action, entity: row.entity, entityId: row.entity_id,
      detail, createdAt: row.created_at,
    }
  })
}

