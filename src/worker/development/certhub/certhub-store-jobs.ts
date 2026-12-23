/** Cert hub usage statistics and job queue methods. */
import { newId } from '../../lib/id'
import type { CerthubAccountView } from '@shared/development/certhub/types'
import { CERTHUB_LIMITS } from '@shared/development/certhub/limits'
import { listAccounts } from './certhub-store-accounts'
import { JOB_SELECT, ORDER_SELECT } from './certhub-store-support'
import type { JobRow, OrderRow } from './certhub-store-support'
export async function countActiveOrders(db: D1Database, userId: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS c FROM development_certhub_orders
    WHERE user_id = ?1 AND deleted_at IS NULL AND status IN
    ('queued','creating_order','awaiting_dns','awaiting_http','validating','ready','finalizing')`)
    .bind(userId).first<{ c: number }>()
  return Number(row?.c ?? 0)
}

export async function countLiveCertificates(db: D1Database, userId: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS c FROM development_certhub_orders
    WHERE user_id = ?1 AND deleted_at IS NULL AND status = 'issued'
      AND (cert_not_after IS NULL OR cert_not_after > ?2)`)
    .bind(userId, Date.now()).first<{ c: number }>()
  return Number(row?.c ?? 0)
}

/**
 * Reserves one unit of a quota counter in a single conditional upsert. Returns false when the
 * counter is already at its limit, so two concurrent requests cannot both pass a read-then-write
 * check.
 */
export async function tryReserveUsage(
  db: D1Database,
  userId: string,
  metric: 'orders_created' | 'attempts' | 'downloads' | 'api_calls',
  period: string,
  limit: number,
): Promise<boolean> {
  const row = await db.prepare(`INSERT INTO development_certhub_usage (user_id, metric, period, value, updated_at)
    VALUES (?1, ?2, ?3, 1, ?4)
    ON CONFLICT(user_id, metric, period) DO UPDATE SET value = value + 1, updated_at = excluded.updated_at
    WHERE development_certhub_usage.value < ?5
    RETURNING value`)
    .bind(userId, metric, period, Date.now(), limit).first<{ value: number }>()
  return Boolean(row)
}

export async function releaseUsage(
  db: D1Database,
  userId: string,
  metric: 'orders_created' | 'attempts' | 'downloads' | 'api_calls',
  period: string,
): Promise<void> {
  await db.prepare(`UPDATE development_certhub_usage SET value = MAX(value - 1, 0), updated_at = ?1
    WHERE user_id = ?2 AND metric = ?3 AND period = ?4`)
    .bind(Date.now(), userId, metric, period).run()
}

export async function incrementUsage(
  db: D1Database,
  userId: string,
  metric: 'orders_created' | 'attempts' | 'downloads' | 'api_calls',
  period: string,
  amount = 1,
): Promise<number> {
  await db.prepare(`INSERT INTO development_certhub_usage (user_id, metric, period, value, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(user_id, metric, period) DO UPDATE SET value = value + ?4, updated_at = ?5`)
    .bind(userId, metric, period, amount, Date.now()).run()
  const row = await db.prepare(`SELECT value FROM development_certhub_usage
    WHERE user_id = ?1 AND metric = ?2 AND period = ?3`).bind(userId, metric, period).first<{ value: number }>()
  return Number(row?.value ?? amount)
}

export async function readUsage(
  db: D1Database,
  userId: string,
  metric: 'orders_created' | 'attempts' | 'downloads' | 'api_calls',
  period: string,
): Promise<number> {
  const row = await db.prepare(`SELECT value FROM development_certhub_usage
    WHERE user_id = ?1 AND metric = ?2 AND period = ?3`).bind(userId, metric, period).first<{ value: number }>()
  return Number(row?.value ?? 0)
}

export async function enqueueJob(
  db: D1Database,
  input: {
    userId: string
    orderId: string
    kind: JobRow['kind']
    runAfter?: number
    priority?: number
  },
): Promise<JobRow> {
  const now = Date.now()
  const job: JobRow = {
    user_id: input.userId,
    id: newId(),
    order_id: input.orderId,
    kind: input.kind,
    status: 'queued',
    priority: input.priority ?? 0,
    run_after: input.runAfter ?? now,
    attempts: 0,
    max_attempts: CERTHUB_LIMITS.jobMaxAttempts,
    lock_owner: null,
    locked_until: null,
    last_error_code: null,
    last_error_message: null,
    created_at: now,
    updated_at: now,
  }
  const row = await db.prepare(`INSERT INTO development_certhub_jobs (
    user_id, id, order_id, kind, status, priority, run_after, attempts, max_attempts, lock_owner,
    locked_until, last_error_code, last_error_message, created_at, updated_at
  ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)
  ON CONFLICT(user_id, order_id, kind) WHERE status IN ('queued','running')
  DO UPDATE SET
    run_after = MIN(development_certhub_jobs.run_after, excluded.run_after),
    priority = MAX(development_certhub_jobs.priority, excluded.priority),
    updated_at = excluded.updated_at
  RETURNING id`)
    .bind(
      job.user_id, job.id, job.order_id, job.kind, job.status, job.priority, job.run_after,
      job.attempts, job.max_attempts, job.lock_owner, job.locked_until, job.last_error_code,
      job.last_error_message, job.created_at, job.updated_at,
    ).first<{ id: string }>()
  return row ? { ...job, id: row.id } : job
}

export async function reapExpiredJobs(db: D1Database): Promise<number> {
  const now = Date.now()
  const result = await db.prepare(`UPDATE development_certhub_jobs
    SET status = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
      lock_owner = NULL,
      locked_until = NULL,
      run_after = CASE WHEN attempts >= max_attempts THEN run_after ELSE ?1 END,
      last_error_code = 'job_lease_expired',
      last_error_message = 'The job lease expired before the worker completed',
      updated_at = ?1
    WHERE status = 'running' AND locked_until IS NOT NULL AND locked_until <= ?1`)
    .bind(now).run()
  return Number(result.meta.changes ?? 0)
}

export async function claimJobs(db: D1Database, owner: string, limit: number): Promise<JobRow[]> {
  const now = Date.now()
  const { results } = await db.prepare(`UPDATE development_certhub_jobs
    SET status = 'running', lock_owner = ?1, locked_until = ?2, attempts = attempts + 1, updated_at = ?3
    WHERE rowid IN (
      SELECT rowid FROM development_certhub_jobs
      WHERE status = 'queued' AND run_after <= ?3
      ORDER BY priority DESC, created_at ASC LIMIT ?4
    ) AND status = 'queued'
    RETURNING ${JOB_SELECT}`)
    .bind(owner, now + CERTHUB_LIMITS.jobLeaseMs, now, limit)
    .all<JobRow>()
  return results
}

export async function claimJobForOrder(
  db: D1Database,
  owner: string,
  userId: string,
  orderId: string,
): Promise<JobRow | null> {
  const now = Date.now()
  return db.prepare(`UPDATE development_certhub_jobs
    SET status = 'running', lock_owner = ?1, locked_until = ?2, attempts = attempts + 1, updated_at = ?3
    WHERE user_id = ?4 AND order_id = ?5 AND kind = 'advance' AND status = 'queued'
    RETURNING ${JOB_SELECT}`)
    .bind(owner, now + CERTHUB_LIMITS.jobLeaseMs, now, userId, orderId)
    .first<JobRow>()
}

/** Put a claimed but never-started job back in the queue without spending an attempt. */
export async function releaseJob(db: D1Database, job: JobRow): Promise<boolean> {
  const result = await db.prepare(`UPDATE development_certhub_jobs
    SET status = 'queued', lock_owner = NULL, locked_until = NULL,
      attempts = MAX(attempts - 1, 0), updated_at = ?1
    WHERE user_id = ?2 AND id = ?3 AND status = 'running' AND lock_owner = ?4`)
    .bind(Date.now(), job.user_id, job.id, job.lock_owner).run()
  return Number(result.meta.changes ?? 0) === 1
}

export async function heartbeatJob(db: D1Database, job: JobRow): Promise<boolean> {
  const now = Date.now()
  const result = await db.prepare(`UPDATE development_certhub_jobs
    SET locked_until = ?1, updated_at = ?1
    WHERE user_id = ?2 AND id = ?3 AND status = 'running' AND lock_owner = ?4`)
    .bind(now + CERTHUB_LIMITS.jobLeaseMs, job.user_id, job.id, job.lock_owner).run()
  return Number(result.meta.changes ?? 0) === 1
}

export async function finishJob(
  db: D1Database,
  job: JobRow,
  outcome: { ok: boolean; errorCode?: string; errorMessage?: string; retryAfterMs?: number },
): Promise<boolean> {
  const now = Date.now()
  if (outcome.ok) {
    const result = await db.prepare(`UPDATE development_certhub_jobs SET status = 'done', lock_owner = NULL,
      locked_until = NULL, last_error_code = NULL, last_error_message = NULL, updated_at = ?1
      WHERE user_id = ?2 AND id = ?3 AND status = 'running' AND lock_owner = ?4`)
      .bind(now, job.user_id, job.id, job.lock_owner).run()
    return Number(result.meta.changes ?? 0) === 1
  }
  const exhausted = job.attempts >= job.max_attempts
  if (exhausted) {
    const result = await db.prepare(`UPDATE development_certhub_jobs SET status = 'dead', lock_owner = NULL,
      locked_until = NULL, last_error_code = ?1, last_error_message = ?2, updated_at = ?3
      WHERE user_id = ?4 AND id = ?5 AND status = 'running' AND lock_owner = ?6`)
      .bind(outcome.errorCode ?? 'job_failed', outcome.errorMessage ?? '', now, job.user_id, job.id, job.lock_owner).run()
    return Number(result.meta.changes ?? 0) === 1
  }
  const backoff = outcome.retryAfterMs ?? Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, job.attempts - 1))
  const result = await db.prepare(`UPDATE development_certhub_jobs SET status = 'queued', lock_owner = NULL,
    locked_until = NULL, run_after = ?1, last_error_code = ?2, last_error_message = ?3, updated_at = ?4
    WHERE user_id = ?5 AND id = ?6 AND status = 'running' AND lock_owner = ?7`)
    .bind(now + backoff, outcome.errorCode ?? 'job_failed', outcome.errorMessage ?? '', now, job.user_id, job.id, job.lock_owner).run()
  return Number(result.meta.changes ?? 0) === 1
}

export async function cancelJobsForOrder(db: D1Database, userId: string, orderId: string): Promise<void> {
  await db.prepare(`UPDATE development_certhub_jobs SET status = 'canceled', lock_owner = NULL,
    locked_until = NULL, updated_at = ?1 WHERE user_id = ?2 AND order_id = ?3 AND status IN ('queued','running')`)
    .bind(Date.now(), userId, orderId).run()
}

export async function listExpiring(db: D1Database, limit: number): Promise<OrderRow[]> {
  const { results } = await db.prepare(`SELECT ${ORDER_SELECT} FROM development_certhub_orders o
    WHERE o.deleted_at IS NULL AND o.status IN ('issued','expired')
      AND o.renew_at IS NOT NULL AND o.renew_at <= ?1
      AND NOT EXISTS (
        SELECT 1 FROM development_certhub_events e
        WHERE e.user_id = o.user_id AND e.order_id = o.id AND e.kind = 'notify.expiring'
      )
    ORDER BY o.renew_at ASC LIMIT ?2`)
    .bind(Date.now(), limit).all<OrderRow>()
  return results
}

export async function listDueRenewals(db: D1Database, limit: number): Promise<OrderRow[]> {
  const { results } = await db.prepare(`SELECT ${ORDER_SELECT} FROM development_certhub_orders o
    WHERE o.deleted_at IS NULL AND o.status IN ('issued','expired') AND o.auto_renew = 1
      AND o.renew_at IS NOT NULL AND o.renew_at <= ?1
      AND o.renew_attempts < ?3
      AND NOT EXISTS (
        SELECT 1 FROM development_certhub_orders n
        WHERE n.user_id = o.user_id AND n.renew_from_order_id = o.id AND n.deleted_at IS NULL
          AND n.status NOT IN ('failed','canceled')
      )
    ORDER BY o.renew_at ASC LIMIT ?2`)
    .bind(Date.now(), limit, CERTHUB_LIMITS.renewMaxAttempts).all<OrderRow>()
  return results
}

export async function listRevokingOrders(db: D1Database, limit: number): Promise<OrderRow[]> {
  const { results } = await db.prepare(`SELECT ${ORDER_SELECT} FROM development_certhub_orders o
    WHERE o.deleted_at IS NULL AND o.status = 'revoking' AND o.updated_at <= ?2
    ORDER BY o.updated_at ASC LIMIT ?1`).bind(limit, Date.now() - 120_000).all<OrderRow>()
  return results
}

export async function listAccountsForUser(db: D1Database, userId: string): Promise<CerthubAccountView[]> {
  const rows = await listAccounts(db, userId)
  return rows.map((row) => ({
    id: row.id,
    ca: row.ca,
    environment: row.environment,
    directoryUrl: row.directory_url,
    accountUrl: row.account_url,
    keyFingerprint: row.key_fingerprint,
    status: row.status,
    lastErrorCode: row.last_error_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
  }))
}
