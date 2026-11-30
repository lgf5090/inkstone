import {
  TURSO_PLATFORM_CAPABILITIES,
  type TursoPlatformCreateResult,
  type TursoPlatformDatabase,
  type TursoPlatformOverview,
  type TursoPlatformQuota,
  type TursoPlatformRetention,
  type TursoPlatformToken,
  type TursoPlatformTokenCreateInput,
  type TursoPlatformTokenCreateResult,
} from '@shared/development/database/types'
import { NO_REDIRECT, isRedirectResponse } from '../../lib/no-redirect'

export const TURSO_PLATFORM_API_BASE = 'https://api.turso.tech'
export const TURSO_PLATFORM_REQUEST_TIMEOUT_MS = 30_000
export const TURSO_PLATFORM_RESPONSE_BYTES = 1024 * 1024

const PITR_RETENTION = 'Free: 24 hours; Developer: 10 days; Scaler: 30 days; Pro: 90 days.'
const DELETED_DATABASE_RETENTION = 'Paid plans: 5 days when deleted-database recovery is enabled.'
const RETENTION: TursoPlatformRetention = { pitr: PITR_RETENTION, deletedDatabase: DELETED_DATABASE_RETENTION }
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/

interface PlatformRequestOptions {
  organization: string
  token: string
  signal?: AbortSignal
}

export class TursoPlatformError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'TursoPlatformError'
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TursoPlatformError(502, 'Turso Platform API returned an invalid response')
  }
  return value as Record<string, unknown>
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TursoPlatformError(502, `Turso Platform API response is missing ${label}`)
  }
  return value
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function redact(message: string, token: string): string {
  return message
    .split(token).join('[redacted]')
    .replace(/(Bearer\s+)[\w.-]+/gi, '$1[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500)
}

function platformUrl(path: string): string {
  const url = new URL(path, TURSO_PLATFORM_API_BASE)
  if (url.origin !== TURSO_PLATFORM_API_BASE || !url.pathname.startsWith('/v1/')) {
    throw new Error('Turso Platform API paths must stay on the official origin')
  }
  return url.toString()
}

async function readBody(response: Response): Promise<unknown> {
  if (!response.body) return null
  const declaredLength = Number(response.headers.get('content-length') ?? 0)
  if (declaredLength > TURSO_PLATFORM_RESPONSE_BYTES) {
    await response.body.cancel()
    throw new TursoPlatformError(413, 'Turso Platform API response exceeded the 1 MB limit')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let source = ''
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > TURSO_PLATFORM_RESPONSE_BYTES) {
        await reader.cancel()
        throw new TursoPlatformError(413, 'Turso Platform API response exceeded the 1 MB limit')
      }
      source += decoder.decode(value, { stream: true })
    }
    source += decoder.decode()
    if (!source.trim()) return null
    try {
      return JSON.parse(source) as unknown
    } catch {
      throw new TursoPlatformError(502, 'Turso Platform API returned invalid JSON')
    }
  } finally {
    reader.releaseLock()
  }
}

function linkedRequestSignal(caller?: AbortSignal): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  const timeout = AbortSignal.timeout(TURSO_PLATFORM_REQUEST_TIMEOUT_MS)
  const fromCaller = () => controller.abort(caller?.reason)
  const fromTimeout = () => controller.abort(timeout.reason)
  if (caller?.aborted) fromCaller()
  else caller?.addEventListener('abort', fromCaller, { once: true })
  timeout.addEventListener('abort', fromTimeout, { once: true })
  return {
    signal: controller.signal,
    dispose: () => {
      caller?.removeEventListener('abort', fromCaller)
      timeout.removeEventListener('abort', fromTimeout)
    },
  }
}

async function requestJson(
  path: string,
  options: PlatformRequestOptions,
  init: { method?: string; body?: unknown } = {},
): Promise<unknown> {
  if (!options.token || CONTROL_CHARS_RE.test(options.token)) {
    throw new TursoPlatformError(500, 'Turso Platform API credential is invalid')
  }
  const linked = linkedRequestSignal(options.signal)
  try {
    let response: Response
    try {
      response = await fetch(platformUrl(path), {
        method: init.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${options.token}`,
          Accept: 'application/json',
          ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: linked.signal,
        redirect: NO_REDIRECT,
      })
    } catch {
      if (linked.signal.aborted) throw new TursoPlatformError(502, 'Turso Platform API request timed out or was cancelled')
      throw new TursoPlatformError(502, 'Turso Platform API request failed')
    }
    if (isRedirectResponse(response)) {
      await response.body?.cancel()
      throw new TursoPlatformError(502, 'Turso Platform API responded with a redirect')
    }
    const body = await readBody(response)
    if (!response.ok) {
      const envelope = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
      const upstream = typeof envelope.error === 'string' ? envelope.error : `Turso Platform API responded with ${response.status}`
      throw new TursoPlatformError(response.status, redact(upstream, options.token))
    }
    return body
  } finally {
    linked.dispose()
  }
}

function organizationPath(organization: string): string {
  return `/v1/organizations/${encodeURIComponent(organization)}`
}

function normalizeDatabase(value: unknown, fallbackGroup = ''): TursoPlatformDatabase {
  const entry = record(value)
  const rawParent = entry.parent
  let parent: TursoPlatformDatabase['parent'] = null
  if (rawParent !== null && rawParent !== undefined) {
    const source = record(rawParent)
    parent = {
      id: text(source.id, 'parent database id'),
      name: text(source.name, 'parent database name'),
      branchedAt: optionalText(source.branched_at) ?? '',
    }
  }
  return {
    name: text(entry.Name ?? entry.name, 'database name'),
    id: text(entry.DbId ?? entry.id, 'database id'),
    hostname: text(entry.Hostname ?? entry.hostname, 'database hostname'),
    group: optionalText(entry.group) ?? fallbackGroup,
    primaryRegion: optionalText(entry.primaryRegion) ?? '',
    deleteProtection: entry.delete_protection === true,
    blockReads: entry.block_reads === true,
    blockWrites: entry.block_writes === true,
    parent,
  }
}

function normalizeToken(value: unknown, organization: string): TursoPlatformToken {
  const entry = record(value)
  const rawOwner = entry.owner
  const owner = rawOwner && typeof rawOwner === 'object' && !Array.isArray(rawOwner)
    ? record(rawOwner)
    : null
  return {
    id: text(entry.id, 'token id'),
    name: text(entry.name, 'token name'),
    organization: optionalText(entry.organization) ?? organization,
    ...(optionalText(entry.group) ? { group: optionalText(entry.group) } : {}),
    scopes: Array.isArray(entry.scopes)
      ? entry.scopes.filter((scope): scope is string => typeof scope === 'string')
      : [],
    ...(owner && optionalText(owner.username) ? { owner: { username: optionalText(owner.username)! } } : {}),
    createdAt: optionalText(entry.created_at) ?? '',
  }
}

export async function listTursoDatabases(options: PlatformRequestOptions): Promise<TursoPlatformDatabase[]> {
  const body = record(await requestJson(`${organizationPath(options.organization)}/databases`, options))
  if (!Array.isArray(body.databases)) {
    throw new TursoPlatformError(502, 'Turso Platform API did not return a database list')
  }
  return body.databases.map((entry) => normalizeDatabase(entry))
}

export async function createTursoDatabase(options: PlatformRequestOptions & {
  name: string
  group: string
  sourceDatabaseName?: string
  timestamp?: string
}): Promise<TursoPlatformCreateResult> {
  const body = record(await requestJson(`${organizationPath(options.organization)}/databases`, options, {
    method: 'POST',
    body: {
      name: options.name,
      group: options.group,
      ...(options.sourceDatabaseName ? {
        seed: {
          type: 'database',
          name: options.sourceDatabaseName,
          ...(options.timestamp ? { timestamp: options.timestamp } : {}),
        },
      } : {}),
    },
  }))
  return {
    database: normalizeDatabase(body.database, options.group),
    operation: options.timestamp ? 'pitr' : options.sourceDatabaseName ? 'branch' : 'create',
    requiresNewDatabaseToken: true,
  }
}

export async function deleteTursoDatabase(options: PlatformRequestOptions & { databaseName: string }): Promise<{ deleted: true }> {
  await requestJson(`${organizationPath(options.organization)}/databases/${encodeURIComponent(options.databaseName)}`, options, {
    method: 'DELETE',
  })
  return { deleted: true }
}

export async function createTursoDatabaseToken(options: PlatformRequestOptions & {
  databaseName: string
  authorization: 'full-access' | 'read-only'
  expiration?: string
}): Promise<{ token: string }> {
  const query = new URLSearchParams({ authorization: options.authorization })
  if (options.expiration) query.set('expiration', options.expiration)
  const body = record(await requestJson(
    `${organizationPath(options.organization)}/databases/${encodeURIComponent(options.databaseName)}/auth/tokens?${query}`,
    options,
    { method: 'POST' },
  ))
  return { token: text(body.jwt, 'database token') }
}

export async function listTursoPlatformTokens(options: PlatformRequestOptions): Promise<TursoPlatformToken[]> {
  const body = record(await requestJson(`${organizationPath(options.organization)}/api-tokens`, options))
  if (!Array.isArray(body.tokens)) {
    throw new TursoPlatformError(502, 'Turso Platform API did not return an API token list')
  }
  return body.tokens.map((entry) => normalizeToken(entry, options.organization))
}

export async function createTursoPlatformToken(
  options: PlatformRequestOptions & Pick<TursoPlatformTokenCreateInput, 'name' | 'group' | 'scopes'>,
): Promise<TursoPlatformTokenCreateResult> {
  const body = record(await requestJson(`/v1/auth/api-tokens/${encodeURIComponent(options.name)}`, options, {
    method: 'POST',
    body: {
      organization: options.organization,
      ...(options.group ? { group: options.group } : {}),
      ...(options.scopes.length > 0 ? { scopes: options.scopes } : {}),
    },
  }))
  const token = text(body.token, 'platform token')
  return {
    token,
    tokenInfo: normalizeToken({
      id: body.id,
      name: body.name ?? options.name,
      organization: options.organization,
      group: options.group,
      scopes: options.scopes,
      created_at: new Date().toISOString().slice(0, 10),
    }, options.organization),
  }
}

export async function revokeTursoPlatformToken(options: PlatformRequestOptions & { tokenId: string }): Promise<{ revoked: true }> {
  await requestJson(`${organizationPath(options.organization)}/api-tokens/${encodeURIComponent(options.tokenId)}`, options, {
    method: 'DELETE',
  })
  return { revoked: true }
}

async function currentPlan(options: PlatformRequestOptions): Promise<string | null> {
  const body = record(await requestJson(`${organizationPath(options.organization)}/subscription`, options))
  const subscription = body.subscription ? record(body.subscription) : {}
  return optionalText(subscription.plan) ?? optionalText(subscription.name) ?? null
}

async function databaseLimit(options: PlatformRequestOptions, plan: string | null): Promise<{ limit: number | null; limitKnown: boolean }> {
  if (!plan) return { limit: null, limitKnown: false }
  const body = record(await requestJson(`${organizationPath(options.organization)}/plans`, options))
  if (!Array.isArray(body.plans)) {
    throw new TursoPlatformError(502, 'Turso Platform API did not return the plan list')
  }
  const match = body.plans.find((entry) => {
    const candidate = record(entry)
    return candidate.name === plan
  })
  if (!match) return { limit: null, limitKnown: false }
  const quotas = record(record(match).quotas)
  if (quotas.databases === null) return { limit: null, limitKnown: true }
  if (typeof quotas.databases !== 'number' || !Number.isFinite(quotas.databases) || quotas.databases < 0) {
    throw new TursoPlatformError(502, 'Turso Platform API returned an invalid database quota')
  }
  return { limit: quotas.databases, limitKnown: true }
}

export async function getTursoPlatformOverview(options: PlatformRequestOptions): Promise<TursoPlatformOverview> {
  const databases = await listTursoDatabases(options)
  let plan: string | null = null
  let limit: { limit: number | null; limitKnown: boolean } = { limit: null, limitKnown: false }
  let quotaWarning: string | undefined
  try {
    plan = await currentPlan(options)
    limit = await databaseLimit(options, plan)
  } catch (error) {
    // Group-scoped provisioning tokens can manage databases but cannot read organization billing data.
    // Keep those operations available and surface the missing quota explicitly instead of failing the list.
    if (!(error instanceof TursoPlatformError) || (error.status !== 401 && error.status !== 403)) throw error
    quotaWarning = `Plan quota unavailable: ${error.message}`
  }
  const quota: TursoPlatformQuota = { plan, used: databases.length, ...limit }
  return {
    organization: options.organization,
    databases,
    quota,
    ...(quotaWarning ? { quotaWarning } : {}),
    retention: RETENTION,
    requiresNewDatabaseToken: true,
    capabilities: TURSO_PLATFORM_CAPABILITIES,
  }
}
