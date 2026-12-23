import { Hono, type Context } from 'hono'
import {
  XGET_CONFIG_LIMITS,
  XGET_PROXY_PREFIX,
  XGET_STATS_MAX_DAYS,
  XGET_TOKEN_MAX_LENGTH,
  XGET_TOKEN_MIN_LENGTH,
  XGET_TOKEN_PATTERN,
} from '@shared/development/xget/constants'
import { XGET_PLATFORMS, XGET_PLATFORMS_BY_LONGEST_PREFIX, xgetPathPrefix } from '@shared/development/xget/catalog'
import {
  XgetSettingsImportSchema,
  XgetSettingsPatchSchema,
  XgetTestPathSchema,
  XgetTokenSchema,
  XgetTokenTestSchema,
} from '@shared/development/xget/schemas'
import { XGET_CATEGORIES } from '@shared/development/xget/types'
import type {
  XgetCategory,
  XgetConfigOverrides,
  XgetSettingsConfig,
  XgetStatsSummary,
  XgetTokenTestResult,
} from '@shared/development/xget/types'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson, requestClientIp } from '../lib/request'
import { checkRateLimit } from '../lib/rate-limit'
import { meterXgetAcrossIsolates } from '../durable/xget-limiter'
import { sha256Hex } from '../lib/encoding'
import { hashToken } from '../lib/session-store'
import { requireAuth } from '../middleware/auth'
import { handleXgetRequest, resolveProxyTarget } from '../development/xget/lib/app/handle-request'
import { createConfig, type XgetConfig } from '../development/xget/lib/config'
import {
  pruneXgetAudit,
  pruneXgetAuditIfDue,
  readXgetAudit,
  recordXgetAudit,
  shouldRecordXgetAudit,
} from '../development/xget/audit'
import {
  invalidateXgetSettingsCache,
  readXgetOverrides,
  readXgetSettingsRow,
  readXgetSettingsVersion,
  writeXgetOverrides,
  writeXgetOverridesIfVersion,
  writeXgetTokenHash,
} from '../development/xget/settings'
import {
  clearXgetStats,
  flushXgetStats,
  readStatsRows,
  readStatsSummary,
  recordProxyRequestStats,
  XGET_STATS_EXPORT_PAGE_SIZE,
} from '../development/xget/stats'
import type { XgetStatsCursor } from '../development/xget/stats'
import { isXgetProxyPath } from '../development/xget/paths'
import { normalizeMethods, normalizeOrigins } from '../development/xget/settings-validation'
import { addCorsHeaders, addSecurityHeaders } from '../development/xget/lib/utils/security'

function requireOwner(c: Context<AppBindings>): void {
  if (c.get('user')?.role !== 'owner') {
    throw new ApiError(403, 'xget_owner_only', 'Only the instance owner can change the Xget settings')
  }
}

function configFromOverrides(overrides: XgetConfigOverrides): XgetConfig {
  return createConfig(overrides)
}

function overridesFromConfig(config: XgetConfig): XgetConfigOverrides {
  return {
    TIMEOUT_SECONDS: config.TIMEOUT_SECONDS,
    TOTAL_TIMEOUT_SECONDS: config.TOTAL_TIMEOUT_SECONDS,
    MAX_RETRIES: config.MAX_RETRIES,
    RETRY_DELAY_MS: config.RETRY_DELAY_MS,
    CACHE_DURATION: config.CACHE_DURATION,
    ALLOW_ANONYMOUS: config.ALLOW_ANONYMOUS,
    RATE_LIMIT_PER_MINUTE: config.RATE_LIMIT_PER_MINUTE,
    PROXY_ACCESS_MODE: config.PROXY_ACCESS_MODE,
    PROTOCOL_OVERRIDE_METHODS: config.PROTOCOL_OVERRIDE_METHODS,
    ROOT_INDEX_ENABLED: config.ROOT_INDEX_ENABLED,
    CACHE_GENERATION: config.CACHE_GENERATION,
    SECURITY: {
      ALLOWED_METHODS: config.SECURITY.ALLOWED_METHODS,
      ALLOWED_ORIGINS: config.SECURITY.ALLOWED_ORIGINS,
      MAX_PATH_LENGTH: config.SECURITY.MAX_PATH_LENGTH,
    },
  }
}

function configView(config: XgetConfig): XgetSettingsConfig {
  return {
    timeout_seconds: config.TIMEOUT_SECONDS,
    total_timeout_seconds: config.TOTAL_TIMEOUT_SECONDS,
    max_retries: config.MAX_RETRIES,
    retry_delay_ms: config.RETRY_DELAY_MS,
    cache_duration: config.CACHE_DURATION,
    allow_anonymous: config.ALLOW_ANONYMOUS,
    rate_limit_per_minute: config.RATE_LIMIT_PER_MINUTE,
    proxy_access_mode: config.PROXY_ACCESS_MODE,
    protocol_override_methods: config.PROTOCOL_OVERRIDE_METHODS,
    root_index_enabled: config.ROOT_INDEX_ENABLED,
    cache_generation: config.CACHE_GENERATION,
    allowed_methods: config.SECURITY.ALLOWED_METHODS,
    allowed_origins: config.SECURITY.ALLOWED_ORIGINS,
    max_path_length: config.SECURITY.MAX_PATH_LENGTH,
  }
}

function patchToOverrides(
  body: {
    timeout_seconds?: number
    total_timeout_seconds?: number
    max_retries?: number
    retry_delay_ms?: number
    cache_duration?: number
    allow_anonymous?: boolean
    rate_limit_per_minute?: number
    proxy_access_mode?: 'members' | 'strict'
    protocol_override_methods?: boolean
    root_index_enabled?: boolean
    cache_generation?: number
    allowed_methods?: string[]
    allowed_origins?: string[]
    max_path_length?: number
  },
  existing: XgetConfigOverrides,
): XgetConfigOverrides {
  const next: XgetConfigOverrides = {
    ...existing,
    SECURITY: { ...existing.SECURITY },
  }
  if (body.timeout_seconds !== undefined) next.TIMEOUT_SECONDS = body.timeout_seconds
  if (body.total_timeout_seconds !== undefined) {
    next.TOTAL_TIMEOUT_SECONDS = body.total_timeout_seconds
  }
  if (body.max_retries !== undefined) next.MAX_RETRIES = body.max_retries
  if (body.retry_delay_ms !== undefined) next.RETRY_DELAY_MS = body.retry_delay_ms
  if (body.cache_duration !== undefined) next.CACHE_DURATION = body.cache_duration
  if (body.allow_anonymous !== undefined) next.ALLOW_ANONYMOUS = body.allow_anonymous
  if (body.rate_limit_per_minute !== undefined) {
    next.RATE_LIMIT_PER_MINUTE = body.rate_limit_per_minute
  }
  if (body.proxy_access_mode !== undefined) {
    next.PROXY_ACCESS_MODE = body.proxy_access_mode
  }
  if (body.protocol_override_methods !== undefined) {
    next.PROTOCOL_OVERRIDE_METHODS = body.protocol_override_methods
  }
  if (body.root_index_enabled !== undefined) {
    next.ROOT_INDEX_ENABLED = body.root_index_enabled
  }
  if (body.cache_generation !== undefined) {
    next.CACHE_GENERATION = body.cache_generation
  }
  if (body.max_path_length !== undefined) next.SECURITY!.MAX_PATH_LENGTH = body.max_path_length
  if (body.allowed_methods !== undefined) {
    next.SECURITY!.ALLOWED_METHODS = normalizeMethods(body.allowed_methods)
  }
  if (body.allowed_origins !== undefined) {
    next.SECURITY!.ALLOWED_ORIGINS = normalizeOrigins(body.allowed_origins)
  }
  return next
}

function sameHash(left: string, right: string): boolean {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return difference === 0
}

function proxyTokenFrom(c: Context<AppBindings>): string {
  return c.req.header('x-xget-token') ?? ''
}

async function tokenGateAccepts(
  config: XgetConfig,
  storedHash: string,
  provided: string,
  userId: string | undefined,
  role: string | undefined,
): Promise<boolean> {
  const strictAccess = config.PROXY_ACCESS_MODE === 'strict'
  const tokenRequired = storedHash !== '' || !config.ALLOW_ANONYMOUS || strictAccess
  const sessionExempt = Boolean(userId) && (!strictAccess || role === 'owner')
  if (!tokenRequired || sessionExempt) return true
  if (!storedHash || !provided) return false
  return sameHash(await hashToken(provided), storedHash)
}

async function anonymousActorKey(ip: string): Promise<string> {
  // Never persist or transmit the raw client IP to audits or the Durable Object limiter.
  const digest = await sha256Hex(`xget:${ip}`)
  return `ip:${digest.slice(0, 16)}`
}

function isCorsPreflight(c: Context<AppBindings>): boolean {
  return (
    c.req.method.toUpperCase() === 'OPTIONS' &&
    c.req.header('origin') !== undefined &&
    c.req.header('access-control-request-method') !== undefined
  )
}

function proxyErrorResponse(
  c: Context<AppBindings>,
  config: XgetConfig,
  status: 401 | 429,
  code: 'UNAUTHORIZED' | 'xget_rate_limited',
  message: string,
  headers: HeadersInit = {},
): Response {
  const responseHeaders = addCorsHeaders(new Headers(headers), c.req.raw, config)
  addSecurityHeaders(responseHeaders)
  responseHeaders.set('Cache-Control', 'private, no-store')
  responseHeaders.set('Content-Type', 'application/json; charset=utf-8')
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: responseHeaders,
  })
}

function executionWaitUntil(
  c: Context<AppBindings>,
): ((task: Promise<unknown>) => void) | undefined {
  try {
    const executionCtx = c.executionCtx
    return (task) => executionCtx.waitUntil(task)
  } catch (error) {
    console.warn(
      '[xget] Execution context is unavailable; background writes will be awaited:',
      error instanceof Error ? error.name : 'unknown error',
    )
    return undefined
  }
}

function platformFromPath(pathname: string): string | null {
  if (pathname === '/v2' || pathname === '/v2/') return 'cr-docker'
  const candidate = pathname.startsWith('/v2/cr/') ? pathname.slice(3) : pathname
  for (const platform of XGET_PLATFORMS_BY_LONGEST_PREFIX) {
    if (candidate.startsWith(`/${xgetPathPrefix(platform.key)}/`)) return platform.key
  }
  return null
}

async function parseBody<T>(c: Context<AppBindings>, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: { path: (string | number | symbol)[]; message: string }[] } } }, limit: number, code: 'bad_request' | 'xget_invalid_settings' = 'bad_request'): Promise<T> {
  const raw = await readJson<unknown>(c, limit)
  const result = schema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    const path = issue?.path.join('.') || 'body'
    throw new ApiError(400, code, `${path}: ${issue?.message ?? 'Invalid value'}`)
  }
  return result.data
}

export const developmentXgetRoutes = new Hono<AppBindings>()

const settingsRoutes = new Hono<AppBindings>()
settingsRoutes.use('*', requireAuth)

settingsRoutes.get('/', async (c) => {
  const { overrides, tokenHash, updatedAt } = await readXgetSettingsRow(c.env.DB)
  const config = configFromOverrides(overrides)
  return c.json({
    ok: true,
    data: {
      proxy_base_url: `${new URL(c.req.url).origin}${XGET_PROXY_PREFIX}`,
      platform_count: XGET_PLATFORMS.length,
      has_proxy_token: tokenHash !== '',
      can_manage: c.get('user')?.role === 'owner',
      config_version: updatedAt,
      config: configView(config),
    },
  })
})

settingsRoutes.get('/export', async (c) => {
  requireOwner(c)
  const config = configFromOverrides(await readXgetOverrides(c.env.DB))
  return c.json({
    ok: true,
    data: {
      version: 1 as const,
      exported_at: new Date().toISOString(),
      config: configView(config),
    },
  })
})

settingsRoutes.post('/import', async (c) => {
  requireOwner(c)
  const body = await parseBody(c, XgetSettingsImportSchema, JSON_BODY_LIMITS.settings, 'xget_invalid_settings')
  const expectedVersion = body.expected_updated_at
  if (expectedVersion !== undefined) {
    const currentVersion = await readXgetSettingsVersion(c.env.DB)
    if (currentVersion !== expectedVersion) {
      throw new ApiError(409, 'xget_settings_conflict', 'Xget settings changed elsewhere; reload and retry')
    }
    invalidateXgetSettingsCache(c.env.DB)
  }
  const existing = await readXgetOverrides(c.env.DB)
  const next = patchToOverrides(body.config, existing)
  const config = configFromOverrides(next)
  const now = Date.now()
  const nextOverrides = overridesFromConfig(config)
  if (expectedVersion !== undefined) {
    const written = await writeXgetOverridesIfVersion(c.env.DB, nextOverrides, now, expectedVersion)
    if (!written) {
      throw new ApiError(409, 'xget_settings_conflict', 'Xget settings changed elsewhere; reload and retry')
    }
  } else {
    await writeXgetOverrides(c.env.DB, nextOverrides, now)
  }
  await recordXgetAudit(c.env.DB, {
    at: now,
    actor: `user:${c.get('userId')}`,
    action: 'settings.import',
    detail: Object.keys(body.config).sort().join(','),
  })
  await pruneXgetAudit(c.env.DB, now - 365 * 86_400_000)
  return c.json({ ok: true, data: { config: configView(config), config_version: now } })
})

settingsRoutes.post('/cache/purge', async (c) => {
  requireOwner(c)
  const existing = await readXgetOverrides(c.env.DB)
  const current = configFromOverrides(existing)
  const nextGeneration = current.CACHE_GENERATION >= XGET_CONFIG_LIMITS.cacheGeneration.max
    ? 1
    : current.CACHE_GENERATION + 1
  const next = overridesFromConfig({
    ...current,
    CACHE_GENERATION: nextGeneration,
  })
  const now = Date.now()
  await writeXgetOverrides(c.env.DB, next, now)
  await recordXgetAudit(c.env.DB, {
    at: now,
    actor: `user:${c.get('userId')}`,
    action: 'cache.purge',
    detail: `generation:${nextGeneration}`,
  })
  return c.json({ ok: true, data: { cache_generation: nextGeneration } })
})

settingsRoutes.get('/audit', async (c) => {
  requireOwner(c)
  const limitRaw = c.req.query('limit')
  const offsetRaw = c.req.query('offset')
  const limit = limitRaw === undefined ? 20 : Number(limitRaw)
  const offset = offsetRaw === undefined ? 0 : Number(offsetRaw)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new ApiError(400, 'bad_request', 'limit must be an integer between 1 and 100')
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > 10_000) {
    throw new ApiError(400, 'bad_request', 'offset must be an integer between 0 and 10000')
  }
  const action = c.req.query('action')?.trim() || null
  if (action && !/^[a-z][a-z._-]{0,39}$/.test(action)) {
    throw new ApiError(400, 'bad_request', 'action must be a lowercase audit action name')
  }
  const page = await readXgetAudit(c.env.DB, { action, limit, offset })
  return c.json({ ok: true, data: page })
})

settingsRoutes.put('/', async (c) => {
  requireOwner(c)
  const body = await parseBody(c, XgetSettingsPatchSchema, JSON_BODY_LIMITS.settings, 'xget_invalid_settings')
  const expectedVersion = body.expected_updated_at
  if (expectedVersion !== undefined) {
    const currentVersion = await readXgetSettingsVersion(c.env.DB)
    if (currentVersion !== expectedVersion) {
      throw new ApiError(409, 'xget_settings_conflict', 'Xget settings changed elsewhere; reload and retry')
    }
    invalidateXgetSettingsCache(c.env.DB)
  }
  const existing = await readXgetOverrides(c.env.DB)
  const next = patchToOverrides(body, existing)
  const config = configFromOverrides(next)
  const now = Date.now()
  const nextOverrides = overridesFromConfig(config)
  if (expectedVersion !== undefined) {
    const written = await writeXgetOverridesIfVersion(c.env.DB, nextOverrides, now, expectedVersion)
    if (!written) {
      throw new ApiError(409, 'xget_settings_conflict', 'Xget settings changed elsewhere; reload and retry')
    }
  } else {
    await writeXgetOverrides(c.env.DB, nextOverrides, now)
  }
  await recordXgetAudit(c.env.DB, {
    at: now,
    actor: `user:${c.get('userId')}`,
    action: 'settings.update',
    detail: Object.keys(body).sort().join(','),
  })
  await pruneXgetAudit(c.env.DB, now - 365 * 86_400_000)
  return c.json({ ok: true, data: { config: configView(config), config_version: now } })
})

settingsRoutes.put('/token', async (c) => {
  requireOwner(c)
  const body = await parseBody(c, XgetTokenSchema, JSON_BODY_LIMITS.settings, 'xget_invalid_settings')
  const token = body.token.trim()
  if (token && (token.length < XGET_TOKEN_MIN_LENGTH || token.length > XGET_TOKEN_MAX_LENGTH)) {
    throw new ApiError(
      400,
      'xget_token_length',
      `The token must be ${XGET_TOKEN_MIN_LENGTH}-${XGET_TOKEN_MAX_LENGTH} characters`,
      { min: XGET_TOKEN_MIN_LENGTH, max: XGET_TOKEN_MAX_LENGTH },
    )
  }
  if (token && !XGET_TOKEN_PATTERN.test(token)) {
    throw new ApiError(
      400,
      'xget_token_charset',
      'The token may only contain letters, digits, dot, underscore and hyphen',
    )
  }
  const tokenHash = token ? await hashToken(token) : ''
  const now = Date.now()
  await writeXgetTokenHash(c.env.DB, tokenHash, now)
  await recordXgetAudit(c.env.DB, {
    at: now,
    actor: `user:${c.get('userId')}`,
    action: token ? 'token.set' : 'token.clear',
  })
  return c.json({ ok: true, data: { has_proxy_token: Boolean(token) } })
})

settingsRoutes.post('/test', async (c) => {
  const body = await parseBody(c, XgetTestPathSchema, JSON_BODY_LIMITS.settings, 'xget_invalid_settings')
  const pathname = body.path.trim()
  if (!pathname.startsWith('/')) {
    throw new ApiError(
      400,
      'xget_path_prefix',
      'path must start with /, for example /gh/microsoft/vscode',
    )
  }
  const result = resolveProxyTarget(pathname, await readXgetOverrides(c.env.DB))
  if (!result.ok) throw new ApiError(400, 'xget_invalid_settings', result.error)
  return c.json({ ok: true, data: { platform: result.platform, target_url: result.targetUrl } })
})

// The probe runs through the same engine an external client hits, so a green result covers DNS,
// TLS, the upstream redirect chain and the response pipeline — not just a stored-hash comparison.
const TOKEN_PROBE_PATH = '/npm/-/ping'

settingsRoutes.post('/probe', async (c) => {
  requireOwner(c)
  const userId = c.get('userId') ?? ''
  if (!checkRateLimit(`xget-probe:${userId}`, 10, 60_000).ok) {
    throw new ApiError(429, 'xget_rate_limited', 'Too many connectivity probes; retry in a minute')
  }
  const body = await parseBody(c, XgetTestPathSchema, JSON_BODY_LIMITS.settings, 'xget_invalid_settings')
  const pathname = body.path.trim()
  if (!pathname.startsWith('/')) {
    throw new ApiError(
      400,
      'xget_path_prefix',
      'path must start with /, for example /gh/microsoft/vscode',
    )
  }
  const overrides = await readXgetOverrides(c.env.DB)
  const target = resolveProxyTarget(pathname, overrides)
  if (!target.ok) throw new ApiError(400, 'xget_invalid_settings', target.error)
  const origin = new URL(c.req.url).origin
  const started = Date.now()
  const response = await handleXgetRequest(
    new Request(new URL(pathname, origin).toString(), { method: 'HEAD' }),
    overrides,
    `${origin}${XGET_PROXY_PREFIX}`,
  )
  const latency = Date.now() - started
  const cache = response.headers.get('X-Cache-Status')
  await response.body?.cancel().catch(() => undefined)
  return c.json({
    ok: true,
    data: {
      platform: target.platform,
      target_url: target.targetUrl,
      ok: response.ok,
      status: response.status,
      latency_ms: latency,
      cache,
    },
  })
})

settingsRoutes.post('/token/test', async (c) => {
  requireOwner(c)
  const body = await parseBody(c, XgetTokenTestSchema, JSON_BODY_LIMITS.settings, 'xget_invalid_settings')
  const { overrides, tokenHash } = await readXgetSettingsRow(c.env.DB)
  if (!tokenHash) {
    return c.json({
      ok: true,
      data: {
        token_configured: false,
        token_matched: false,
        gate_accepted: false,
        probe: null,
      } satisfies XgetTokenTestResult,
    })
  }

  const provided = body.token?.trim() ?? ''
  if (!provided) {
    return c.json({
      ok: true,
      data: {
        token_configured: true,
        token_matched: false,
        gate_accepted: false,
        probe: null,
      } satisfies XgetTokenTestResult,
    })
  }
  const tokenMatched = sameHash(await hashToken(provided), tokenHash)
  const config = configFromOverrides(overrides)
  const gateAccepted = await tokenGateAccepts(config, tokenHash, provided, undefined, undefined)
  if (!gateAccepted) {
    return c.json({
      ok: true,
      data: {
        token_configured: true,
        token_matched: tokenMatched,
        gate_accepted: false,
        probe: null,
      } satisfies XgetTokenTestResult,
    })
  }
  const userId = c.get('userId') ?? ''
  if (!checkRateLimit(`xget-token-test:${userId}`, 10, 60_000).ok) {
    throw new ApiError(429, 'xget_rate_limited', 'Too many token tests; retry in a minute')
  }
  const origin = new URL(c.req.url).origin
  const started = Date.now()
  const response = await handleXgetRequest(
    new Request(new URL(TOKEN_PROBE_PATH, origin).toString(), { method: 'HEAD' }),
    overrides,
    `${origin}${XGET_PROXY_PREFIX}`,
  )
  await response.body?.cancel().catch(() => undefined)
  return c.json({
    ok: true,
    data: {
      token_configured: true,
      token_matched: tokenMatched,
      gate_accepted: true,
      probe: {
        ok: response.ok,
        status: response.status,
        latency_ms: Date.now() - started,
      },
    } satisfies XgetTokenTestResult,
  })
})

const statsRoutes = new Hono<AppBindings>()
statsRoutes.use('*', requireAuth)

function parseStatsDays(c: Context<AppBindings>): number | null {
  const raw = c.req.query('days')
  if (raw === undefined || raw === '' || raw === 'all') return null
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > XGET_STATS_MAX_DAYS) {
    throw new ApiError(
      400,
      'xget_invalid_days',
      `days must be an integer between 1 and ${XGET_STATS_MAX_DAYS}, or all`,
      { max: XGET_STATS_MAX_DAYS },
    )
  }
  return parsed
}

function parseStatsCategory(c: Context<AppBindings>): XgetCategory | null {
  const raw = c.req.query('category')
  if (raw === undefined || raw === '' || raw === 'all') return null
  const category = XGET_CATEGORIES.find((entry) => entry === raw)
  if (!category) {
    throw new ApiError(
      400,
      'bad_request',
      `category must be one of ${XGET_CATEGORIES.join(', ')}`,
    )
  }
  return category
}

statsRoutes.get('/summary', async (c) => {
  const summary: XgetStatsSummary = await readStatsSummary(
    c.env.DB,
    parseStatsDays(c),
    parseStatsCategory(c),
  )
  return c.json({ ok: true, data: summary })
})

statsRoutes.get('/export', async (c) => {
  const days = parseStatsDays(c)
  const category = parseStatsCategory(c)
  // The first page is read before the response starts, so a rejected query still answers with a
  // status line instead of a half-written file. Every later page is fetched inside the stream, which
  // keeps one export in bounded memory however long the history has grown.
  let cursor: XgetStatsCursor | undefined
  let page = await readStatsRows(c.env.DB, days, category, {
    limit: XGET_STATS_EXPORT_PAGE_SIZE,
  })
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        controller.enqueue(encoder.encode('day,platform,ok,count\n'))
        for (;;) {
          if (page.length === 0) break
          const lines = page.map((row) => `${row.day},${row.platform},${row.ok},${row.count}`)
          controller.enqueue(encoder.encode(`${lines.join('\n')}\n`))
          if (page.length < XGET_STATS_EXPORT_PAGE_SIZE) break
          const last = page.at(-1)
          if (!last) break
          cursor = { day: last.day, platform: last.platform, ok: last.ok }
          page = await readStatsRows(c.env.DB, days, category, {
            limit: XGET_STATS_EXPORT_PAGE_SIZE,
            after: cursor,
          })
        }
        controller.close()
      } catch (error) {
        controller.error(error)
      }
    },
  })
  const headers = addSecurityHeaders(
    new Headers({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="xget-stats-${days ?? 'all'}.csv"`,
      'Cache-Control': 'private, no-store',
    }),
  )
  return new Response(body, { status: 200, headers })
})

statsRoutes.delete('/', async (c) => {
  requireOwner(c)
  const now = Date.now()
  await clearXgetStats(c.env.DB)
  await recordXgetAudit(c.env.DB, {
    at: now,
    actor: `user:${c.get('userId')}`,
    action: 'stats.clear',
  })
  return c.json({ ok: true, data: { cleared: true } })
})

developmentXgetRoutes.get('/catalog', requireAuth, async (c) => {
  const url = new URL(c.req.url)
  return c.json({
    ok: true,
    data: {
      version: 1,
      base_url: `${url.origin}${XGET_PROXY_PREFIX}`,
      platforms: XGET_PLATFORMS.map((platform) => ({
        key: platform.key,
        name: platform.name,
        prefix: xgetPathPrefix(platform.key),
        upstream: platform.upstreamBase,
        category: platform.category,
        hosts: platform.hosts,
        example: platform.example,
      })),
    },
  })
})

developmentXgetRoutes.route('/settings', settingsRoutes)
developmentXgetRoutes.route('/stats', statsRoutes)

async function serveXgetProxy(c: Context<AppBindings>, pathname: string): Promise<Response> {
  const settings = await readXgetSettingsRow(c.env.DB)
  const config = createConfig(settings.overrides)
  const storedHash = settings.tokenHash
  const url = new URL(c.req.url)
  const waitUntil = executionWaitUntil(c)
  const userId = c.get('userId')
  const actorKey = userId ? `user:${userId}` : await anonymousActorKey(requestClientIp(c))
  const auditActor = actorKey

  if (!isCorsPreflight(c) && config.RATE_LIMIT_PER_MINUTE > 0) {
    const localLimit = checkRateLimit(
      `xget:${actorKey}`,
      config.RATE_LIMIT_PER_MINUTE,
      60_000,
    )
    let limit = localLimit
    if (localLimit.ok) {
      const sharedLimit = await meterXgetAcrossIsolates(
        c.env,
        actorKey,
        config.RATE_LIMIT_PER_MINUTE,
        60_000,
      )
      if (sharedLimit) {
        limit = {
          ok: sharedLimit.allowed,
          retryAfterSec: sharedLimit.retryAfter,
          firstBlock: sharedLimit.firstBlock === true,
        }
      }
    }
    if (!limit.ok) {
      if (limit.firstBlock) {
        const audit = recordXgetAudit(c.env.DB, {
          at: Date.now(),
          actor: auditActor,
          action: 'proxy.rate_limited',
          detail: platformFromPath(pathname) ?? 'unknown',
        })
        if (waitUntil) {
          waitUntil(audit)
        } else {
          await audit
        }
      }
      return proxyErrorResponse(
        c,
        config,
        429,
        'xget_rate_limited',
        'too many requests to the Xget proxy',
        { 'Retry-After': String(limit.retryAfterSec) },
      )
    }
  }

  let provided = ''
  const strictAccess = config.PROXY_ACCESS_MODE === 'strict'
  const tokenRequired = storedHash !== '' || !config.ALLOW_ANONYMOUS || strictAccess
  const sessionExempt =
    Boolean(userId) && (!strictAccess || c.get('user')?.role === 'owner')
  if (tokenRequired && !sessionExempt && !isCorsPreflight(c)) {
    provided = proxyTokenFrom(c)
    if (!(await tokenGateAccepts(config, storedHash, provided, userId, c.get('user')?.role))) {
      if (shouldRecordXgetAudit(c.env.DB, 'proxy.denied', auditActor)) {
        const audit = recordXgetAudit(c.env.DB, {
          at: Date.now(),
          actor: auditActor,
          action: 'proxy.denied',
          detail: storedHash ? 'invalid-token' : 'anonymous-disabled',
        })
        if (waitUntil) {
          waitUntil(audit)
        } else {
          await audit
        }
      }
      return proxyErrorResponse(
        c,
        config,
        401,
        'UNAUTHORIZED',
        storedHash ? 'invalid proxy token' : 'anonymous access is disabled',
      )
    }
  }

  const engineUrl = new URL(`${pathname}${url.search}`, url.origin)
  const overrides = settings.overrides
  const request = new Request(engineUrl.toString(), c.req.raw)
  const response = await handleXgetRequest(
    request,
    overrides,
    `${url.origin}${XGET_PROXY_PREFIX}`,
    waitUntil,
  )
  const isIndexRequest = pathname === '/' || pathname === ''
  const platform = platformFromPath(pathname)
  const cacheHeader = response.headers.get('X-Cache-Status')
  const cacheStat: 'HIT' | 'MISS' | 'BYPASS' | null =
    cacheHeader === 'HIT' || cacheHeader === 'MISS' || cacheHeader === 'BYPASS'
      ? cacheHeader
      : null
  const prune = pruneXgetAuditIfDue(c.env.DB)
  if (waitUntil) {
    if (!isIndexRequest) {
      waitUntil(recordProxyRequestStats(c.env.DB, platform, response.status, cacheStat, waitUntil))
    }
    waitUntil(prune)
  } else {
    if (!isIndexRequest) {
      await recordProxyRequestStats(c.env.DB, platform, response.status, cacheStat)
      // Without waitUntil the runtime cannot finish a background flush, so pay the batch inline.
      await flushXgetStats(c.env.DB)
    }
    await prune
  }
  return response
}

developmentXgetRoutes.use('*', async (c, next) => {
  if (!isXgetProxyPath(c.req.path)) return next()
  const pathname = new URL(c.req.url).pathname.slice(XGET_PROXY_PREFIX.length) || '/'
  return serveXgetProxy(c, pathname)
})

/**
 * Root-level Docker Registry entry: `docker pull <host>/library/nginx` reaches `/v2/...` without the
 * `/api/development/xget` prefix. Docker Hub is the default platform; `/v2/cr/<platform>/...` keeps
 * the explicit registry selection and `/v2/auth` maps onto the Docker Hub token endpoint. The request
 * still goes through the same token gate, limiter, audit and statistics as the prefixed route.
 */
export async function handleXgetRootDockerRequest(c: Context<AppBindings>): Promise<Response> {
  const pathname = new URL(c.req.url).pathname
  let enginePath: string
  if (pathname === '/v2' || pathname === '/v2/') {
    enginePath = '/v2/'
  } else if (pathname === '/v2/auth' || pathname === '/v2/auth/') {
    enginePath = '/cr/docker/v2/auth'
  } else if (pathname.startsWith('/v2/cr/')) {
    enginePath = pathname
  } else {
    enginePath = `/v2/cr/docker${pathname.slice(3)}`
  }
  return serveXgetProxy(c, enginePath)
}
