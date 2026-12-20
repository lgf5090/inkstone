/**
 * Scheduled Cloudflare maintenance: four task kinds a reader can put on a cron.
 *
 * The reference module wrote the rows and never ran them; here the platform's every-minute trigger
 * calls `runDueCloudflareTasks`, which finds the tasks whose expression includes this minute and runs
 * them one by one. Every run is recorded, including a refusal — a task that silently stops is worse
 * than one that fails loudly.
 *
 * Each executor is deliberately bounded: a Worker request (and the cron tick) has a finite budget, so
 * a cleanup deletes at most a batch and the next fire continues. The bound is part of the contract,
 * and the detail line says what was done.
 */
import type { Env } from '../env'
import { newId } from '../lib/id'
import { cfFetch, cfFetchRaw, upstreamApiError, type CloudflareAuth } from './cf-api'
import { createSubrequestBudget, type SubrequestBudget } from './budget'
import { assertNotDemo, loadAccount } from './accounts'
import { createAuditLog } from './audit'
import { cronMatches, isValidCron } from './cron'
import { quotaSummary, syncQuotaFromCloudflare } from './quota'
import { utcDay } from './usage'

export const TASK_TYPES = ['quota_report', 'kv_cleanup', 'd1_backup', 'r2_cleanup'] as const
export type CloudflareTaskType = typeof TASK_TYPES[number]

export interface CloudflareTask {
  id: string
  user_id: string
  name: string
  type: CloudflareTaskType
  cron: string
  config: string | null
  enabled: number
  created_at: number
  updated_at: number
}

export interface TaskConfig {
  account_id?: string
  namespace_id?: string
  database_id?: string
  bucket?: string
  key_prefix?: string
  prefix?: string
  max_age_days?: number
}

export interface TaskExecution {
  id: string
  task_id: string
  status: 'running' | 'success' | 'error'
  detail: string | null
  started_at: number
  finished_at: number | null
}

const CLEANUP_BATCH = 100
const KV_BATCH = 1000
/**
 * Upstream calls one task execution may spend. A free-plan Worker invocation allows 50
 * subrequests, and crossing the cap fails the whole run mid-way; stopping at the budget instead
 * leaves a recorded "continues next run" execution rather than a half-done error.
 */
const TASK_SUBREQUEST_BUDGET = 40
/** One page of a D1 table; the backup walks pages instead of silently stopping at the first one. */
const BACKUP_PAGE_SIZE = 1_000
/** A per-table ceiling so one enormous table cannot exhaust the Worker's memory or the R2 write budget. */
const BACKUP_MAX_ROWS_PER_TABLE = 5_000
const BACKUP_TABLE_LIMIT = 20
/** Where D1 dumps live: cloudflare/d1-backups/<user>/<database>/<day>/<table>.jsonl. */
const BACKUP_ROOT = 'cloudflare/d1-backups'
/** Day folders older than this are pruned by the next backup run. */
const BACKUP_RETENTION_DAYS = 7
/** Old backup objects removed per run, keeping the prune to one bounded delete call. */
const BACKUP_PRUNE_BATCH = 50
const CRON_MAX_TASKS = 100
const CRON_CLAIM_RETENTION_MS = 7 * 24 * 60 * 60_000

function parseConfig(task: CloudflareTask): TaskConfig {
  if (!task.config) return {}
  try {
    const parsed: unknown = JSON.parse(task.config)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as TaskConfig : {}
  } catch {
    return {}
  }
}

function requireString(config: TaskConfig, key: keyof TaskConfig, message: string): string {
  const value = config[key]
  if (typeof value !== 'string' || !value.trim()) throw new Error(message)
  return value.trim()
}

export async function listTasks(env: Env, userId: string): Promise<CloudflareTask[]> {
  const rows = await env.DB.prepare(
    'SELECT * FROM cloudflare_scheduled_task WHERE user_id = ? ORDER BY created_at DESC, id DESC',
  )
    .bind(userId)
    .all<CloudflareTask>()
  return rows.results ?? []
}

export async function getTask(env: Env, userId: string, id: string): Promise<CloudflareTask | null> {
  return await env.DB.prepare('SELECT * FROM cloudflare_scheduled_task WHERE user_id = ? AND id = ?')
    .bind(userId, id)
    .first<CloudflareTask>()
}

export async function createTask(
  env: Env,
  userId: string,
  input: { name: string; type: string; cron: string; config?: unknown },
): Promise<string> {
  const name = input.name.trim()
  if (!name) throw new Error('A task needs a name')
  if (!TASK_TYPES.includes(input.type as CloudflareTaskType)) throw new Error(`Unknown task type: ${input.type}`)
  if (!isValidCron(input.cron)) throw new Error(`Invalid cron expression: ${input.cron}`)
  const id = newId()
  const now = Date.now()
  await env.DB.prepare(
    `INSERT INTO cloudflare_scheduled_task (id, user_id, name, type, cron, config, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  )
    .bind(id, userId, name, input.type, input.cron.trim(), input.config === undefined ? null : JSON.stringify(input.config), now, now)
    .run()
  return id
}

export async function updateTask(
  env: Env,
  userId: string,
  id: string,
  patch: { name?: string; cron?: string; config?: unknown; enabled?: boolean },
): Promise<void> {
  const task = await getTask(env, userId, id)
  if (!task) throw new Error('That task does not exist')
  const sets: string[] = []
  const values: unknown[] = []
  if (patch.name !== undefined) {
    const name = patch.name.trim()
    if (!name) throw new Error('A task needs a name')
    sets.push('name = ?')
    values.push(name)
  }
  if (patch.cron !== undefined) {
    if (!isValidCron(patch.cron)) throw new Error(`Invalid cron expression: ${patch.cron}`)
    sets.push('cron = ?')
    values.push(patch.cron.trim())
  }
  if (patch.config !== undefined) {
    sets.push('config = ?')
    values.push(JSON.stringify(patch.config))
  }
  if (patch.enabled !== undefined) {
    sets.push('enabled = ?')
    values.push(patch.enabled ? 1 : 0)
  }
  if (sets.length === 0) return
  sets.push('updated_at = ?')
  values.push(Date.now(), userId, id)
  await env.DB.prepare(`UPDATE cloudflare_scheduled_task SET ${sets.join(', ')} WHERE user_id = ? AND id = ?`)
    .bind(...values)
    .run()
}

export async function deleteTask(env: Env, userId: string, id: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM cloudflare_task_execution WHERE user_id = ? AND task_id = ?').bind(userId, id),
    env.DB.prepare('DELETE FROM cloudflare_scheduled_task WHERE user_id = ? AND id = ?').bind(userId, id),
  ])
}

export async function listExecutions(env: Env, userId: string, taskId: string, limit = 20): Promise<TaskExecution[]> {
  const rows = await env.DB.prepare(
    'SELECT * FROM cloudflare_task_execution WHERE user_id = ? AND task_id = ? ORDER BY started_at DESC, id DESC LIMIT ?',
  )
    .bind(userId, taskId, Math.min(Math.max(limit, 1), 200))
    .all<TaskExecution>()
  return rows.results ?? []
}

async function beginExecution(env: Env, task: CloudflareTask): Promise<string> {
  const id = newId()
  await env.DB.prepare(
    `INSERT INTO cloudflare_task_execution (id, user_id, task_id, status, detail, started_at)
     VALUES (?, ?, ?, 'running', NULL, ?)`,
  )
    .bind(id, task.user_id, task.id, Date.now())
    .run()
  return id
}

async function finishExecution(env: Env, executionId: string, status: 'success' | 'error', detail: string): Promise<void> {
  await env.DB.prepare(
    'UPDATE cloudflare_task_execution SET status = ?, detail = ?, finished_at = ? WHERE id = ?',
  )
    .bind(status, detail.slice(0, 2_000), Date.now(), executionId)
    .run()
}

export async function runTaskNow(env: Env, userId: string, id: string): Promise<{ status: 'success' | 'error'; detail: string }> {
  const task = await getTask(env, userId, id)
  if (!task) throw new Error('That task does not exist')
  return await executeTask(env, task)
}

export async function executeTask(env: Env, task: CloudflareTask): Promise<{ status: 'success' | 'error'; detail: string }> {
  const executionId = await beginExecution(env, task)
  try {
    const detail = await runExecutor(env, task)
    await finishExecution(env, executionId, 'success', detail)
    await createAuditLog(env, task.user_id, null, 'task_run', task.name, detail, 'success')
    return { status: 'success', detail }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    await finishExecution(env, executionId, 'error', detail)
    await createAuditLog(env, task.user_id, null, 'task_run', task.name, detail, 'error')
    return { status: 'error', detail }
  }
}

async function runExecutor(env: Env, task: CloudflareTask): Promise<string> {
  const config = parseConfig(task)
  const budget = createSubrequestBudget(TASK_SUBREQUEST_BUDGET)
  switch (task.type) {
    case 'quota_report': {
      await syncQuotaFromCloudflare(env, task.user_id)
      const accounts = await quotaSummary(env, task.user_id)
      const resources = accounts.reduce((sum, account) => sum + account.resources.length, 0)
      return `Reported ${resources} allowances across ${accounts.length} accounts`
    }
    case 'kv_cleanup': return await runKvCleanup(env, task, config, budget)
    case 'd1_backup': return await runD1Backup(env, task, config, budget)
    case 'r2_cleanup': return await runR2Cleanup(env, task, config, budget)
    default: throw new Error(`Unknown task type: ${String(task.type)}`)
  }
}

async function runKvCleanup(
  env: Env,
  task: CloudflareTask,
  config: TaskConfig,
  budget: SubrequestBudget,
): Promise<string> {
  const accountId = requireString(config, 'account_id', 'Pick the account to clean')
  const namespaceId = requireString(config, 'namespace_id', 'Pick the KV namespace to clean')
  // The KV listing carries no timestamp, so age cannot decide this batch; the prefix is the only
  // safe selector, and it is required so a misconfigured task cannot empty the namespace.
  const prefix = requireString(config, 'key_prefix', 'A key prefix is required so a task cannot empty a namespace')
  const { row, auth } = await loadAccount(env, task.user_id, accountId)
  await assertNotDemo(env, task.user_id, row.id)
  if (!row.cf_account_id) throw new Error('That account has no Cloudflare account id')
  if (!budget.take(1)) return `Subrequest budget reached before listing keys under ${prefix}; continues next run`
  const listed = await cfFetch<{ result?: Array<{ name?: string }> }>(
    auth,
    `/accounts/${row.cf_account_id}/storage/kv/namespaces/${encodeURIComponent(namespaceId)}/keys?limit=${KV_BATCH}&prefix=${encodeURIComponent(prefix)}`,
  )
  const keys = (listed.result ?? []).map((entry) => entry.name).filter((name): name is string => Boolean(name))
  if (keys.length === 0) return `No keys under ${prefix}`
  if (!budget.take(1)) return `Subrequest budget reached before deleting ${keys.length} keys under ${prefix}; continues next run`
  await cfFetch(
    auth,
    `/accounts/${row.cf_account_id}/storage/kv/namespaces/${encodeURIComponent(namespaceId)}/bulk`,
    { method: 'DELETE', body: keys },
  )
  return `Deleted ${keys.length} keys under ${prefix}`
}

async function runD1Backup(
  env: Env,
  task: CloudflareTask,
  config: TaskConfig,
  budget: SubrequestBudget,
): Promise<string> {
  const accountId = requireString(config, 'account_id', 'Pick the account to back up')
  const databaseId = requireString(config, 'database_id', 'Pick the D1 database to back up')
  const { row, auth } = await loadAccount(env, task.user_id, accountId)
  await assertNotDemo(env, task.user_id, row.id)
  if (!row.cf_account_id) throw new Error('That account has no Cloudflare account id')
  if (!env.FILES) throw new Error('This deployment has no R2 bucket to write the backup into')

  if (!budget.take(1)) throw new Error('Subrequest budget reached before reading the table list; continues next run')
  const tables = await d1Query<{ name?: string }>(
    auth, row.cf_account_id, databaseId,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
  )
  const allNames = tables.map((entry) => entry.name).filter((name): name is string => Boolean(name))
  const names = allNames.slice(0, BACKUP_TABLE_LIMIT)
  const day = utcDay()
  // The reader's id is part of the prefix: two readers backing up the same database id, and the
  // retention prune below, must never touch each other's dumps.
  const prefix = `${BACKUP_ROOT}/${task.user_id}/${databaseId}`
  let exported = 0
  let rows = 0
  const truncated: string[] = []
  let budgetHit = false
  for (const name of names) {
    const escaped = name.replaceAll('"', '""')
    let offset = 0
    let tableRows = 0
    let body = ''
    let tableTruncated = false
    let tableBudgetHit = false
    for (;;) {
      const page = await backupPage(auth, row.cf_account_id, databaseId, escaped, offset, budget)
      if (page === null) {
        tableBudgetHit = true
        break
      }
      if (page.length === 0) break
      body += `${page.map((entry) => JSON.stringify(entry)).join('\n')}\n`
      tableRows += page.length
      offset += page.length
      if (page.length < BACKUP_PAGE_SIZE) break
      if (offset >= BACKUP_MAX_ROWS_PER_TABLE) {
        if (budget.take(1)) {
          const more = await d1Query<Record<string, unknown>>(
            auth,
            row.cf_account_id,
            databaseId,
            `SELECT * FROM "${escaped}" LIMIT 1 OFFSET ${offset}`,
          )
          tableTruncated = more.length > 0
        }
        break
      }
    }
    // A table stopped by the budget is not written: a dump missing its tail would overwrite a
    // complete earlier dump under the same key.
    if (tableBudgetHit) {
      budgetHit = true
      break
    }
    if (tableTruncated) truncated.push(name)
    await env.FILES.put(
      `${prefix}/${day}/${name}.jsonl`,
      body,
      { httpMetadata: { contentType: 'application/x-ndjson' } },
    )
    rows += tableRows
    exported += 1
  }
  const prune = await pruneOldBackups(env, prefix, budget)
  const tableNote = allNames.length > names.length
    ? ` (table list truncated at ${BACKUP_TABLE_LIMIT})`
    : ''
  const rowNote = truncated.length > 0
    ? `; row limit reached for ${truncated.join(', ')}`
    : ''
  const budgetNote = budgetHit
    ? '; budget reached, continues next run'
    : ''
  const pruneNote = prune.pruned > 0
    ? `; pruned ${prune.pruned} old backup objects`
    : ''
  return `Backed up ${exported} tables (${rows} rows) to ${prefix}/${day}${tableNote}${rowNote}${budgetNote}${pruneNote}`
}

/**
 * Removes day folders older than the retention window under one reader's backup prefix.
 *
 * Keys sort by day inside the prefix, so a listing capped at one page still starts with the oldest
 * dumps. One bounded batch per run keeps the prune to a single R2 call.
 */
async function pruneOldBackups(
  env: Env,
  prefix: string,
  budget: SubrequestBudget,
): Promise<{ pruned: number; budgetHit: boolean }> {
  if (!env.FILES) return { pruned: 0, budgetHit: false }
  if (budget.remaining() < 2) return { pruned: 0, budgetHit: true }
  budget.take(1)
  const listed = await env.FILES.list({ prefix: `${prefix}/`, limit: 1000 })
  const cutoff = utcDay(new Date(Date.now() - BACKUP_RETENTION_DAYS * 86_400_000))
  const stale = listed.objects
    .map((object) => object.key)
    .filter((key) => {
      const day = key.slice(prefix.length + 1, prefix.length + 11)
      return /^\d{4}-\d{2}-\d{2}$/.test(day) && day < cutoff
    })
    .slice(0, BACKUP_PRUNE_BATCH)
  if (stale.length === 0) return { pruned: 0, budgetHit: false }
  if (!budget.take(1)) return { pruned: 0, budgetHit: true }
  await env.FILES.delete(stale)
  return { pruned: stale.length, budgetHit: false }
}

/**
 * One page of a table, ordered by rowid when the table has one.
 *
 * D1 tables normally do; a WITHOUT ROWID table refuses the order, and the plain page is still the
 * best available answer for a backup.
 */
async function backupPage(
  auth: CloudflareAuth,
  cfAccountId: string,
  databaseId: string,
  escapedTable: string,
  offset: number,
  budget: SubrequestBudget,
): Promise<Array<Record<string, unknown>> | null> {
  if (!budget.take(1)) return null
  try {
    return await d1Query<Record<string, unknown>>(
      auth,
      cfAccountId,
      databaseId,
      `SELECT * FROM "${escapedTable}" ORDER BY rowid LIMIT ${BACKUP_PAGE_SIZE} OFFSET ${offset}`,
    )
  } catch (error) {
    if (!/rowid/i.test((error as Error)?.message ?? '')) throw error
    if (!budget.take(1)) return null
    return await d1Query<Record<string, unknown>>(
      auth,
      cfAccountId,
      databaseId,
      `SELECT * FROM "${escapedTable}" LIMIT ${BACKUP_PAGE_SIZE} OFFSET ${offset}`,
    )
  }
}

async function runR2Cleanup(
  env: Env,
  task: CloudflareTask,
  config: TaskConfig,
  budget: SubrequestBudget,
): Promise<string> {
  const accountId = requireString(config, 'account_id', 'Pick the account to clean')
  const bucket = requireString(config, 'bucket', 'Pick the R2 bucket to clean')
  const prefix = requireString(config, 'prefix', 'A key prefix is required so a task cannot empty a bucket')
  const days = Number(config.max_age_days ?? 30)
  if (!Number.isFinite(days) || days < 1) throw new Error('max_age_days must be at least 1')
  const { row, auth } = await loadAccount(env, task.user_id, accountId)
  await assertNotDemo(env, task.user_id, row.id)
  if (!row.cf_account_id) throw new Error('That account has no Cloudflare account id')

  const cutoff = Date.now() - days * 86_400_000
  const stale: string[] = []
  let cursor = ''
  let pages = 0
  let scanTruncated = false
  let budgetHit = false
  do {
    if (!budget.take(1)) {
      budgetHit = true
      break
    }
    const query = new URLSearchParams({ prefix, per_page: '1000' })
    if (cursor) query.set('cursor', cursor)
    const response = await cfFetchRaw(
      auth,
      `/accounts/${row.cf_account_id}/r2/buckets/${encodeURIComponent(bucket)}/objects?${query.toString()}`,
    )
    const text = await response.text()
    if (!response.ok) throw upstreamApiError(new Error(text.slice(0, 300)))
    const payload = JSON.parse(text) as {
      result?: Array<{ key?: string; last_modified?: string }>
      result_info?: { cursor?: string }
    }
    for (const entry of payload.result ?? []) {
      if (!entry.key || !entry.last_modified) continue
      if (Date.parse(entry.last_modified) < cutoff) stale.push(entry.key)
    }
    cursor = payload.result_info?.cursor ?? ''
    pages += 1
    if (pages >= 20 && cursor) {
      scanTruncated = true
      break
    }
  } while (cursor)

  // One bulk delete call (R2's Delete Objects endpoint takes up to 1,000 keys) instead of one
  // subrequest per key: the old serial loop could spend 100 calls on a single batch.
  const batch = stale.slice(0, CLEANUP_BATCH)
  let deleted = 0
  let failed = 0
  if (batch.length > 0) {
    if (!budget.take(1)) {
      budgetHit = true
    } else {
      const outcome = await cfFetch<{ success?: boolean; errors?: unknown[] }>(
        auth,
        `/accounts/${row.cf_account_id}/r2/buckets/${encodeURIComponent(bucket)}/objects`,
        { method: 'DELETE', body: batch },
      )
      if (outcome.success === false) {
        failed = Array.isArray(outcome.errors) && outcome.errors.length > 0 ? outcome.errors.length : batch.length
        deleted = batch.length - failed
      } else {
        deleted = batch.length
      }
    }
  }
  const remaining = stale.length - deleted
  const scan = scanTruncated ? ` (scan stopped after ${pages} pages; more objects may exist)` : ''
  const budgetNote = budgetHit ? '; budget reached, continues next run' : ''
  if (stale.length === 0) {
    return `No objects under ${prefix} older than ${days} days${scan}${budgetNote}`
  }
  return `Deleted ${deleted} of ${batch.length} selected objects under ${prefix} older than ${days} days; ${failed} failed, ${remaining} more stale objects remain${scan}${budgetNote}`
}

async function d1Query<T>(auth: CloudflareAuth, cfAccountId: string, databaseId: string, sql: string): Promise<T[]> {
  const payload = await cfFetch<{ result?: unknown }>(auth, `/accounts/${cfAccountId}/d1/database/${databaseId}/query`, {
    method: 'POST',
    body: { sql },
  })
  const first = Array.isArray(payload.result) ? payload.result[0] : payload.result
  return ((first as { results?: T[] } | undefined)?.results ?? [])
}

/**
 * The every-minute entry point: run the tasks whose expression includes this minute.
 *
 * The execution read keeps a manual run from being repeated by cron in the same minute; the claim row
 * is what makes two isolates racing on that minute agree on one winner. Tasks are interleaved by
 * reader rather than taken in creation order, so one reader with a long list cannot starve the rest.
 */
export async function runDueCloudflareTasks(env: Env, scheduledTime: number): Promise<void> {
  const now = new Date(scheduledTime)
  // The claim is against the wall-clock minute the run happens in, not the fire's timestamp: the two
  // can differ when a retried event arrives late, and the run is what must not happen twice.
  const minuteStart = Math.floor(Date.now() / 60_000) * 60_000
  await env.DB.prepare('DELETE FROM cloudflare_task_claim WHERE minute_start < ?')
    .bind(minuteStart - CRON_CLAIM_RETENTION_MS)
    .run()
  const due = await env.DB.prepare(
    'SELECT * FROM cloudflare_scheduled_task WHERE enabled = 1 ORDER BY created_at ASC LIMIT 1000',
  ).all<CloudflareTask>()
  const matching = (due.results ?? []).filter((task) => cronMatches(task.cron, now))
  for (const task of interleaveByUser(matching, CRON_MAX_TASKS)) {
    const already = await env.DB.prepare(
      'SELECT id FROM cloudflare_task_execution WHERE user_id = ? AND task_id = ? AND started_at >= ? LIMIT 1',
    )
      .bind(task.user_id, task.id, minuteStart)
      .first<{ id: string }>()
    if (already) continue
    const claimed = await env.DB.prepare(
      `INSERT OR IGNORE INTO cloudflare_task_claim (user_id, task_id, minute_start, claimed_at)
       VALUES (?, ?, ?, ?)`,
    ).bind(task.user_id, task.id, minuteStart, Date.now()).run()
    if ((claimed.meta.changes ?? 0) === 0) continue
    await executeTask(env, task)
  }
}

/** One task per reader per round, so a long list from one reader cannot fill the whole minute. */
function interleaveByUser(tasks: CloudflareTask[], limit: number): CloudflareTask[] {
  const queues = new Map<string, CloudflareTask[]>()
  for (const task of tasks) {
    const queue = queues.get(task.user_id)
    if (queue) queue.push(task)
    else queues.set(task.user_id, [task])
  }
  const ordered: CloudflareTask[] = []
  const pending = [...queues.values()]
  while (ordered.length < limit) {
    let took = false
    for (const queue of pending) {
      const next = queue.shift()
      if (!next) continue
      ordered.push(next)
      took = true
      if (ordered.length >= limit) break
    }
    if (!took) break
  }
  return ordered
}
