/** Icon library job queue and progress methods. */
import type { IconJob, IconJobItem } from '@shared/development/icons/types'
import { ICON_JOB_LEASE_MS, ICON_JOB_LEGACY_TIMEOUT_MS, ICON_JOB_MAX_ITEMS, ICON_SPRITE_MAX_ASSETS } from '@shared/development/icons/limits'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { ensureSettings, nullableNumber, number, text, usageFor } from './icons-store-support'
import type { Row } from './icons-store-support'
export function jobRow(row: Row): IconJob {
  return {
    id: text(row.id),
    kind: text(row.kind, 'png') as IconJob['kind'],
    status: text(row.status, 'queued') as IconJob['status'],
    mode: text(row.execution, 'browser') === 'queue' ? 'queue' : 'browser',
    options: JSON.parse(text(row.options_json, '{}')) as IconJob['options'],
    totalItems: number(row.total_items),
    processedItems: number(row.processed_items),
    failedItems: number(row.failed_items),
    error: text(row.error),
    manifestUrl: text(row.manifest_key) ? `/api/development/icons/jobs/${text(row.id)}/manifest` : null,
    createdAt: number(row.created_at),
    updatedAt: number(row.updated_at),
    startedAt: nullableNumber(row.started_at),
    finishedAt: nullableNumber(row.finished_at),
  }
}

export async function createJob(
  db: D1Database,
  userId: string,
  assetIds: string[],
  options: IconJob['options'],
  execution: 'queue' | 'browser',
): Promise<IconJob> {
  const settings = await ensureSettings(db, userId)
  if (assetIds.length > settings.batchLimit || assetIds.length > ICON_JOB_MAX_ITEMS) throw ApiError.badRequest('The batch limit was exceeded')
  const uniqueIds = [...new Set(assetIds)]
  if (uniqueIds.length !== assetIds.length) throw ApiError.badRequest('The batch repeats an icon')
  let ownedCount = 0
  for (let index = 0; index < uniqueIds.length; index += 90) {
    const slice = uniqueIds.slice(index, index + 90)
    const marks = slice.map((_, offset) => `?${offset + 2}`).join(', ')
    const owned = await db.prepare(
      `SELECT COUNT(*) AS n FROM development_icons_assets WHERE user_id=?1 AND deleted_at IS NULL AND id IN (${marks})`,
    ).bind(userId, ...slice).first<{ n: number }>()
    ownedCount += Number(owned?.n ?? 0)
  }
  if (ownedCount !== uniqueIds.length) throw ApiError.notFound('An icon in this task was not found')
  if (options.kind === 'sprite_svg' || options.kind === 'sprite_png') {
    if (assetIds.length > ICON_SPRITE_MAX_ASSETS) throw ApiError.badRequest('The sprite asset limit was exceeded')
  }
  const usage = await usageFor(db, userId)
  if (usage.overQuota) throw new ApiError(413, 'icons_quota_exceeded', 'The icon storage quota is exceeded')
  const now = Date.now()
  await expireStaleJobs(db, userId, now)
  const running = await db.prepare(
    `SELECT id FROM development_icons_jobs WHERE user_id = ?1 AND status IN ('queued','running') LIMIT 1`,
  ).bind(userId).first<{ id: string }>()
  if (running) throw new ApiError(409, 'icons_job_conflict', 'Another conversion task is still running')
  const id = newId()
  await db.prepare(
    `INSERT INTO development_icons_jobs (user_id, id, kind, status, execution, options_json, total_items, created_at, updated_at, lease_expires_at)
     VALUES (?1, ?2, ?3, 'queued', ?4, ?5, ?6, ?7, ?7, ?8)`,
  ).bind(userId, id, options.kind, execution, JSON.stringify(options), assetIds.length, now, now + ICON_JOB_LEASE_MS).run()
  for (let index = 0; index < assetIds.length; index += 50) {
    const slice = assetIds.slice(index, index + 50)
    await db.batch(slice.map((assetId) => db.prepare(
      `INSERT OR IGNORE INTO development_icons_job_items (user_id, job_id, asset_id, status, updated_at)
       VALUES (?1, ?2, ?3, 'queued', ?4)`,
    ).bind(userId, id, assetId, now)))
  }
  return jobRow({
    id,
    kind: options.kind,
    status: 'queued',
    execution,
    options_json: JSON.stringify(options),
    total_items: assetIds.length,
    created_at: now,
    updated_at: now,
  })
}

export async function expireStaleJobs(db: D1Database, userId: string, now = Date.now()): Promise<number> {
  const rows = await db.prepare(
    `SELECT id FROM development_icons_jobs
      WHERE user_id = ?1 AND status IN ('queued','running')
        AND ((lease_expires_at IS NOT NULL AND lease_expires_at < ?2) OR (lease_expires_at IS NULL AND updated_at < ?3))`,
  ).bind(userId, now, now - ICON_JOB_LEGACY_TIMEOUT_MS).all<{ id: string }>()
  const ids = (rows.results ?? []).map((row) => text(row.id))
  for (const id of ids) {
    await db.batch([
      db.prepare(
        `UPDATE development_icons_jobs SET status='failed', error='The conversion task expired before it finished', updated_at=?3, finished_at=?3
          WHERE user_id = ?1 AND id = ?2 AND status IN ('queued','running')`,
      ).bind(userId, id, now),
      db.prepare(
        `UPDATE development_icons_job_items SET status='failed', error='The conversion task expired', updated_at=?3
          WHERE user_id = ?1 AND job_id = ?2 AND status IN ('queued','running')`,
      ).bind(userId, id, now),
    ])
  }
  return ids.length
}

export async function touchJobLease(db: D1Database, userId: string, id: string): Promise<void> {
  const now = Date.now()
  await db.prepare(
    `UPDATE development_icons_jobs SET lease_expires_at = ?3, updated_at = ?4
      WHERE user_id = ?1 AND id = ?2 AND status IN ('queued','running')`,
  ).bind(userId, id, now + ICON_JOB_LEASE_MS, now).run()
}

export async function heartbeatJob(db: D1Database, userId: string, id: string): Promise<IconJob['status']> {
  const row = await db.prepare(`SELECT status FROM development_icons_jobs WHERE user_id = ?1 AND id = ?2`).bind(userId, id).first<Row>()
  if (!row) throw ApiError.notFound('The conversion task was not found')
  const status = text(row.status, 'queued') as IconJob['status']
  if (status === 'queued' || status === 'running') await touchJobLease(db, userId, id)
  return status
}

export async function listJobs(db: D1Database, userId: string): Promise<IconJob[]> {
  await expireStaleJobs(db, userId)
  const rows = await db.prepare(
    `SELECT * FROM development_icons_jobs WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 20`,
  ).bind(userId).all<Row>()
  return (rows.results ?? []).map(jobRow)
}

export async function getJob(db: D1Database, userId: string, id: string): Promise<IconJob> {
  const row = await db.prepare(`SELECT * FROM development_icons_jobs WHERE user_id = ?1 AND id = ?2`).bind(userId, id).first<Row>()
  if (!row) throw ApiError.notFound('The conversion task was not found')
  return jobRow(row)
}

export interface JobAssetRow {
  id: string
  name: string
  format: string
  mime: string
  r2Key: string
  sha256: string
  width: number | null
  height: number | null
  collectionId: string | null
  license: string
  author: string
  sourceUrl: string
}

export async function getJobAssets(db: D1Database, userId: string, jobId: string, onlyPending = true): Promise<JobAssetRow[]> {
  const rows = await db.prepare(
    `SELECT a.id, a.name, a.format, a.mime, a.r2_key, a.sha256, a.width, a.height,
            a.collection_id, a.license, a.author, a.source_url, i.status
       FROM development_icons_job_items i
       JOIN development_icons_assets a ON a.user_id = i.user_id AND a.id = i.asset_id
      WHERE i.user_id = ?1 AND i.job_id = ?2${onlyPending ? ` AND i.status IN ('queued','running')` : ''}
      ORDER BY a.name_key, a.id`,
  ).bind(userId, jobId).all<Row>()
  return (rows.results ?? []).map((row) => ({
    id: text(row.id),
    name: text(row.name),
    format: text(row.format, 'svg'),
    mime: text(row.mime),
    r2Key: text(row.r2_key),
    sha256: text(row.sha256),
    width: nullableNumber(row.width),
    height: nullableNumber(row.height),
    collectionId: typeof row.collection_id === 'string' ? row.collection_id : null,
    license: text(row.license),
    author: text(row.author),
    sourceUrl: text(row.source_url),
  }))
}

export async function getAssetsByIds(db: D1Database, userId: string, ids: readonly string[]): Promise<JobAssetRow[]> {
  if (!ids.length) return []
  const rows: Row[] = []
  for (let index = 0; index < ids.length; index += 90) {
    const slice = ids.slice(index, index + 90)
    const marks = slice.map((_, offset) => `?${offset + 2}`).join(', ')
    const page = await db.prepare(
      `SELECT id, name, format, mime, r2_key, sha256, width, height, collection_id, license, author, source_url
         FROM development_icons_assets WHERE user_id = ?1 AND deleted_at IS NULL AND id IN (${marks}) ORDER BY name_key, id`,
    ).bind(userId, ...slice).all<Row>()
    rows.push(...(page.results ?? []))
  }
  return rows.map((row) => ({
    id: text(row.id),
    name: text(row.name),
    format: text(row.format, 'svg'),
    mime: text(row.mime),
    r2Key: text(row.r2_key),
    sha256: text(row.sha256),
    width: nullableNumber(row.width),
    height: nullableNumber(row.height),
    collectionId: typeof row.collection_id === 'string' ? row.collection_id : null,
    license: text(row.license),
    author: text(row.author),
    sourceUrl: text(row.source_url),
  }))
}

export async function getJobItems(db: D1Database, userId: string, id: string): Promise<IconJobItem[]> {
  const rows = await db.prepare(
    `SELECT asset_id, status, outputs_json, attempts, error FROM development_icons_job_items WHERE user_id = ?1 AND job_id = ?2`,
  ).bind(userId, id).all<Row>()
  return (rows.results ?? []).map((row) => ({
    assetId: text(row.asset_id),
    status: text(row.status, 'queued') as IconJobItem['status'],
    outputs: JSON.parse(text(row.outputs_json, '{}')) as Record<string, string>,
    attempts: number(row.attempts),
    error: text(row.error),
  }))
}

export async function markJobRunning(db: D1Database, userId: string, id: string): Promise<void> {
  const now = Date.now()
  await db.prepare(
    `UPDATE development_icons_jobs SET status='running', started_at=COALESCE(started_at, ?3), lease_expires_at=?4, updated_at=?3
      WHERE user_id=?1 AND id=?2 AND status='queued'`,
  ).bind(userId, id, now, now + ICON_JOB_LEASE_MS).run()
}

export async function setJobItemOutcome(
  db: D1Database,
  userId: string,
  jobId: string,
  assetId: string,
  status: IconJobItem['status'],
  outputs: Record<string, string>,
  error = '',
): Promise<void> {
  const now = Date.now()
  await db.prepare(
    `UPDATE development_icons_job_items
        SET status=?4, outputs_json=?5, error=?6, attempts=attempts+1, updated_at=?7
      WHERE user_id=?1 AND job_id=?2 AND asset_id=?3 AND (?4='skipped' OR status<>'skipped')`,
  ).bind(userId, jobId, assetId, status, JSON.stringify(outputs), error, now).run()
}

export async function recordJobOutput(
  db: D1Database,
  userId: string,
  jobId: string,
  assetId: string,
  name: string,
  r2Key: string,
  bytes: number,
  sha256: string,
): Promise<void> {
  await db.prepare(
    `INSERT INTO development_icons_job_outputs (user_id, job_id, asset_id, name, r2_key, bytes, sha256, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT(user_id, job_id, asset_id, name) DO UPDATE SET
       r2_key=excluded.r2_key, bytes=excluded.bytes, sha256=excluded.sha256, created_at=excluded.created_at`,
  ).bind(userId, jobId, assetId, name, r2Key, bytes, sha256, Date.now()).run()
}

export async function syncJobProgress(db: D1Database, userId: string, id: string): Promise<{ done: number; failed: number; skipped: number; pending: number }> {
  const row = await db.prepare(
    `SELECT
       SUM(CASE WHEN status='done' THEN 1 ELSE 0 END) AS done,
       SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
       SUM(CASE WHEN status='skipped' THEN 1 ELSE 0 END) AS skipped,
       SUM(CASE WHEN status IN ('queued','running') THEN 1 ELSE 0 END) AS pending
     FROM development_icons_job_items WHERE user_id=?1 AND job_id=?2`,
  ).bind(userId, id).first<Row>()
  const counts = {
    done: number(row?.done),
    failed: number(row?.failed),
    skipped: number(row?.skipped),
    pending: number(row?.pending),
  }
  await db.prepare(
    `UPDATE development_icons_jobs SET processed_items=?3, failed_items=?4, updated_at=?5 WHERE user_id=?1 AND id=?2`,
  ).bind(userId, id, counts.done, counts.failed, Date.now()).run()
  return counts
}

export async function finishJobIfComplete(
  db: D1Database,
  userId: string,
  id: string,
  manifestKey: string,
): Promise<IconJob['status'] | null> {
  const counts = await syncJobProgress(db, userId, id)
  if (counts.pending > 0) return null
  const job = await getJob(db, userId, id)
  const status: IconJob['status'] = job.status === 'canceled'
    ? 'canceled'
    : counts.done > 0 && counts.failed > 0
      ? 'partial'
      : counts.done > 0
        ? 'done'
        : counts.failed > 0
          ? 'failed'
          : 'canceled'
  const now = Date.now()
  await db.prepare(
    `UPDATE development_icons_jobs SET status=?3, manifest_key=?4, lease_expires_at=NULL, updated_at=?5, finished_at=?5 WHERE user_id=?1 AND id=?2`,
  ).bind(userId, id, status, manifestKey, now).run()
  return status
}

export async function requestJobCancel(db: D1Database, userId: string, id: string): Promise<void> {
  const job = await getJob(db, userId, id)
  if (!['queued', 'running'].includes(job.status)) {
    throw new ApiError(409, 'icons_job_conflict', 'The conversion task is already finished')
  }
  const now = Date.now()
  const results = await db.batch([
    db.prepare(`UPDATE development_icons_jobs SET cancel_requested=1, updated_at=?3 WHERE user_id=?1 AND id=?2`).bind(userId, id, now),
    db.prepare(
      `UPDATE development_icons_job_items SET status='skipped', updated_at=?3
        WHERE user_id=?1 AND job_id=?2 AND status IN ('queued','running')`,
    ).bind(userId, id, now),
    db.prepare(
      `UPDATE development_icons_jobs SET status=CASE WHEN status IN ('queued','running') THEN 'canceled' ELSE status END,
         manifest_key='', lease_expires_at=NULL, finished_at=CASE WHEN status IN ('queued','running') THEN ?3 ELSE finished_at END, updated_at=?3
        WHERE user_id=?1 AND id=?2`,
    ).bind(userId, id, now),
  ])
  if (!results[results.length - 1]?.meta.changes) throw new ApiError(409, 'icons_job_conflict', 'The conversion task could not be canceled')
  await syncJobProgress(db, userId, id)
}

export async function resetJobForRetry(db: D1Database, userId: string, id: string): Promise<void> {
  const job = await getJob(db, userId, id)
  if (!['failed', 'partial', 'canceled'].includes(job.status)) {
    throw new ApiError(409, 'icons_job_conflict', 'Only a failed, partial or canceled task can be retried')
  }
  const retryable = await db.prepare(
    `SELECT COUNT(*) AS n FROM development_icons_job_items WHERE user_id=?1 AND job_id=?2 AND status IN ('failed','skipped')`,
  ).bind(userId, id).first<{ n: number }>()
  if (!Number(retryable?.n ?? 0)) throw new ApiError(409, 'icons_job_conflict', 'The conversion task has no retryable items')
  const now = Date.now()
  const results = await db.batch([
    db.prepare(
      `UPDATE development_icons_job_items SET status='queued', error='', updated_at=?3
        WHERE user_id=?1 AND job_id=?2 AND status IN ('failed','skipped')`,
    ).bind(userId, id, now),
    db.prepare(
      `UPDATE development_icons_jobs SET status='queued', cancel_requested=0, error='', manifest_key='', finished_at=NULL,
         lease_expires_at=?3, updated_at=?4
        WHERE user_id=?1 AND id=?2 AND status IN ('failed','partial','canceled')`,
    ).bind(userId, id, now + ICON_JOB_LEASE_MS, now),
  ])
  if (!results[1]?.meta.changes) throw new ApiError(409, 'icons_job_conflict', 'The conversion task could not be retried')
  await syncJobProgress(db, userId, id)
}

export async function jobOutputRows(db: D1Database, userId: string, jobId: string): Promise<{ assetId: string; name: string; r2Key: string; bytes: number }[]> {
  const rows = await db.prepare(
    `SELECT asset_id, name, r2_key, bytes FROM development_icons_job_outputs WHERE user_id=?1 AND job_id=?2 ORDER BY asset_id, name`,
  ).bind(userId, jobId).all<Row>()
  return (rows.results ?? []).map((row) => ({
    assetId: text(row.asset_id),
    name: text(row.name),
    r2Key: text(row.r2_key),
    bytes: number(row.bytes),
  }))
}

export async function setJobStatus(db: D1Database, userId: string, id: string, status: IconJob['status'], error = ''): Promise<void> {
  const now = Date.now()
  await db.prepare(
    `UPDATE development_icons_jobs SET status=?3, error=?4, updated_at=?5,
       lease_expires_at=CASE WHEN ?3 IN ('done','partial','failed','canceled') THEN NULL ELSE lease_expires_at END,
       started_at=CASE WHEN ?3='running' THEN COALESCE(started_at, ?5) ELSE started_at END,
       finished_at=CASE WHEN ?3 IN ('done','partial','failed','canceled') THEN ?5 ELSE finished_at END
     WHERE user_id=?1 AND id=?2`,
  ).bind(userId, id, status, error, now).run()
}
