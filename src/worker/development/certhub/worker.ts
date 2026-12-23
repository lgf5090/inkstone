import type { Env } from '../../env'
import { newId } from '../../lib/id'
import { CERTHUB_LIMITS } from '@shared/development/certhub/limits'
import { advanceOrder, recordRenewalFailure, renewOrder, revokeOrder } from './state-machine'
import { cleanupOrderDnsRecords } from './state-machine-providers'
import { redactError } from './redact'
import {
  appendEvent,
  claimJobForOrder,
  claimJobs,
  enqueueJob,
  finishJob,
  heartbeatJob,
  listDomains,
  listDueRenewals,
  listExpiring,
  listRevokingOrders,
  pruneEvents,
  readConfig,
  releaseJob,
  reapExpiredJobs,
  updateOrder,
  type JobRow,
  type OrderRow,
} from './store'
import { notifyCerthub, retryPendingNotifications } from './notify'
import { certhubMetric } from './metrics'
import { assertCerthubTestOverridesAllowed } from './environment-guard'

async function runJob(env: Env, db: D1Database, job: JobRow): Promise<void> {
  const heartbeat = setInterval(() => {
    void heartbeatJob(db, job).catch((error) => {
      console.warn('[certhub] job heartbeat failed:', error instanceof Error ? error.name : 'unknown')
    })
  }, Math.max(1_000, Math.floor(CERTHUB_LIMITS.jobLeaseMs / 3)))
  try {
    const result = await advanceOrder(env, db, job.user_id, job.order_id, 'system')
    if (result.retryAfterMs > 0) {
      // Waiting for DNS is not a failed attempt. Counting it against `max_attempts` used to kill the
      // job after eight wakes — about forty minutes — which is the moment a waiting order froze for
      // good. A fresh job carries the next wake, so polling continues without a failure budget.
      if (result.blocked === 'dns_provider_missing' || result.order.status === 'awaiting_dns') {
        if (await finishJob(db, job, { ok: true })) {
          await enqueueJob(db, { userId: job.user_id, orderId: job.order_id, kind: 'advance', runAfter: Date.now() + result.retryAfterMs })
        }
        return
      }
      await finishJob(db, job, { ok: false, errorCode: 'retry_later', errorMessage: 'The order is not ready yet', retryAfterMs: result.retryAfterMs })
      return
    }
    await finishJob(db, job, { ok: true })
  } catch (error) {
    const redacted = redactError(error)
    const message = redacted.message || 'The certificate job failed'
    const exhausted = job.attempts >= job.max_attempts
    const finished = await finishJob(db, job, {
      ok: false,
      errorCode: 'job_failed',
      errorMessage: message,
    })
    if (exhausted && finished) {
      await updateOrder(db, job.user_id, job.order_id, {
        status: 'failed',
        failure_code: 'job_failed',
        failure_message: message,
        updated_at: Date.now(),
      })
      await appendEvent(db, {
        userId: job.user_id,
        orderId: job.order_id,
        actor: 'system',
        kind: 'job.dead',
        level: 'error',
        messageCode: 'job.dead',
        detail: { errorCode: redacted.code || 'job_failed', message },
      })
    }
  } finally {
    clearInterval(heartbeat)
  }
}

const JOB_CONCURRENCY = 4
const TICK_JOB_BUDGET_MS = 25_000

async function runBounded<T>(items: T[], concurrency: number, run: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0
  const lane = async () => {
    while (cursor < items.length) {
      const item = items[cursor]!
      cursor += 1
      try {
        await run(item)
      } catch (error) {
        console.warn('[certhub] background item failed:', error instanceof Error ? error.name : 'unknown')
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, lane))
}

async function runClaimedJobs(env: Env, db: D1Database, jobs: JobRow[], startedAt: number): Promise<void> {
  await runBounded(jobs, JOB_CONCURRENCY, async (job) => {
    if (Date.now() - startedAt >= TICK_JOB_BUDGET_MS) {
      await releaseJob(db, job)
      return
    }
    await runJob(env, db, job)
  })
}

export async function kickOrder(env: Env, db: D1Database, userId: string, orderId: string): Promise<void> {
  const owner = `kick:${newId()}`
  const job = await claimJobForOrder(db, owner, userId, orderId)
  if (!job) return
  await runJob(env, db, job)
}

async function expireCertificates(env: Env, db: D1Database): Promise<void> {
  const now = Date.now()
  const { results } = await db.prepare(`SELECT user_id, id, ca, cert_not_after FROM development_certhub_orders
    WHERE status = 'issued' AND cert_not_after IS NOT NULL AND cert_not_after <= ?1 AND deleted_at IS NULL
    LIMIT ?2`).bind(now, 100).all<{ user_id: string; id: string; ca: OrderRow['ca']; cert_not_after: number }>()
  await runBounded(results, JOB_CONCURRENCY, async (row) => {
    await updateOrder(db, row.user_id, row.id, { status: 'expired', updated_at: now })
    await cleanupOrderDnsRecords(env, db, row.user_id, row.id)
    await appendEvent(db, {
      userId: row.user_id,
      orderId: row.id,
      actor: 'system',
      kind: 'cert.expired',
      level: 'warn',
      messageCode: 'cert.expired',
      detail: { notAfter: row.cert_not_after },
    })
    const domains = await listDomains(db, row.user_id, row.id)
    await notifyCerthub(env, db, {
      userId: row.user_id,
      orderId: row.id,
      event: 'expired',
      ca: row.ca,
      domains: domains.map((domain) => (domain.wildcard === 1 ? `*.${domain.name}` : domain.name)),
      notAfter: row.cert_not_after,
    })
  })
}

async function renewCertificates(env: Env, db: D1Database): Promise<void> {
  await runBounded(await listExpiring(db, CERTHUB_LIMITS.renewScanPerTick), JOB_CONCURRENCY, async (order) => {
    const domains = await listDomains(db, order.user_id, order.id)
    await notifyCerthub(env, db, {
      userId: order.user_id,
      orderId: order.id,
      event: 'expiring',
      ca: order.ca,
      domains: domains.map((domain) => (domain.wildcard === 1 ? `*.${domain.name}` : domain.name)),
      notAfter: order.cert_not_after,
    })
  })
  await runBounded(await listDueRenewals(db, CERTHUB_LIMITS.renewScanPerTick), 2, async (order) => {
    try {
      await renewOrder(env, db, order.user_id, order.id)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'renewal failed'
      await recordRenewalFailure(env, db, order.user_id, order.id, message)
    }
  })
}

async function recoverRevokingOrders(env: Env, db: D1Database): Promise<void> {
  await runBounded(await listRevokingOrders(db, 10), JOB_CONCURRENCY, async (order) => {
    await revokeOrder(env, db, order.user_id, order.id, order.revoke_reason ?? 0, 'system')
  })
}

async function cleanup(db: D1Database): Promise<void> {
  const before = Date.now() - CERTHUB_LIMITS.eventRetentionDays * 86_400_000
  await pruneEvents(db, before, CERTHUB_LIMITS.cleanupPerTick)
  // DELETE ... LIMIT is an SQLite extension this deployment cannot rely on, so the cap lives on a
  // SELECT subquery: the oldest finished jobs go first and the batch stays bounded per tick.
  await db.prepare(`DELETE FROM development_certhub_jobs WHERE id IN (
    SELECT id FROM development_certhub_jobs
    WHERE status IN ('done','failed','dead','canceled') AND updated_at < ?1
    ORDER BY updated_at LIMIT 500
  )`).bind(Date.now() - 30 * 86_400_000).run()
}

export async function runCerthubTick(env: Env, scheduledTime: number): Promise<void> {
  void scheduledTime
  const tickStartedAt = Date.now()
  let claimedCount = 0
  try {
    assertCerthubTestOverridesAllowed(env)
    const config = await readConfig(env.DB)
    await reapExpiredJobs(env.DB)
    const owner = `cron:${newId()}`
    const startedAt = Date.now()
    const jobs = await claimJobs(env.DB, owner, config.jobBatchSize)
    claimedCount = jobs.length
    await runClaimedJobs(env, env.DB, jobs, startedAt)
    await expireCertificates(env, env.DB)
    await recoverRevokingOrders(env, env.DB)
    await renewCertificates(env, env.DB)
    await retryPendingNotifications(env, env.DB)
    await cleanup(env.DB)
    certhubMetric('info', 'tick', { ok: true, jobs: claimedCount, durationMs: Date.now() - tickStartedAt })
  } catch (reason) {
    certhubMetric('error', 'tick', {
      ok: false,
      jobs: claimedCount,
      durationMs: Date.now() - tickStartedAt,
      errorName: reason instanceof Error ? reason.name : 'unknown',
    })
    throw reason
  }
}
