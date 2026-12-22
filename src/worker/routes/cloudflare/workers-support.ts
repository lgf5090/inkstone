/** Workers route types, request parsing, config bindings and target resolution helpers. */
import type { Context } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { assertNotDemo, type LoadedAccount } from '../../cloudflare/accounts'
import { createAuditLog } from '../../cloudflare/audit'
import { cfFetch } from '../../cloudflare/cf-api'
import { assertSecretName, assertWorkerName, errorText, loadWorkerAccount, scriptPath } from '../../cloudflare/workers'
import { deployWorkerScript, parseDeployTargets, type DeployBinding, type DeployVar } from '../../cloudflare/deploy'
export type AppContext = Context<AppBindings>

export type DeployOutcomeRow = {
  accountId: string
  workerName: string
  success: boolean
  url?: string
  error?: string
}

export const MAX_BATCH_TARGETS = 50

export const MAX_DELETE_IDS = 100

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024

export async function readBody(c: AppContext): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw ApiError.badRequest('A JSON object body is required')
  }
  return body as Record<string, unknown>
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function requiredText(body: Record<string, unknown>, key: string): string {
  const value = textOf(body[key]).trim()
  if (!value) throw ApiError.badRequest(`${key} is required`)
  return value
}

export function formValue(form: Record<string, unknown>, key: string): string | File | undefined {
  const value = form[key]
  if (typeof value === 'string' || value instanceof File) return value
  if (Array.isArray(value)) {
    const first = value[0]
    if (typeof first === 'string' || first instanceof File) return first
  }
  return undefined
}

export function formText(form: Record<string, unknown>, key: string): string {
  const value = formValue(form, key)
  return typeof value === 'string' ? value : ''
}

export function formFile(form: Record<string, unknown>, key: string): File | null {
  const value = formValue(form, key)
  return value instanceof File ? value : null
}

export function jsonField(form: Record<string, unknown>, key: string): unknown {
  const raw = formText(form, key)
  if (!raw) return undefined
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw ApiError.badRequest(`${key} is not valid JSON`)
  }
}

export async function audited<T>(
  c: AppContext,
  account: LoadedAccount | null,
  action: string,
  target: string | null,
  run: () => Promise<T>,
  detail: string | null = null,
): Promise<T> {
  try {
    const result = await run()
    await createAuditLog(c.env, c.get('userId'), account?.row.id ?? null, action, target, detail, 'success')
    return result
  } catch (error) {
    await createAuditLog(
      c.env,
      c.get('userId'),
      account?.row.id ?? null,
      action,
      target,
      detail ?? errorText(error),
      'error',
    )
    throw error
  }
}

export async function workerTarget(c: AppContext): Promise<{ account: LoadedAccount; name: string }> {
  const account = await loadWorkerAccount(c.env, c.get('userId'), c.req.param('accountId') ?? '')
  return { account, name: assertWorkerName(c.req.param('name') ?? '') }
}

export async function pagesTarget(c: AppContext): Promise<{ account: LoadedAccount; name: string }> {
  const account = await loadWorkerAccount(c.env, c.get('userId'), c.req.param('accountId') ?? '')
  return { account, name: assertWorkerName(c.req.param('name') ?? '') }
}

/** A listing route whose path carries no worker name: only the notebook account is needed. */
export async function resourceAccount(c: AppContext): Promise<LoadedAccount> {
  return loadWorkerAccount(c.env, c.get('userId'), c.req.param('accountId') ?? '')
}

export async function runLimited<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++
      if (index >= items.length) return
      results[index] = await task(items[index]!)
    }
  })
  await Promise.all(workers)
  return results
}

export function batchSummary(results: readonly DeployOutcomeRow[]) {
  const succeeded = results.filter((result) => result.success).length
  return {
    total: results.length,
    succeeded,
    failed: results.length - succeeded,
    results,
  }
}

export function parseSecretValues(value: unknown): Record<string, string> {
  const record = asRecord(value)
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(record)) {
    assertSecretName(key)
    if (typeof item !== 'string') throw ApiError.badRequest(`Secret ${key} must be a string`)
    if (item.length > 16_384) throw ApiError.badRequest(`Secret ${key} is larger than 16384 characters`)
    out[key] = item
  }
  return out
}

export function parseSyncKeys(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((key) => typeof key !== 'string')) {
    throw ApiError.badRequest('keys must be an array of strings')
  }
  if (value.length === 0) throw ApiError.badRequest('Select at least one key to sync')
  return value as string[]
}

export function parseSyncTargets(value: unknown): Array<{ accountId: string; workerName: string }> {
  if (!Array.isArray(value) || value.length === 0) throw ApiError.badRequest('targets is required')
  if (value.length > MAX_BATCH_TARGETS) {
    throw ApiError.badRequest(`At most ${MAX_BATCH_TARGETS} targets can be sent`)
  }
  return value.map((item) => {
    const row = asRecord(item)
    const accountId = textOf(row.accountId).trim()
    if (!accountId) throw ApiError.badRequest('Every target needs an accountId')
    return { accountId, workerName: assertWorkerName(textOf(row.workerName).trim()) }
  })
}

export function parseSyncSource(value: unknown): { accountId: string; workerName: string } {
  const row = asRecord(value)
  const accountId = textOf(row.accountId).trim()
  if (!accountId) throw ApiError.badRequest('source.accountId is required')
  return { accountId, workerName: assertWorkerName(textOf(row.workerName).trim()) }
}

export async function loadSyncAccounts(
  c: AppContext,
  source: { accountId: string; workerName: string },
  targets: Array<{ accountId: string; workerName: string }>,
): Promise<{
  sourceAccount: LoadedAccount
  targets: Array<{ account: LoadedAccount; workerName: string }>
}> {
  const sourceAccount = await loadWorkerAccount(c.env, c.get('userId'), source.accountId)
  const loaded = await Promise.all(targets.map(async (target) => ({
    account: await loadWorkerAccount(c.env, c.get('userId'), target.accountId),
    workerName: target.workerName,
  })))
  return { sourceAccount, targets: loaded }
}

export function settingsBindings(settings: Record<string, unknown>): Record<string, unknown>[] {
  return asArray(settings.bindings)
    .map((item) => asRecord(item))
    .filter((binding) => typeof binding.type === 'string' && typeof binding.name === 'string')
}

export function configVars(settings: Record<string, unknown>): Array<{ name: string; value: string; secret: boolean }> {
  return settingsBindings(settings)
    .filter((binding) => binding.type === 'plain_text' || binding.type === 'secret_text')
    .map((binding) => ({
      name: String(binding.name),
      value: binding.type === 'plain_text' ? textOf(binding.text) : '',
      secret: binding.type === 'secret_text',
    }))
}

export function configBindings(settings: Record<string, unknown>): DeployBinding[] {
  const out: DeployBinding[] = []
  for (const binding of settingsBindings(settings)) {
    const name = String(binding.name)
    switch (binding.type) {
      case 'kv_namespace':
        out.push({ type: 'kv', name, mode: 'existing', existingId: textOf(binding.namespace_id) })
        break
      case 'd1':
        out.push({ type: 'd1', name, mode: 'existing', existingId: textOf(binding.id) })
        break
      case 'r2_bucket':
        out.push({ type: 'r2', name, mode: 'existing', existingId: textOf(binding.bucket_name) })
        break
      case 'ai':
        out.push({ type: 'ai', name })
        break
      case 'durable_object_namespace':
        out.push({
          type: 'durable_object',
          name,
          className: textOf(binding.class_name),
          ...(textOf(binding.script_name) ? { scriptName: textOf(binding.script_name) } : {}),
        })
        break
      case 'service':
        out.push({
          type: 'service',
          name,
          service: textOf(binding.service),
          ...(textOf(binding.environment) ? { environment: textOf(binding.environment) } : {}),
        })
        break
      case 'queue':
        out.push({ type: 'queue', name, queueName: textOf(binding.queue_name) })
        break
      default:
        break
    }
  }
  return out
}

export async function readWorkerSettings(account: LoadedAccount, name: string): Promise<Record<string, unknown>> {
  const body = await cfFetch<{ result?: Record<string, unknown> }>(
    account.auth,
    `${scriptPath(account, name)}/settings`,
  )
  return asRecord(body.result)
}

export async function readWorkerDeployments(account: LoadedAccount, name: string): Promise<Record<string, unknown> | unknown[]> {
  const body = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(account.auth, `${scriptPath(account, name)}/deployments`)
  return body.result ?? []
}

export async function readWorkerVersions(account: LoadedAccount, name: string): Promise<Record<string, unknown> | unknown[]> {
  const body = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(account.auth, `${scriptPath(account, name)}/versions`)
  return body.result ?? []
}

/** A deployment is a set of version ids whose percentages must add up to exactly 100. */
export function parseDeploymentVersions(value: unknown): Array<{ version_id: string; percentage: number }> {
  if (!Array.isArray(value) || value.length === 0) {
    throw ApiError.badRequest('versions must be a non-empty array')
  }
  if (value.length > 10) throw ApiError.badRequest('A deployment may contain at most 10 versions')
  const versions = value.map((raw) => {
    const row = asRecord(raw)
    const versionId = textOf(row.version_id).trim()
    if (!/^[0-9a-f][0-9a-f-]{7,63}$/i.test(versionId)) {
      throw ApiError.badRequest('Each version_id must be a Cloudflare version identifier')
    }
    const percentage = Number(row.percentage)
    if (!Number.isInteger(percentage) || percentage < 0 || percentage > 100) {
      throw ApiError.badRequest('Each percentage must be a whole number between 0 and 100')
    }
    return { version_id: versionId, percentage }
  })
  const total = versions.reduce((sum, row) => sum + row.percentage, 0)
  if (total !== 100) throw ApiError.badRequest('The version percentages must add up to 100')
  return versions
}

export async function readPagesProject(account: LoadedAccount, name: string): Promise<Record<string, unknown> | unknown[] | null> {
  const cfId = account.row.cf_account_id ?? ''
  const body = await cfFetch<{ result?: Record<string, unknown> | unknown[] }>(
    account.auth,
    `/accounts/${encodeURIComponent(cfId)}/pages/projects/${encodeURIComponent(name)}`,
  )
  return body.result ?? null
}

export function parseSettingsPatch(body: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  if (body.observability !== undefined) {
    const observability = asRecord(body.observability)
    patch.observability = { ...observability, enabled: observability.enabled === true }
  }
  if (body.logpush !== undefined) {
    if (typeof body.logpush !== 'boolean') throw ApiError.badRequest('logpush must be a boolean')
    patch.logpush = body.logpush
  }
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || body.tags.some((tag) => typeof tag !== 'string')) {
      throw ApiError.badRequest('tags must be an array of strings')
    }
    patch.tags = body.tags.map((tag) => String(tag).trim()).filter(Boolean)
  }
  if (body.compatibility_date !== undefined) {
    const date = textOf(body.compatibility_date)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw ApiError.badRequest('Invalid compatibility date')
    patch.compatibility_date = date
  }
  if (body.compatibility_flags !== undefined) {
    if (!Array.isArray(body.compatibility_flags) || body.compatibility_flags.some((flag) => typeof flag !== 'string')) {
      throw ApiError.badRequest('compatibility_flags must be an array of strings')
    }
    patch.compatibility_flags = body.compatibility_flags
  }
  if (Object.keys(patch).length === 0) throw ApiError.badRequest('No settings were supplied')
  return patch
}

export function resolveTargets(
  c: AppContext,
  targets: ReturnType<typeof parseDeployTargets>,
  vars: DeployVar[],
  bindings: DeployBinding[],
  script: Uint8Array | undefined,
  zip: Uint8Array | undefined,
  mainModule: string | undefined,
  compatibilityDate: string | undefined,
  isRedeploy: boolean,
): Promise<DeployOutcomeRow[]> {
  return runLimited(targets, 3, async (target) => {
    let account: LoadedAccount | null = null
    try {
      account = await loadWorkerAccount(c.env, c.get('userId'), target.accountId)
      await assertNotDemo(c.env, c.get('userId'), account.row.id)
      const outcome = await deployWorkerScript({
        account,
        name: target.workerName,
        script,
        zip,
        mainModule,
        vars,
        bindings,
        compatibilityDate,
        isRedeploy,
      })
      await createAuditLog(
        c.env,
        c.get('userId'),
        account.row.id,
        'deploy_worker',
        target.workerName,
        outcome.url ?? null,
        'success',
      )
      return {
        accountId: target.accountId,
        workerName: target.workerName,
        success: true,
        ...(outcome.url ? { url: outcome.url } : {}),
      }
    } catch (error) {
      await createAuditLog(
        c.env,
        c.get('userId'),
        account?.row.id ?? null,
        'deploy_worker',
        target.workerName,
        errorText(error),
        'error',
      )
      return {
        accountId: target.accountId,
        workerName: target.workerName,
        success: false,
        error: errorText(error),
      }
    }
  })
}
