
import type { PeriodUnit, SubscriptionMode, ReminderKind, ReminderUnit, RepeatUntil, ChannelKind, SubscriptionStatus, DigestFrequency, ReminderRule, ReminderRuleInput, SubscriptionItem, SubscriptionSettings } from './model-types'
import { PERIOD_UNITS, SUBSCRIPTION_MODES, REMINDER_KINDS, REPEAT_UNTIL, CHANNEL_KINDS, SOON_DAYS, PAYMENT_LIMIT_MIN, PAYMENT_LIMIT_MAX, PAYMENT_LIMIT_DEFAULT, RULE_VALUE_MAX, REPEAT_INTERVAL_MAX, DIGEST_FREQUENCIES, DIGEST_HOUR_DEFAULT, PRESET_RULE_DRAFTS } from './model-types'
export * from './model-types'

export const NEW_RULE_DRAFT: ReminderRuleInput = { type: 'before_expiry', value: 3, unit: 'days', isEnabled: true }

export function defaultPresetRules(idOf: () => string, now = Date.now()): ReminderRule[] {
  return PRESET_RULE_DRAFTS.map((draft) => normalizeRule(draft, idOf, now))
}

export function normalizeRule(raw: ReminderRuleInput | null | undefined, idOf: () => string, now = Date.now()): ReminderRule {
  const source = raw ?? {}
  const type = REMINDER_KINDS.includes(source.type as ReminderKind) ? (source.type as ReminderKind) : 'before_expiry'
  const unit = source.unit === 'hours' ? 'hours' : 'days'
  const rawValue = Number(source.value)
  const value = Number.isFinite(rawValue) && rawValue >= 0
    ? Math.min(RULE_VALUE_MAX, Math.floor(rawValue))
    : 0
  const rawInterval = Number(source.repeatInterval)
  const repeatInterval = type === 'after_expiry' && Number.isFinite(rawInterval) && rawInterval > 0
    ? Math.min(REPEAT_INTERVAL_MAX, Math.floor(rawInterval))
    : null
  const repeatUntil = REPEAT_UNTIL.includes(source.repeatUntil as RepeatUntil)
    ? (source.repeatUntil as RepeatUntil)
    : 'renewed'
  return {
    id: typeof source.id === 'string' && source.id !== '' ? source.id : idOf(),
    type,
    value,
    unit,
    repeatInterval,
    repeatUntil,
    acknowledgedAt: typeof source.acknowledgedAt === 'string' && Number.isFinite(Date.parse(source.acknowledgedAt))
      ? source.acknowledgedAt
      : null,
    isEnabled: source.isEnabled !== false,
    createdAt: typeof source.createdAt === 'string' ? source.createdAt : new Date(now).toISOString(),
  }
}

export function legacyFieldToRule(
  legacy: { reminderUnit?: string; reminderValue?: number; reminderDays?: number; reminderHours?: number },
  idOf: () => string,
  now = Date.now(),
): ReminderRule {
  const unitRaw = String(legacy.reminderUnit ?? 'day').toLowerCase()
  const unit: ReminderUnit = unitRaw === 'hour' || unitRaw === 'hours' ? 'hours' : 'days'
  const fallback = unit === 'hours' ? legacy.reminderHours : legacy.reminderDays
  const candidate = Number(legacy.reminderValue ?? fallback)
  const value = Number.isFinite(candidate) && candidate >= 0 ? Math.min(RULE_VALUE_MAX, Math.floor(candidate)) : 7
  return normalizeRule(
    { type: value === 0 ? 'on_expiry' : 'before_expiry', value, unit, isEnabled: true },
    idOf,
    now,
  )
}

export function subscriptionStatus(item: { isActive: boolean }, daysRemaining: number): SubscriptionStatus {
  if (!item.isActive) return 'disabled'
  if (daysRemaining < 0) return 'expired'
  if (daysRemaining === 0) return 'today'
  if (daysRemaining <= SOON_DAYS) return 'soon'
  return 'active'
}

export function clampPaymentLimit(value: unknown): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return PAYMENT_LIMIT_DEFAULT
  return Math.min(PAYMENT_LIMIT_MAX, Math.max(PAYMENT_LIMIT_MIN, Math.floor(numeric)))
}

export function isChannelKind(value: unknown): value is ChannelKind {
  return typeof value === 'string' && (CHANNEL_KINDS as readonly string[]).includes(value)
}

export function isPeriodUnit(value: unknown): value is PeriodUnit {
  return typeof value === 'string' && (PERIOD_UNITS as readonly string[]).includes(value)
}

export function isSubscriptionMode(value: unknown): value is SubscriptionMode {
  return typeof value === 'string' && (SUBSCRIPTION_MODES as readonly string[]).includes(value)
}

export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

export function isPausedAt(item: Pick<SubscriptionItem, 'pausedUntil'>, now = Date.now()): boolean {
  return item.pausedUntil !== null && Date.parse(item.pausedUntil) > now
}

export const DEFAULT_TIMEZONE = 'Asia/Shanghai'

export const DEFAULT_SETTINGS: SubscriptionSettings = {
  timezone: DEFAULT_TIMEZONE,
  notificationHours: [],
  digest: 'off',
  digestHour: DIGEST_HOUR_DEFAULT,
  showLunar: false,
  paymentHistoryLimit: PAYMENT_LIMIT_DEFAULT,
  locale: 'zh-CN',
  baseCurrency: 'CNY',
  budgetMonthly: null,
  budgetYearly: null,
  budgetCategories: {},
  rateOverrides: {},
  inboundTokenHint: '',
  calendarTokenHint: '',
}

export function areValidNotificationHours(input: unknown): boolean {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string' ? input.split(',') : []
  return raw.every((entry) => {
    const value = String(entry).trim()
    if (!value) return true
    const upper = value.toUpperCase()
    if (upper === '*' || upper === 'ALL') return true
    return /^\d{1,2}$/.test(value) && Number(value) >= 0 && Number(value) <= 23
  })
}

export function normalizeNotificationHours(input: unknown): string[] {
  const raw = Array.isArray(input)
    ? input
    : typeof input === 'string' ? input.split(',') : []
  const out: string[] = []
  for (const entry of raw) {
    const value = String(entry).trim()
    if (!value) continue
    const upper = value.toUpperCase()
    if (upper === '*' || upper === 'ALL') {
      if (!out.includes('*')) out.push('*')
      continue
    }
    if (/^\d{1,2}$/.test(value)) {
      const hour = Number(value)
      if (hour < 0 || hour > 23) continue
      const padded = String(hour).padStart(2, '0')
      if (!out.includes(padded)) out.push(padded)
      continue
    }
  }
  return out
}

export function isDigestFrequency(value: unknown): value is DigestFrequency {
  return DIGEST_FREQUENCIES.includes(value as DigestFrequency)
}

export function isValidDigestHour(value: unknown): boolean {
  return !Array.isArray(value) && areValidNotificationHours([value]) && normalizeNotificationHours([value]).length === 1
    && normalizeNotificationHours([value])[0] !== '*'
}

export function normalizeDigestHour(value: unknown): number {
  return isValidDigestHour(value) ? Number(normalizeNotificationHours([value])[0]) : DIGEST_HOUR_DEFAULT
}

export function hourIsOpen(hours: readonly string[], hour: string): boolean {
  return hours.length === 0 || hours.includes('*') || hours.includes(hour)
}
