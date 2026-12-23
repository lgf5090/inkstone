import type { XgetAuditEntry, XgetAuditPage } from '@shared/development/xget/types'
import type { XgetAuditAction } from './schema'

export async function recordXgetAudit(
  db: D1Database,
  entry: { at: number; actor: string; action: XgetAuditAction; detail?: string },
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO development_xget_audit (at, actor, action, detail)
         VALUES (?1, ?2, ?3, ?4)`,
      )
      .bind(entry.at, entry.actor, entry.action, entry.detail ?? '')
      .run()
  } catch (error) {
    console.warn('[inkstone] xget audit write failed', error)
  }
}

const PRUNE_INTERVAL_MS = 3_600_000
const pruneDue = new WeakMap<D1Database, number>()

/** Run the retention delete at most once an hour per database instead of only on settings writes. */
export async function pruneXgetAuditIfDue(db: D1Database, now = Date.now()): Promise<void> {
  const lastPruneAt = pruneDue.get(db) ?? 0
  if (now - lastPruneAt < PRUNE_INTERVAL_MS) return
  pruneDue.set(db, now)
  await pruneXgetAudit(db, now - 365 * 86_400_000)
}

const AUDIT_THROTTLE_MS = 60_000
const MAX_THROTTLED = 1_000
const throttled = new WeakMap<D1Database, Map<string, number>>()

/**
 * A denied request is attacker-controlled, so one audit row per attempt turns a token probe into a
 * D1 write flood. One row per actor and action per minute keeps the trail without the amplification.
 */
export function shouldRecordXgetAudit(
  db: D1Database,
  action: string,
  actor: string,
  now = Date.now(),
): boolean {
  const buckets = throttled.get(db) ?? new Map<string, number>()
  throttled.set(db, buckets)
  const key = `${action}:${actor}`
  const previous = buckets.get(key)
  if (previous !== undefined && now - previous < AUDIT_THROTTLE_MS) return false
  if (buckets.size >= MAX_THROTTLED) {
    for (const [entry, at] of buckets) {
      if (now - at >= AUDIT_THROTTLE_MS) buckets.delete(entry)
    }
    if (buckets.size >= MAX_THROTTLED) {
      const oldest = buckets.keys().next().value
      if (oldest !== undefined) buckets.delete(oldest)
    }
  }
  buckets.set(key, now)
  return true
}

export async function readXgetAudit(
  db: D1Database,
  options: { action?: string | null; limit: number; offset: number },
): Promise<XgetAuditPage> {
  const params: unknown[] = []
  let where = ''
  if (options.action) {
    params.push(options.action)
    where = `WHERE action = ?${params.length}`
  }
  const [rows, totalRow] = await db.batch([
    db
      .prepare(
        `SELECT id, at, actor, action, detail FROM development_xget_audit ${where}
         ORDER BY at DESC, id DESC LIMIT ?${params.length + 1} OFFSET ?${params.length + 2}`,
      )
      .bind(...params, options.limit, options.offset),
    db
      .prepare(`SELECT COUNT(*) AS total FROM development_xget_audit ${where}`)
      .bind(...params),
  ])
  return {
    entries: ((rows?.results ?? []) as unknown as XgetAuditEntry[]),
    total: Number((totalRow?.results?.[0] as { total?: number } | undefined)?.total ?? 0),
  }
}

export async function pruneXgetAudit(db: D1Database, before: number): Promise<void> {
  try {
    await db.prepare('DELETE FROM development_xget_audit WHERE at < ?1').bind(before).run()
  } catch (error) {
    console.warn('[inkstone] xget audit prune failed', error)
  }
}
