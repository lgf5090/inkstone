/**
 * Browser Rendering: one page, one mode, one account's allowance.
 *
 * Cloudflare allows a small amount of browser time per account per day, so the service has to choose
 * an account, keep a short cool-down between renders (ten seconds, so a burst does not burn the day),
 * and hand the work to another account when one is out. The reference module kept a token bucket in
 * memory and a timer to reset it at UTC midnight; a Worker has no reliable timer across requests, so
 * "exhausted" here is stored with the day it belongs to and simply stops applying the next day.
 */
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { accountHasFeature, loadActiveAccounts, loadAccount, type CloudflareAccountRow } from './accounts'
import { cfFetchRaw } from './cf-api'
import { incrementQuota, setExhausted, getQuotaForAccount, getQuotaToday, QUOTA_LIMITS } from './quota'

export const RENDER_MODES = ['screenshot', 'content', 'markdown', 'pdf', 'links', 'json', 'scrape', 'snapshot', 'accessibility-tree', 'crawl'] as const
export type RenderMode = typeof RENDER_MODES[number]

export const RENDER_BROWSERS = ['chrome', 'kitesurf'] as const
export type RenderBrowser = typeof RENDER_BROWSERS[number]

export interface RenderResult {
  mode: RenderMode
  duration: number
  browserMsUsed: number
  screenshot?: string
  pdf?: string
  html?: string
  markdown?: string
  links?: unknown
  json?: unknown
  scrape?: unknown
  snapshot?: unknown
  accessibilityTree?: unknown
  jobId?: string
}

export interface RenderInput {
  url: string
  mode: RenderMode
  browser: RenderBrowser
  accountId?: string
  prompt?: string
  schema?: Record<string, unknown>
  selectors?: string[]
  formats?: string[]
  limit?: number
  depth?: number
}

const TOKEN_INTERVAL_MS = 10_000
const MAX_COOLDOWN_SECONDS = 300

interface RenderState {
  lastUsedAt: number
  cooldownUntil: number
}

/** Forget every cool-down. Called by the module's cache-clear action. */
export async function resetRenderState(env: Env, userId: string): Promise<void> {
  await env.DB.prepare('DELETE FROM cloudflare_render_state WHERE user_id = ?').bind(userId).run()
}

async function readRenderState(env: Env, userId: string, accountId: string): Promise<RenderState> {
  const row = await env.DB.prepare(
    'SELECT last_used_at, cooldown_until FROM cloudflare_render_state WHERE user_id = ? AND account_id = ?',
  ).bind(userId, accountId).first<{ last_used_at: number; cooldown_until: number }>()
  return { lastUsedAt: row?.last_used_at ?? 0, cooldownUntil: row?.cooldown_until ?? 0 }
}

async function readAllRenderStates(env: Env, userId: string): Promise<Map<string, RenderState>> {
  const rows = await env.DB.prepare(
    'SELECT account_id, last_used_at, cooldown_until FROM cloudflare_render_state WHERE user_id = ?',
  ).bind(userId).all<{ account_id: string; last_used_at: number; cooldown_until: number }>()
  return new Map((rows.results ?? []).map((row) => [row.account_id, {
    lastUsedAt: row.last_used_at,
    cooldownUntil: row.cooldown_until,
  }]))
}

async function markRenderUsed(env: Env, userId: string, accountId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO cloudflare_render_state (user_id, account_id, last_used_at, cooldown_until)
     VALUES (?, ?, ?, 0)
     ON CONFLICT(user_id, account_id) DO UPDATE SET last_used_at = excluded.last_used_at`,
  ).bind(userId, accountId, Date.now()).run()
}

async function markRenderCooldown(env: Env, userId: string, accountId: string, ms: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO cloudflare_render_state (user_id, account_id, last_used_at, cooldown_until)
     VALUES (?, ?, 0, ?)
     ON CONFLICT(user_id, account_id) DO UPDATE SET
       cooldown_until = MAX(cooldown_until, excluded.cooldown_until)`,
  ).bind(userId, accountId, Date.now() + ms).run()
}

/** The quota row is the authoritative "this account is done for today" signal, across isolates. */
function isSpent(quota: { count: number; exhausted: boolean } | undefined): boolean {
  return Boolean(quota?.exhausted) || (quota?.count ?? 0) >= QUOTA_LIMITS.browser_render_seconds
}

function quotaMap(rows: Awaited<ReturnType<typeof getQuotaToday>>): Map<string, { count: number; exhausted: boolean }> {
  return new Map(rows.map((row) => [row.account_id, { count: row.count, exhausted: row.exhausted === 1 }]))
}

export interface RenderUsageEntry {
  row: CloudflareAccountRow
  auth: Awaited<ReturnType<typeof loadAccount>>['auth']
}

type Acquire =
  | { kind: 'ok'; account: RenderUsageEntry }
  | { kind: 'cooling'; waitMs: number }
  | { kind: 'exhausted' }

async function acquireAccount(env: Env, userId: string): Promise<Acquire> {
  const candidates = (await loadActiveAccounts(env, userId))
    .filter(({ row }) => row.cf_account_id && accountHasFeature(row, 'browser_render') && row.is_active === 1)
  const now = Date.now()
  const [states, usage] = await Promise.all([
    readAllRenderStates(env, userId),
    getQuotaToday(env, userId, 'browser_render_seconds'),
  ])
  const quotas = quotaMap(usage)
  let shortestWait = Number.POSITIVE_INFINITY
  let anyAvailable = false
  for (const candidate of candidates) {
    if (isSpent(quotas.get(candidate.row.id))) continue
    anyAvailable = true
    const state = states.get(candidate.row.id)
    const cooldownUntil = state?.cooldownUntil ?? 0
    if (cooldownUntil > now) {
      shortestWait = Math.min(shortestWait, cooldownUntil - now)
      continue
    }
    const elapsed = now - (state?.lastUsedAt ?? 0)
    if (elapsed >= TOKEN_INTERVAL_MS) {
      await markRenderUsed(env, userId, candidate.row.id)
      return { kind: 'ok', account: candidate }
    }
    shortestWait = Math.min(shortestWait, TOKEN_INTERVAL_MS - elapsed)
  }
  return anyAvailable ? { kind: 'cooling', waitMs: shortestWait } : { kind: 'exhausted' }
}

/** The one Base64 we need: bytes a browser produced, turned into a data URL. */
function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

export async function renderPage(
  env: Env,
  userId: string,
  account: RenderUsageEntry,
  input: RenderInput,
): Promise<RenderResult> {
  const cfAccountId = account.row.cf_account_id
  if (!cfAccountId) throw ApiError.badRequest('This account has no Cloudflare account id')
  const query = input.browser === 'kitesurf' ? '?browser=kitesurf' : ''
  const started = Date.now()
  const body: Record<string, unknown> = { url: input.url }
  if (input.mode === 'json') {
    if (input.prompt) body.prompt = input.prompt
    if (input.schema) body.response_format = { type: 'json_schema', json_schema: input.schema }
  }
  if (input.mode === 'scrape') {
    body.elements = (input.selectors ?? ['body']).map((selector) => ({ selector }))
  }
  if (input.mode === 'snapshot') {
    body.formats = input.formats && input.formats.length > 0 ? input.formats : ['content', 'screenshot']
  }
  if (input.mode === 'accessibility-tree') body.interestingOnly = true
  if (input.mode === 'crawl') {
    if (input.limit !== undefined) body.limit = input.limit
    if (input.depth !== undefined) body.depth = input.depth
    body.formats = input.formats && input.formats.length > 0 ? input.formats : ['markdown']
  }
  const response = await cfFetchRaw(
    account.auth,
    `/accounts/${cfAccountId}/browser-rendering/${input.mode}${query}`,
    {
      method: 'POST',
      body,
      timeoutMs: 300_000,
    },
  )

  const browserMs = Number.parseInt(response.headers.get('x-browser-ms-used') ?? '0', 10) || 0
  if (!response.ok) {
    if (browserMs > 0) await incrementQuota(env, userId, account.row.id, 'browser_render_seconds', Math.ceil(browserMs / 1000))
    const body = await response.text()
    const retryAfter = Number.parseInt(response.headers.get('retry-after') ?? '0', 10) || 0
    const error = new ApiError(502, 'cloudflare_upstream', body.slice(0, 300) || `Browser rendering answered HTTP ${response.status}`)
    ;(error as ApiError & { retryAfter?: number }).retryAfter = retryAfter
    ;(error as ApiError & { upstreamStatus?: number }).upstreamStatus = response.status
    throw error
  }

  const result: RenderResult = { mode: input.mode, duration: 0, browserMsUsed: browserMs }
  switch (input.mode) {
    case 'screenshot':
      result.screenshot = `data:image/png;base64,${toBase64(new Uint8Array(await response.arrayBuffer()))}`
      break
    case 'pdf':
      result.pdf = `data:application/pdf;base64,${toBase64(new Uint8Array(await response.arrayBuffer()))}`
      break
    case 'content': {
      const contentType = response.headers.get('content-type') ?? ''
      if (contentType.includes('application/json')) {
        const json = await response.json() as { result?: unknown }
        result.html = typeof json.result === 'string' ? json.result : JSON.stringify(json.result ?? json)
      } else {
        result.html = await response.text()
      }
      break
    }
    case 'markdown': {
      const contentType = response.headers.get('content-type') ?? ''
      if (contentType.includes('application/json')) {
        const json = await response.json() as { result?: unknown }
        result.markdown = typeof json.result === 'string' ? json.result : JSON.stringify(json.result ?? json)
      } else {
        result.markdown = await response.text()
      }
      break
    }
    case 'links': {
      const json = await response.json() as { result?: unknown }
      result.links = json.result ?? json
      break
    }
    case 'json': {
      const json = await response.json() as { result?: unknown }
      result.json = json.result ?? json
      break
    }
    case 'scrape': {
      const json = await response.json() as { result?: unknown }
      result.scrape = json.result ?? json
      break
    }
    case 'snapshot': {
      const json = await response.json() as { result?: unknown }
      result.snapshot = json.result ?? json
      break
    }
    case 'accessibility-tree': {
      const json = await response.json() as { result?: unknown }
      result.accessibilityTree = json.result ?? json
      break
    }
    case 'crawl': {
      const json = await response.json() as { result?: unknown }
      result.jobId = typeof json.result === 'string' ? json.result : ''
      break
    }
  }
  result.duration = browserMs > 0 ? browserMs / 1000 : (Date.now() - started) / 1000
  await incrementQuota(env, userId, account.row.id, 'browser_render_seconds', Math.max(1, Math.ceil(result.duration)))
  return result
}

function isDailyLimit(message: string): boolean {
  return /browser time limit exceeded|browser limit/i.test(message)
}

export interface RenderOutcome {
  result: RenderResult
  accountId: string
}

/**
 * Render with an explicit account, or let the service choose and fail over once.
 *
 * A daily-limit refusal marks the account and tries exactly one more; retrying in a loop would walk
 * every account in one request and still return nothing when they are all out.
 */
export async function renderWithFailover(env: Env, userId: string, input: RenderInput): Promise<RenderOutcome> {
  let chosen: RenderUsageEntry
  if (input.accountId) {
    const loaded = await loadAccount(env, userId, input.accountId)
    if (!accountHasFeature(loaded.row, 'browser_render')) {
      throw ApiError.badRequest('That account does not have browser rendering enabled')
    }
    const [quota, state] = await Promise.all([
      getQuotaForAccount(env, userId, loaded.row.id, 'browser_render_seconds'),
      readRenderState(env, userId, loaded.row.id),
    ])
    if (isSpent(quota ? { count: quota.count, exhausted: quota.exhausted === 1 } : undefined)) {
      throw new ApiError(429, 'cloudflare_quota_exceeded', 'This account has used its browser time for today')
    }
    const now = Date.now()
    const waitMs = Math.max(
      state.cooldownUntil - now,
      TOKEN_INTERVAL_MS - (now - state.lastUsedAt),
    )
    if (waitMs > 0) {
      throw new ApiError(429, 'too_many_attempts', `Browser rendering is cooling down; retry in ${Math.ceil(waitMs / 1000)}s`)
    }
    await markRenderUsed(env, userId, loaded.row.id)
    chosen = loaded
  } else {
    const acquired = await acquireAccount(env, userId)
    if (acquired.kind === 'exhausted') {
      throw new ApiError(429, 'cloudflare_quota_exceeded', 'Every Cloudflare account has used its browser time for today')
    }
    if (acquired.kind === 'cooling') {
      throw new ApiError(429, 'too_many_attempts', `Browser rendering is cooling down; retry in ${Math.ceil(acquired.waitMs / 1000)}s`)
    }
    chosen = acquired.account
  }

  try {
    return { result: await renderPage(env, userId, chosen, input), accountId: chosen.row.id }
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    const retryAfter = (error as ApiError & { retryAfter?: number }).retryAfter ?? 0
    if (!isDailyLimit(error.message)) {
      // A Retry-After is a short throughput signal, not proof that the day's allowance is gone: cool
      // this account for a bounded window and leave the exhausted flag alone.
      const cooldownSeconds = retryAfter > 0
        ? Math.min(retryAfter, MAX_COOLDOWN_SECONDS)
        : ((error as ApiError & { upstreamStatus?: number }).upstreamStatus === 429 ? 60 : 0)
      if (cooldownSeconds > 0) {
        await markRenderCooldown(env, userId, chosen.row.id, cooldownSeconds * 1000)
      }
      throw error
    }
    await setExhausted(env, userId, chosen.row.id, 'browser_render_seconds')
    if (input.accountId) throw new ApiError(429, 'cloudflare_quota_exceeded', 'This account has used its browser time for today')

    const retry = await acquireAccount(env, userId)
    if (retry.kind === 'exhausted') {
      throw new ApiError(429, 'cloudflare_quota_exceeded', 'Every Cloudflare account has used its browser time for today')
    }
    if (retry.kind === 'cooling') {
      throw new ApiError(429, 'too_many_attempts', `The next account is cooling down; retry in ${Math.ceil(retry.waitMs / 1000)}s`)
    }
    return { result: await renderPage(env, userId, retry.account, input), accountId: retry.account.row.id }
  }
}
