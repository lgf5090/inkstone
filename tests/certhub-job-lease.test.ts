import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import {
  claimJobs,
  enqueueJob,
  finishJob,
  heartbeatJob,
  reapExpiredJobs,
} from '../src/worker/development/certhub/store'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

afterEach(() => sqlite.close())

async function expiredJob(attempts = 1) {
  const job = await enqueueJob(db, { userId: 'user-1', orderId: 'order-1', kind: 'advance' })
  await db.prepare(`UPDATE development_certhub_jobs
    SET status = 'running', lock_owner = 'old-worker', locked_until = ?1, attempts = ?2
    WHERE user_id = ?3 AND id = ?4`)
    .bind(Date.now() - 1_000, attempts, job.user_id, job.id).run()
  return job
}

function jobRow(id: string) {
  return sqlite.prepare(`SELECT status, lock_owner, attempts, last_error_code
    FROM development_certhub_jobs WHERE id = ?`).get(id) as {
      status: string
      lock_owner: string | null
      attempts: number
      last_error_code: string | null
    }
}

describe('certificate job leases', () => {
  it('requeues an expired lease once and lets the new owner finish it', async () => {
    const old = await expiredJob()

    expect(await reapExpiredJobs(db)).toBe(1)
    expect(jobRow(old.id)).toMatchObject({ status: 'queued', lock_owner: null, attempts: 1, last_error_code: 'job_lease_expired' })

    const claimed = await claimJobs(db, 'new-worker', 1)
    expect(claimed).toHaveLength(1)
    expect(claimed[0]?.attempts).toBe(2)
    expect(await heartbeatJob(db, claimed[0]!)).toBe(true)
    expect(await finishJob(db, claimed[0]!, { ok: true })).toBe(true)
    expect(jobRow(old.id)).toMatchObject({ status: 'done', lock_owner: null })

    expect(await reapExpiredJobs(db)).toBe(0)
    expect(await claimJobs(db, 'another-worker', 1)).toHaveLength(0)
  })

  it('does not let a stale owner heartbeat or finish after recovery', async () => {
    const old = await expiredJob()
    await reapExpiredJobs(db)
    const current = (await claimJobs(db, 'new-worker', 1))[0]!

    expect(await heartbeatJob(db, { ...current, lock_owner: 'old-worker' })).toBe(false)
    expect(await finishJob(db, { ...current, lock_owner: 'old-worker' }, { ok: true })).toBe(false)
    expect(jobRow(old.id)).toMatchObject({ status: 'running', lock_owner: 'new-worker' })
  })

  it('leaves a running job with a live lease untouched', async () => {
    const job = await enqueueJob(db, { userId: 'user-1', orderId: 'order-1', kind: 'advance' })
    await db.prepare(`UPDATE development_certhub_jobs
      SET status = 'running', lock_owner = 'worker', locked_until = ?1
      WHERE user_id = ?2 AND id = ?3`)
      .bind(Date.now() + 60_000, job.user_id, job.id).run()

    expect(await reapExpiredJobs(db)).toBe(0)
    expect(jobRow(job.id)).toMatchObject({ status: 'running', lock_owner: 'worker' })
  })

  it('marks an exhausted recovered lease dead instead of looping forever', async () => {
    const old = await expiredJob(8)

    expect(await reapExpiredJobs(db)).toBe(1)
    expect(jobRow(old.id)).toMatchObject({ status: 'dead', lock_owner: null, attempts: 8 })
    expect(await claimJobs(db, 'new-worker', 1)).toHaveLength(0)
  })
})