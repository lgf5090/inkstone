/** Cloudflare deployment input parsing and validation helpers. */
import { ApiError } from '../lib/errors'
import { assertBindingName, assertWorkerName } from './workers'
import type { LoadedAccount } from './accounts'
import { COMPATIBILITY_DATE_RE, MAX_BATCH_TARGETS, MAX_BINDINGS, MAX_SECRET_CHARS, RESOURCE_VALUE_RE, type DeployBinding, type DeployBindingType, type DeployTarget, type DeployVar } from './deploy-types'

export function requireCfAccountId(account: LoadedAccount): string {
  const id = account.row.cf_account_id?.trim()
  if (!id) throw ApiError.badRequest('The account is not bound to a Cloudflare account id')
  return id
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

export function assertResourceValue(value: string, label: string): string {
  if (!RESOURCE_VALUE_RE.test(value)) throw ApiError.badRequest(`Invalid ${label} value`)
  return value
}

export function assertCompatibilityDate(value: string): string {
  if (!COMPATIBILITY_DATE_RE.test(value)) throw ApiError.badRequest('Invalid compatibility date')
  return value
}

/** A JSON body from the client may be absent; anything present must match the deploy contract. */
export function parseDeployVars(value: unknown): DeployVar[] {
  if (value == null) return []
  if (!Array.isArray(value)) throw ApiError.badRequest('vars must be an array')
  if (value.length > MAX_BINDINGS) throw ApiError.badRequest(`At most ${MAX_BINDINGS} variables can be sent`)
  return value.map((item) => {
    const row = asRecord(item)
    const name = assertBindingName(textOf(row.name).trim())
    const text = typeof row.value === 'string' ? row.value : ''
    if (text.length > MAX_SECRET_CHARS) {
      throw ApiError.badRequest(`Variable ${name} is larger than ${MAX_SECRET_CHARS} characters`)
    }
    return {
      name,
      value: text,
      secret: row.secret === true,
      keep: row.keep === true,
    }
  })
}

export function parseDeployBindings(value: unknown): DeployBinding[] {
  if (value == null) return []
  if (!Array.isArray(value)) throw ApiError.badRequest('bindings must be an array')
  if (value.length > MAX_BINDINGS) throw ApiError.badRequest(`At most ${MAX_BINDINGS} bindings can be sent`)
  return value.map((item) => {
    const row = asRecord(item)
    const type = textOf(row.type)
    if (!['kv', 'd1', 'r2', 'ai', 'durable_object', 'service', 'queue'].includes(type)) {
      throw ApiError.badRequest(`Unknown binding type: ${type || '(empty)'}`)
    }
    const name = assertBindingName(textOf(row.name).trim())
    const mode = row.mode === 'existing' ? 'existing' : row.mode === 'auto' ? 'auto' : undefined
    return {
      type: type as DeployBindingType,
      name,
      ...(typeof row.resourceName === 'string' ? { resourceName: row.resourceName } : {}),
      ...(mode ? { mode } : {}),
      ...(typeof row.existingId === 'string' ? { existingId: row.existingId } : {}),
      ...(typeof row.className === 'string' ? { className: row.className } : {}),
      ...(typeof row.scriptName === 'string' ? { scriptName: row.scriptName } : {}),
      ...(typeof row.service === 'string' ? { service: row.service } : {}),
      ...(typeof row.environment === 'string' ? { environment: row.environment } : {}),
      ...(typeof row.queueName === 'string' ? { queueName: row.queueName } : {}),
    }
  })
}

export function parseDeployTargets(value: unknown): DeployTarget[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw ApiError.badRequest('targets is required')
  }
  if (value.length > MAX_BATCH_TARGETS) {
    throw ApiError.badRequest(`At most ${MAX_BATCH_TARGETS} targets can be sent`)
  }
  return value.map((item) => {
    const row = asRecord(item)
    const accountId = textOf(row.accountId).trim()
    const workerName = assertWorkerName(textOf(row.workerName).trim())
    if (!accountId) throw ApiError.badRequest('Every target needs an accountId')
    return { accountId, workerName }
  })
}
