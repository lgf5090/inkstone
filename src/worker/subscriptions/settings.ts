/**
 * The account's subscription settings, and the credentials behind its channels.
 *
 * Two things here are deliberately unlike the reference project. A channel's configuration is stored
 * as one ciphertext rather than as forty columns, because it is a bundle nobody queries and because a
 * credential in a plain column is a credential in every backup and every log line. And the inbound
 * token is stored as a hash: the reference project could show a reader their token at any time, which
 * also meant the database could. Rotating it is one press, so nothing is lost.
 */
import { channelHint, channelDefinition, maskChannelConfig, secretFields } from '@shared/subscriptions/channels'
import {
  DEFAULT_SETTINGS,
  LABEL_MAX,
  areValidNotificationHours,
  clampPaymentLimit,
  isCurrencyCode,
  isRateValue,
  normalizeBudgetCategories,
  normalizeNotificationHours,
  normalizeDigestHour,
  isDigestFrequency,
  isValidDigestHour,
  normalizeRateOverrides,
  type ChannelKind,
  type ChannelState,
  type CategoryBudgets,
  type CurrencyCode,
  type NotifyLocale,
  type RateOverrides,
  type SubscriptionSettings,
} from '@shared/subscriptions/model'
import { getTimestampForTimezoneParts, getTimezoneDateParts, isValidTimezone } from '@shared/subscriptions/time'
import { decryptChannelConfig, encryptChannelConfig } from '../lib/crypto'
import { sha256Hex, timingSafeEqual } from '../lib/encoding'
import { newId, newSlug } from '../lib/id'
import type { Env } from '../env'

interface SettingsRow {
  user_id: string
  timezone: string
  notification_hours: string
  digest: string
  digest_hour: number
  next_digest_at: number
  show_lunar: number
  payment_history_limit: number
  locale: string
  base_currency: string
  budget_monthly: number | null
  inbound_token_hash: string
  inbound_token_hint: string
  calendar_token_hash: string
  calendar_token_hint: string
  updated_at: number
  rate_overrides: string
  budget_yearly: number | null
  budget_categories: string
}

interface ChannelRow {
  user_id: string
  id: string
  kind: string
  enabled: number
  config_ciphertext: string
  config_hint: string
  last_test_at: number | null
  last_test_status: string
  last_test_error: string
  created_at: number
  updated_at: number
}

const SETTINGS_COLUMNS = `user_id, timezone, notification_hours, digest, digest_hour, next_digest_at, show_lunar, payment_history_limit,
  locale, base_currency, budget_monthly, inbound_token_hash, inbound_token_hint, calendar_token_hash, calendar_token_hint, updated_at, rate_overrides,
  budget_yearly, budget_categories`

const CHANNEL_COLUMNS = `user_id, id, kind, enabled, config_ciphertext, config_hint, last_test_at,
  last_test_status, last_test_error, created_at, updated_at`

function parseHours(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown
    return normalizeNotificationHours(value)
  } catch {
    console.warn('[inkstone] Subscription notification window could not be read; using all hours.')
    return []
  }
}

/** A cache-shaped field that could not be read is an empty one: the feed answers, and nothing is guessed. */
function parseRates(raw: string): RateOverrides {
  try {
    return normalizeRateOverrides(JSON.parse(raw) as unknown)
  } catch {
    return {}
  }
}

/** The same rule for the ceilings: a cell that cannot be read is a reader who set none. */
function parseCategoryBudgets(raw: string): CategoryBudgets {
  try {
    return normalizeBudgetCategories(JSON.parse(raw) as unknown)
  } catch {
    return {}
  }
}

function toSettings(row: SettingsRow): SubscriptionSettings {
  return {
    timezone: isValidTimezone(row.timezone) ? row.timezone : DEFAULT_SETTINGS.timezone,
    notificationHours: parseHours(row.notification_hours),
    digest: isDigestFrequency(row.digest) ? row.digest : 'off',
    digestHour: normalizeDigestHour(row.digest_hour),
    showLunar: row.show_lunar === 1,
    paymentHistoryLimit: clampPaymentLimit(row.payment_history_limit),
    locale: row.locale === 'en-US' ? 'en-US' : 'zh-CN',
    baseCurrency: isCurrencyCode(row.base_currency) ? row.base_currency : DEFAULT_SETTINGS.baseCurrency,
    budgetMonthly: Number.isFinite(row.budget_monthly) && row.budget_monthly !== null ? row.budget_monthly : null,
    budgetYearly: Number.isFinite(row.budget_yearly) && row.budget_yearly !== null ? row.budget_yearly : null,
    budgetCategories: parseCategoryBudgets(row.budget_categories),
    rateOverrides: parseRates(row.rate_overrides),
    inboundTokenHint: row.inbound_token_hint,
    calendarTokenHint: row.calendar_token_hint,
  }
}

export function nextDigestAt(frequency: SubscriptionSettings['digest'], hour: number, timezone: string, now = Date.now()): number {
  if (frequency === 'off') return 0
  const parts = getTimezoneDateParts(now, timezone)
  const weekday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay()
  const addDays = frequency === 'weekly' ? (8 - weekday) % 7 : 0
  const at = (offset: number): number => {
    const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offset))
    return getTimestampForTimezoneParts({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour }, timezone)
  }
  let target = at(addDays)
  if (target < now) target = at(addDays + (frequency === 'weekly' ? 7 : 1))
  return target
}

export async function markDigestSent(db: D1Database, userId: string, settings: SubscriptionSettings, now = Date.now()): Promise<void> {
  await db.prepare(`UPDATE sub_settings SET next_digest_at = ?2 WHERE user_id = ?1`)
    .bind(userId, nextDigestAt(settings.digest, settings.digestHour, settings.timezone, now + 60_000)).run()
}

export async function dueDigestAccounts(db: D1Database, now: number): Promise<string[]> {
  const { results } = await db.prepare(`SELECT user_id FROM sub_settings WHERE digest != 'off' AND next_digest_at <= ?1`)
    .bind(now).all<{ user_id: string }>()
  return results.map((row) => row.user_id)
}

export async function loadSettings(db: D1Database, userId: string): Promise<SubscriptionSettings> {
  const row = await db.prepare(`SELECT ${SETTINGS_COLUMNS} FROM sub_settings WHERE user_id = ?1`)
    .bind(userId)
    .first<SettingsRow>()
  return row ? toSettings(row) : { ...DEFAULT_SETTINGS }
}

export interface SettingsPatch {
  timezone?: unknown
  notificationHours?: unknown
  digest?: unknown
  digestHour?: unknown
  showLunar?: unknown
  paymentHistoryLimit?: unknown
  locale?: unknown
  baseCurrency?: unknown
  budgetMonthly?: unknown
  budgetYearly?: unknown
  budgetCategories?: unknown
  rateOverrides?: unknown
}

/**
 * A ceiling as the account meant it, or null when they meant none.
 *
 * Absent keeps what was already stored; blank, zero and nonsense all mean no ceiling. Two ceilings — the
 * month's and the year's — are asked the same question, so they are read the same way.
 */
function ceilingOf(raw: unknown, kept: number | null): number | null {
  const value = raw === undefined ? kept : Number(raw)
  return value !== null && Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : null
}

/**
 * Write the settings a caller sent, keeping every field they did not.
 *
 * The timezone is the one field that can be wrong rather than merely absent: an unknown zone would
 * silently make every reminder land at the wrong hour, so it is refused instead of defaulted.
 */
export async function saveSettings(db: D1Database, userId: string, patch: SettingsPatch): Promise<SubscriptionSettings> {
  const current = await loadSettings(db, userId)
  const timezone = patch.timezone === undefined ? current.timezone : String(patch.timezone)
  if (!isValidTimezone(timezone)) throw new Error('invalid_timezone')
  const notificationHours = patch.notificationHours === undefined
    ? current.notificationHours
    : normalizeNotificationHours(patch.notificationHours)
  if (patch.notificationHours !== undefined && !areValidNotificationHours(patch.notificationHours)) {
    throw new Error('invalid_notification_hours')
  }
  if (patch.digest !== undefined && !isDigestFrequency(patch.digest)) throw new Error('invalid_digest')
  if (patch.digestHour !== undefined && !isValidDigestHour(patch.digestHour)) throw new Error('invalid_digest_hour')
  const digest = patch.digest === undefined ? current.digest : patch.digest as SubscriptionSettings['digest']
  const digestHour = patch.digestHour === undefined ? current.digestHour : normalizeDigestHour(patch.digestHour)
  const showLunar = patch.showLunar === undefined ? current.showLunar : patch.showLunar === true
  const limit = patch.paymentHistoryLimit === undefined
    ? current.paymentHistoryLimit
    : clampPaymentLimit(patch.paymentHistoryLimit)
  const locale: NotifyLocale = patch.locale === undefined
    ? current.locale
    : patch.locale === 'en-US' ? 'en-US' : 'zh-CN'
  // Refused rather than defaulted: a total silently converted to a currency the reader never picked is
  // a number that looks right and is not.
  if (patch.baseCurrency !== undefined && !isCurrencyCode(patch.baseCurrency)) throw new Error('invalid_base_currency')
  const baseCurrency: CurrencyCode = patch.baseCurrency === undefined ? current.baseCurrency : patch.baseCurrency as CurrencyCode
  // A budget that is absent, blank or not a number means "no ceiling", which is a different state from
  // a ceiling of zero and has to survive the round trip as null.
  const budgetMonthly = ceilingOf(patch.budgetMonthly, current.budgetMonthly)
  const budgetYearly = ceilingOf(patch.budgetYearly, current.budgetYearly)
  // The ceilings are sent as a whole map, the way the pins are: the editor shows every one of them, so a
  // save that left a name out is the reader removing it rather than forgetting it. A name that cannot be a
  // category, or a number that cannot be a price, is refused rather than dropped on the floor.
  let budgetCategories = current.budgetCategories
  if (patch.budgetCategories !== undefined) {
    const raw = patch.budgetCategories
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid_category_budgets')
    for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
      const label = name.trim()
      if (!label || label.length > LABEL_MAX) throw new Error(`invalid_category_budget:${name.slice(0, 24)}`)
      const numeric = Number(value)
      if (!Number.isFinite(numeric) || numeric <= 0) throw new Error(`invalid_category_budget:${label}`)
    }
    budgetCategories = normalizeBudgetCategories(raw)
  }
  // A pin the app cannot convert with is refused rather than dropped: the reader asked for their own
  // number, and totals quietly made from the feed instead would look exactly like the ones they asked for.
  // An empty object is a real answer — it clears every pin — so it is not the same as sending nothing.
  let rateOverrides = current.rateOverrides
  if (patch.rateOverrides !== undefined) {
    const raw = patch.rateOverrides
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid_rate_overrides')
    for (const [code, value] of Object.entries(raw as Record<string, unknown>)) {
      const upper = code.toUpperCase()
      if (!isCurrencyCode(upper) || upper === 'CNY') throw new Error(`invalid_rate_currency:${upper}`)
      if (!isRateValue(value)) throw new Error(`invalid_rate_value:${upper}`)
    }
    rateOverrides = normalizeRateOverrides(raw)
  }

  await db.prepare(
    `INSERT INTO sub_settings (${SETTINGS_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, '', '', '', '', ?12, ?13, ?14, ?15)
     ON CONFLICT(user_id) DO UPDATE SET
       timezone = excluded.timezone,
       notification_hours = excluded.notification_hours,
       digest = excluded.digest,
       digest_hour = excluded.digest_hour,
       next_digest_at = excluded.next_digest_at,
       show_lunar = excluded.show_lunar,
       payment_history_limit = excluded.payment_history_limit,
       locale = excluded.locale,
       base_currency = excluded.base_currency,
       budget_monthly = excluded.budget_monthly,
       rate_overrides = excluded.rate_overrides,
       budget_yearly = excluded.budget_yearly,
       budget_categories = excluded.budget_categories,
       updated_at = excluded.updated_at`,
  ).bind(
    userId,
    timezone,
    JSON.stringify(notificationHours),
    digest,
    digestHour,
    nextDigestAt(digest, digestHour, timezone),
    showLunar ? 1 : 0,
    limit,
    locale,
    baseCurrency,
    budgetMonthly,
    Date.now(),
    JSON.stringify(rateOverrides),
    budgetYearly,
    JSON.stringify(budgetCategories),
  ).run()

  return {
    timezone,
    notificationHours,
    digest,
    digestHour,
    showLunar,
    paymentHistoryLimit: limit,
    locale,
    baseCurrency,
    budgetMonthly,
    budgetYearly,
    budgetCategories,
    rateOverrides,
    inboundTokenHint: current.inboundTokenHint,
    calendarTokenHint: current.calendarTokenHint,
  }
}

export async function listChannels(db: D1Database, userId: string): Promise<ChannelState[]> {
  const { results } = await db.prepare(`SELECT ${CHANNEL_COLUMNS} FROM sub_channel WHERE user_id = ?1`)
    .bind(userId)
    .all<ChannelRow>()
  const byKind = new Map(results.map((row) => [row.kind, row]))
  return (Object.keys(CHANNEL_KIND_ORDER) as ChannelKind[]).map((kind) => channelState(kind, byKind.get(kind)))
}

export async function listChannelsWithConfig(env: Env, db: D1Database, userId: string): Promise<ChannelState[]> {
  const { results } = await db.prepare(`SELECT ${CHANNEL_COLUMNS} FROM sub_channel WHERE user_id = ?1`)
    .bind(userId)
    .all<ChannelRow>()
  const byKind = new Map(results.map((row) => [row.kind, row]))
  return Promise.all((Object.keys(CHANNEL_KIND_ORDER) as ChannelKind[]).map(async (kind) => {
    const row = byKind.get(kind)
    const config = row?.config_ciphertext ? await decryptChannelConfig(env, row.id, row.config_ciphertext) : null
    return channelState(kind, row, config ?? undefined)
  }))
}

function channelState(kind: ChannelKind, row: ChannelRow | undefined, config?: Record<string, unknown>): ChannelState {
  const configured = Boolean(row && (row.config_ciphertext || !channelHasSecrets(kind)))
  const configuredFields = config
    ? secretFields(kind).filter((key) => {
      const value = config[key]
      return typeof value === 'string' ? value.trim() !== '' : value !== undefined && value !== null
    })
    : []
  return {
    kind,
    enabled: row?.enabled === 1,
    configured,
    hint: row?.config_hint ?? '',
    config: config ? maskChannelConfig(kind, config) : {},
    configuredFields,
    lastTestAt: row?.last_test_at ? new Date(row.last_test_at).toISOString() : null,
    lastTestStatus: (row?.last_test_status === 'success' || row?.last_test_status === 'failed' ? row.last_test_status : '') as ChannelState['lastTestStatus'],
    lastTestError: row?.last_test_error ?? '',
  }
}

const CHANNEL_KIND_ORDER: Record<ChannelKind, true> = {
  inapp: true,
  telegram: true,
  notifyx: true,
  webhook: true,
  wechatbot: true,
  email: true,
  bark: true,
  gotify: true,
  serverchan: true,
  pushplus: true,
}

/**
 * Whether a kind has anything to keep secret.
 *
 * The in-app channel has no fields, so it holds no credential — and a channel that stores nothing must not
 * need the vault to be reachable before a reader can turn their own reminders on. The nine that do hold
 * credentials keep the ciphertext requirement, including in `enabledChannels`: a channel whose secret bundle
 * cannot be read is a channel that cannot send, and saying so is what the empty ciphertext already means.
 */
export function channelHasSecrets(kind: ChannelKind): boolean {
  return channelDefinition(kind).fields.length > 0
}

/**
 * A channel's stored configuration, decrypted.
 *
 * Returns null when the row is missing or the ciphertext cannot be read — which is not the same as an
 * empty configuration, and the caller treats it as "this channel cannot send" rather than as "this
 * channel is configured with nothing".
 */
export async function readChannelConfig(
  env: Env,
  db: D1Database,
  userId: string,
  kind: ChannelKind,
): Promise<{ row: ChannelRow; config: Record<string, unknown> } | null> {
  const row = await db.prepare(`SELECT ${CHANNEL_COLUMNS} FROM sub_channel WHERE user_id = ?1 AND kind = ?2`)
    .bind(userId, kind)
    .first<ChannelRow>()
  if (!row || !row.config_ciphertext) return null
  const config = await decryptChannelConfig(env, row.id, row.config_ciphertext)
  return config ? { row, config } : null
}

export interface ChannelSaveInput {
  enabled?: unknown
  config?: unknown
  clearFields?: unknown
}

/**
 * Save one channel, merging rather than replacing.
 *
 * A blank secret means "keep the one you have", which is the only way a reader can change a webhook
 * address without retyping a bot token the screen never showed them. A required field that is blank on
 * a channel with nothing stored is refused, because a channel that cannot send should not be enabled.
 */
export async function saveChannel(
  env: Env,
  db: D1Database,
  userId: string,
  kind: ChannelKind,
  input: ChannelSaveInput,
): Promise<ChannelState> {
  const existing = await db.prepare(`SELECT ${CHANNEL_COLUMNS} FROM sub_channel WHERE user_id = ?1 AND kind = ?2`)
    .bind(userId, kind)
    .first<ChannelRow>()
  const stored = existing && existing.config_ciphertext
    ? await decryptChannelConfig(env, existing.id, existing.config_ciphertext)
    : null

  const incoming = input.config && typeof input.config === 'object' && !Array.isArray(input.config)
    ? input.config as Record<string, unknown>
    : {}
  const definition = channelDefinition(kind)
  const merged: Record<string, unknown> = { ...(stored ?? {}) }
  for (const field of definition.fields) {
    if (!(field.key in incoming)) continue
    const value = incoming[field.key]
    if (field.type === 'password' && (value === '' || value === null || value === undefined)) continue
    if (field.type === 'switch') {
      merged[field.key] = value === true || value === 'true'
      continue
    }
    if (typeof value === 'string' && value.trim() === '') {
      delete merged[field.key]
      continue
    }
    merged[field.key] = typeof value === 'string' ? value.trim() : value
  }
  if (Array.isArray(input.clearFields)) {
    const allowed = new Set(definition.fields.map((field) => field.key))
    for (const key of input.clearFields) {
      if (typeof key === 'string' && allowed.has(key)) delete merged[key]
    }
  }

  const problem = validateChannelConfig(kind, merged)
  if (problem) throw new Error(problem)

  const id = existing?.id ?? newId()
  const ciphertext = channelHasSecrets(kind) ? await encryptChannelConfig(env, id, merged) : ''
  const hint = channelHint(kind, merged)
  const enabled = input.enabled === undefined ? existing?.enabled === 1 : input.enabled === true
  const now = Date.now()

  await db.prepare(
    `INSERT INTO sub_channel (${CHANNEL_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, '', '', ?7, ?7)
     ON CONFLICT(user_id, kind) DO UPDATE SET
       enabled = excluded.enabled,
       config_ciphertext = excluded.config_ciphertext,
       config_hint = excluded.config_hint,
       updated_at = excluded.updated_at`,
  ).bind(userId, id, kind, enabled ? 1 : 0, ciphertext, hint, now).run()

  const savedRow: ChannelRow = {
    user_id: userId,
    id,
    kind,
    enabled: enabled ? 1 : 0,
    config_ciphertext: ciphertext,
    config_hint: hint,
    last_test_at: existing?.last_test_at ?? null,
    last_test_status: existing?.last_test_status ?? '',
    last_test_error: existing?.last_test_error ?? '',
    created_at: existing?.created_at ?? now,
    updated_at: now,
  }
  return channelState(kind, savedRow, merged)
}

/** Remove a channel's configuration and switch it off; the row stays so its test history does too. */
export async function clearChannel(db: D1Database, userId: string, kind: ChannelKind): Promise<boolean> {
  const result = await db.prepare(
    `UPDATE sub_channel SET enabled = 0, config_ciphertext = '', config_hint = '', last_test_status = '', last_test_error = '', updated_at = ?3
      WHERE user_id = ?1 AND kind = ?2`,
  ).bind(userId, kind, Date.now()).run()
  return (result.meta.changes ?? 0) > 0
}

export async function recordChannelTest(
  db: D1Database,
  userId: string,
  kind: ChannelKind,
  status: 'success' | 'failed',
  error: string,
): Promise<void> {
  await db.prepare(
    `UPDATE sub_channel SET last_test_at = ?3, last_test_status = ?4, last_test_error = ?5, updated_at = ?3
      WHERE user_id = ?1 AND kind = ?2`,
  ).bind(userId, kind, Date.now(), status, error.slice(0, 500)).run()
}

/** The channels that may actually send, with their configuration already decrypted. */
export async function enabledChannels(
  env: Env,
  db: D1Database,
  userId: string,
): Promise<Array<{ kind: ChannelKind; config: Record<string, unknown> }>> {
  const { results } = await db.prepare(
    `SELECT kind FROM sub_channel WHERE user_id = ?1 AND enabled = 1`,
  ).bind(userId).all<{ kind: string }>()
  const out: Array<{ kind: ChannelKind; config: Record<string, unknown> }> = []
  for (const row of results) {
    const kind = row.kind as ChannelKind
    if (!(kind in CHANNEL_KIND_ORDER)) continue
    if (!channelHasSecrets(kind)) {
      out.push({ kind, config: {} })
      continue
    }
    const stored = await readChannelConfig(env, db, userId, kind)
    if (stored) out.push({ kind, config: stored.config })
  }
  return out
}

/**
 * The error a channel's configuration has, or null when it can send.
 *
 * Only the presence of the required fields is checked here. Whether the address is reachable is the
 * test button's question, and whether it is a safe address is the outbound guard's — a settings form
 * that refused a self-hosted server it could not reach would be refusing a correct answer.
 */
export function validateChannelConfig(kind: ChannelKind, config: Record<string, unknown>): string | null {
  const definition = channelDefinition(kind)
  for (const field of definition.fields) {
    if (!('required' in field) || !field.required) continue
    const value = config[field.key]
    if (typeof value !== 'string' || value.trim() === '') return `missing:${field.key}`
  }
  for (const field of definition.fields) {
    if (field.type !== 'url') continue
    const value = config[field.key]
    if (typeof value !== 'string' || !value.trim()) continue
    try {
      const parsed = new URL(value)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return `invalid_url:${field.key}`
    } catch {
      return `invalid_url:${field.key}`
    }
  }
  for (const field of definition.fields) {
    if (field.type !== 'json') continue
    const value = config[field.key]
    if (typeof value !== 'string' || !value.trim()) continue
    try {
      JSON.parse(value)
    } catch {
      return `invalid_json:${field.key}`
    }
  }
  return null
}

/**
 * A fresh inbound token, returned once.
 *
 * The plaintext never touches the database: what is stored is its digest and the last four characters
 * for the settings row to prove which token is in force. A reader who loses it rotates it, which is one
 * press and no data.
 */
export async function rotateInboundToken(db: D1Database, userId: string): Promise<{ token: string; hint: string }> {
  const token = newSlug()
  const hash = await sha256Hex(token)
  const hint = token.slice(-4)
  await db.prepare(
    `INSERT INTO sub_settings (user_id, timezone, notification_hours, digest, digest_hour, next_digest_at,
       show_lunar, payment_history_limit, locale, base_currency, budget_monthly, inbound_token_hash,
       inbound_token_hint, calendar_token_hash, calendar_token_hint, updated_at, rate_overrides,
       budget_yearly, budget_categories)
     VALUES (?1, ?2, '[]', 'off', 8, 0, 0, 100, 'zh-CN', 'CNY', NULL, ?3, ?4, '', '', ?5, '{}', NULL, '{}')
     ON CONFLICT(user_id) DO UPDATE SET
       inbound_token_hash = excluded.inbound_token_hash,
       inbound_token_hint = excluded.inbound_token_hint,
       updated_at = excluded.updated_at`,
  ).bind(userId, DEFAULT_SETTINGS.timezone, hash, hint, Date.now()).run()
  return { token, hint }
}

/**
 * Which account a presented token belongs to, or null.
 *
 * The digest is looked up rather than compared against every row, and the comparison that follows is
 * constant-time anyway — a lookup by hash is already an equality test the database performs, but the
 * second check costs nothing and keeps the shape right if this ever moves.
 */
export async function userIdForInboundToken(db: D1Database, token: string): Promise<string | null> {
  if (!token || token.length < 8 || token.length > 64) return null
  const hash = await sha256Hex(token)
  const row = await db.prepare(`SELECT user_id, inbound_token_hash FROM sub_settings WHERE inbound_token_hash = ?1`)
    .bind(hash)
    .first<{ user_id: string; inbound_token_hash: string }>()
  if (!row) return null
  return timingSafeEqual(row.inbound_token_hash, hash) ? row.user_id : null
}

export async function rotateCalendarToken(db: D1Database, userId: string): Promise<{ token: string; hint: string }> {
  const token = newSlug()
  const hash = await sha256Hex(token)
  const hint = token.slice(-4)
  await db.prepare(
    `INSERT INTO sub_settings (user_id, timezone, notification_hours, digest, digest_hour, next_digest_at,
       show_lunar, payment_history_limit, locale, base_currency, budget_monthly, inbound_token_hash,
       inbound_token_hint, calendar_token_hash, calendar_token_hint, updated_at, rate_overrides,
       budget_yearly, budget_categories)
     VALUES (?1, ?2, '[]', 'off', 8, 0, 0, 100, 'zh-CN', 'CNY', NULL, '', '', ?3, ?4, ?5, '{}', NULL, '{}')
     ON CONFLICT(user_id) DO UPDATE SET
       calendar_token_hash = excluded.calendar_token_hash,
       calendar_token_hint = excluded.calendar_token_hint,
       updated_at = excluded.updated_at`,
  ).bind(userId, DEFAULT_SETTINGS.timezone, hash, hint, Date.now()).run()
  return { token, hint }
}

export async function userIdForCalendarToken(db: D1Database, token: string): Promise<string | null> {
  if (!token || token.length < 8 || token.length > 64) return null
  const hash = await sha256Hex(token)
  const row = await db.prepare(`SELECT user_id, calendar_token_hash FROM sub_settings WHERE calendar_token_hash = ?1`)
    .bind(hash)
    .first<{ user_id: string; calendar_token_hash: string }>()
  if (!row) return null
  return timingSafeEqual(row.calendar_token_hash, hash) ? row.user_id : null
}

export { CHANNEL_KIND_ORDER }
