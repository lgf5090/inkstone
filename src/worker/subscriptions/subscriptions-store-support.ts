/** Shared types, row mappers and helpers for the subscriptions store. */
import type { SubscriptionSettings, PaymentRecord, ReminderRule } from '@shared/subscriptions/model'
import { roundMoney, type PaidAmount } from '@shared/subscriptions/model'
import { parseDateInputInTimezone } from '@shared/subscriptions/time'
/** Statements per `batch` call when emptying the trash: four per row, kept well under D1's ceiling. */
export const PURGE_CHUNK = 80

/** The account's own context, which every date calculation needs and no row carries. */
export interface StoreContext {
  timezone: string
  notificationHours?: readonly string[]
  paymentLimit: number
  now?: number
}

export type CreateManyFailure =
  | { index: number; kind: 'invalid'; error: unknown }
  | { index: number; kind: 'storage' }

export interface CreateManyOutcome {
  created: number
  failures: CreateManyFailure[]
}

export interface ItemRow {
  user_id: string
  id: string
  name: string
  custom_type: string
  category: string
  amount: number | null
  currency: string
  start_date: number | null
  expiry_date: number
  period_value: number
  period_unit: string
  subscription_mode: string
  use_lunar: number
  is_active: number
  auto_renew: number
  notes: string
  last_payment_date: number | null
  trial_ends_at: number | null
  payment_method: string
  management_url: string
  paused_until: number | null
  fixed_term: number
  intro_price: number | null
  deleted_at: number | null
  created_at: number
  updated_at: number
}

export interface PaymentRow {
  user_id: string
  id: string
  subscription_id: string
  paid_at: number
  amount: number
  currency: string
  kind: string
  note: string
  period_start: number | null
  period_end: number | null
  period_count: number
  created_at: number
}

export interface RuleRow {
  user_id: string
  id: string
  subscription_id: string
  kind: string
  value: number
  unit: string
  repeat_interval: number | null
  repeat_until: string
  acknowledged_at: number | null
  enabled: number
  created_at: number
}

export const ITEM_COLUMNS = `user_id, id, name, custom_type, category, amount, currency, start_date, expiry_date,
  period_value, period_unit, subscription_mode, use_lunar, is_active, auto_renew, notes,
  last_payment_date, trial_ends_at, payment_method, management_url, paused_until, fixed_term, intro_price,
  deleted_at, created_at, updated_at`

export const PAYMENT_COLUMNS = `user_id, id, subscription_id, paid_at, amount, currency, kind, note,
  period_start, period_end, period_count, created_at`

export const RULE_COLUMNS = `user_id, id, subscription_id, kind, value, unit, repeat_interval, repeat_until,
  acknowledged_at, enabled, created_at`

export function toIso(ms: number | null | undefined): string | null {
  return ms === null || ms === undefined ? null : new Date(ms).toISOString()
}

export function toMs(value: string | number | null | undefined, timezone = 'UTC'): number | null {
  if (value === null || value === undefined) return null
  const ms = typeof value === 'number' ? value : parseDateInputInTimezone(value, timezone).getTime()
  return Number.isFinite(ms) ? ms : null
}

export function toPayment(row: PaymentRow): PaymentRecord {
  return {
    id: row.id,
    subscriptionId: row.subscription_id,
    paidAt: new Date(row.paid_at).toISOString(),
    amount: roundMoney(row.amount),
    currency: row.currency as PaymentRecord['currency'],
    kind: row.kind as PaymentRecord['kind'],
    note: row.note,
    periodStart: toIso(row.period_start),
    periodEnd: toIso(row.period_end),
    periodCount: Math.max(1, row.period_count),
  }
}

export function toRule(row: RuleRow): ReminderRule {
  return {
    id: row.id,
    type: row.kind as ReminderRule['type'],
    value: row.value,
    unit: row.unit as ReminderRule['unit'],
    repeatInterval: row.repeat_interval,
    repeatUntil: row.repeat_until as ReminderRule['repeatUntil'],
    acknowledgedAt: row.acknowledged_at === null ? null : new Date(row.acknowledged_at).toISOString(),
    isEnabled: row.enabled === 1,
    createdAt: new Date(row.created_at).toISOString(),
  }
}

/** What has been paid for one plan: how many receipts, and how much in each currency they were written in. */
export interface PaidTotals {
  count: number
  byCurrency: PaidAmount[]
}

export const SUBSCRIPTION_EXPIRY_LIMIT = 500

export const DEFAULT_EXPIRY_LIMIT = 100

export interface ExpiryCursor {
  expiryDate: number
  id: string
}

export function expiryCursor(cursor: string | undefined): ExpiryCursor | null {
  if (!cursor) return null
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error('shape')
    const decoded = atob(cursor.replaceAll('-', '+').replaceAll('_', '/'))
    const value = JSON.parse(decoded) as { version?: unknown; expiryDate?: unknown; id?: unknown }
    if (value.version !== 1 || typeof value.expiryDate !== 'number' || !Number.isSafeInteger(value.expiryDate) || value.expiryDate < 0
      || typeof value.id !== 'string' || !value.id || value.id.length > 200) throw new Error('shape')
    return { expiryDate: value.expiryDate, id: value.id }
  } catch {
    throw new Error('invalid_cursor')
  }
}

export function encodeExpiryCursor(row: ItemRow): string {
  const value = JSON.stringify({ version: 1, expiryDate: row.expiry_date, id: row.id })
  return btoa(value).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

/** The context a store needs, read off an account's settings row. */
export function storeContext(settings: SubscriptionSettings, now?: number): StoreContext {
  return { timezone: settings.timezone, notificationHours: settings.notificationHours, paymentLimit: settings.paymentHistoryLimit, now }
}
