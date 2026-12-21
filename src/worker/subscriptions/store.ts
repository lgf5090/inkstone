/**
 * Everything the subscription app writes, and the rules it writes by.
 *
 * The reference project kept this in three files: a repository that shuttled JSON through KV, a
 * business layer that knew when an expiry date should move, and handlers that glued the two together.
 * With a real database the repository has nothing left to do — the business layer *is* the data layer,
 * because "advance the expiry date and write the receipt that explains it" has to be one transaction
 * rather than two calls that can disagree.
 *
 * Two invariants run through every method here:
 *  - a row is only ever read or written under its own `user_id`, so a guessed id is a 404 rather than
 *    somebody else's subscription;
 *  - a payment record and the expiry date it bought are written together, because a receipt without
 *    its period (or a period without its receipt) is what makes a history untrustworthy.
 */
import type { LabelKind, SubscriptionItem, SubscriptionInput, ReminderRule } from '@shared/subscriptions/model'
import { roundMoney } from '@shared/subscriptions/model'
import { addLunarPeriod, lunar2solar, solar2lunar } from '@shared/subscriptions/lunar'
import { addCalendarPeriodInTimezone, getTimezoneDateParts, getTimezoneMidnightTimestamp, getTimestampForTimezoneParts } from '@shared/subscriptions/time'
import { soonestFire } from '@shared/subscriptions/reminder-engine'
import { toIso, toMs } from './subscriptions-store-support'
import type { ItemRow, PaidTotals, StoreContext } from './subscriptions-store-support'

export { SUBSCRIPTION_EXPIRY_LIMIT, storeContext } from './subscriptions-store-support'
export type { StoreContext } from './subscriptions-store-support'

import { SubscriptionsStorePayments } from './subscriptions-store-payments'

export class SubscriptionsStore extends SubscriptionsStorePayments {

  /**
   * The registry behind one kind of label.
   *
   * Interpolated into SQL rather than bound, because the value is one of two literals derived from a
   * validated union — a table name cannot be a parameter — and a caller that slips past
   * `isLabelKind` is refused at the route before it reaches here.
   */
  static labelTable(kind: LabelKind): 'sub_type' | 'sub_category' {
    return kind === 'type' ? 'sub_type' : 'sub_category'
  }

  toItem(
    row: ItemRow,
    context: StoreContext,
    now: number,
    paid: PaidTotals | undefined,
    rules: ReminderRule[],
  ): SubscriptionItem {
    const expiry = row.expiry_date
    const daysRemaining = Math.round(
      (getTimezoneMidnightTimestamp(expiry, context.timezone) - getTimezoneMidnightTimestamp(now, context.timezone)) / 86_400_000,
    )
    const next = row.paused_until !== null && row.paused_until > now
      ? null
      : rules.length > 0
        ? soonestFire(rules, new Date(expiry).toISOString(), new Date(now).toISOString(), { timezone: context.timezone, notificationHours: context.notificationHours ?? [] }, toIso(row.trial_ends_at))
        : null
    return {
      id: row.id,
      name: row.name,
      customType: row.custom_type,
      category: row.category,
      amount: row.amount === null ? null : roundMoney(row.amount),
      currency: row.currency as SubscriptionItem['currency'],
      startDate: toIso(row.start_date),
      expiryDate: new Date(expiry).toISOString(),
      periodValue: row.period_value,
      periodUnit: row.period_unit as SubscriptionItem['periodUnit'],
      subscriptionMode: row.subscription_mode as SubscriptionItem['subscriptionMode'],
      useLunar: row.use_lunar === 1,
      isActive: row.is_active === 1,
      autoRenew: row.auto_renew === 1,
      notes: row.notes,
      lastPaymentDate: toIso(row.last_payment_date),
      trialEndsAt: toIso(row.trial_ends_at),
      paymentMethod: row.payment_method,
      managementUrl: row.management_url,
      pausedUntil: toIso(row.paused_until),
      fixedTerm: row.fixed_term === 1,
      introPrice: row.intro_price === null ? null : roundMoney(row.intro_price),
      deletedAt: toIso(row.deleted_at),
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      daysRemaining,
      hoursRemaining: Math.round((expiry - now) / 3_600_000),
      trialDaysRemaining: row.trial_ends_at === null
        ? null
        : Math.round(
          (getTimezoneMidnightTimestamp(row.trial_ends_at, context.timezone) - getTimezoneMidnightTimestamp(now, context.timezone)) / 86_400_000,
        ),
      nextReminderAt: next?.nextFireTime ?? null,
      paymentCount: paid?.count ?? 0,
      paidByCurrency: paid?.byCurrency ?? [],
      reminderRules: rules,
    }
  }

  /**
   * The expiry date a create or an update should store: the one asked for, or the first future one if
   * that date is already behind us.
   *
   * A reader adding a subscription that lapsed last week means "this is still running", so the date is
   * walked forward a period at a time rather than saved in the past — where it would immediately be
   * treated as overdue and, with auto-renew on, renew itself on the next tick anyway.
   */
  resolveExpiry(input: SubscriptionInput, context: StoreContext, now: number): number {
    const requested = toMs(input.expiryDate, context.timezone)
    if (requested === null) throw new Error('invalid_expiry')
    const periodValue = Math.max(1, Math.trunc(input.periodValue ?? 1))
    const periodUnit = (input.periodUnit ?? 'month') as 'day' | 'week' | 'month' | 'year'
    const today = getTimezoneMidnightTimestamp(now, context.timezone)
    let cursor = requested
    let guard = 0
    while (cursor < today && guard < 1200) {
      cursor = input.useLunar
        ? this.addLunarPeriods(cursor, periodValue, periodUnit, context.timezone)
        : addCalendarPeriodInTimezone(cursor, periodValue, periodUnit, context.timezone).getTime()
      guard++
    }
    return cursor
  }

  addLunarPeriods(from: number, value: number, unit: 'day' | 'week' | 'month' | 'year', timezone: string): number {
    const parts = getTimezoneDateParts(from, timezone)
    const lunar = solar2lunar(parts.year, parts.month, parts.day)
    if (!lunar) throw new Error('lunar_out_of_range')
    const next = addLunarPeriod(lunar, value, unit)
    const solar = lunar2solar(next)
    if (!solar) throw new Error('lunar_out_of_range')
    return getTimestampForTimezoneParts(solar, timezone)
  }
}
