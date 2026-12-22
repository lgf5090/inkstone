/** Subscription renewal, payment, reminder rule and label methods. */
import type { LabelEntry, LabelKind, SubscriptionDetail, SubscriptionItem, ReminderRule, ReminderRuleInput, RenewOptions } from '@shared/subscriptions/model'
import { labelNamesOf, normalizeRule, roundMoney, LABEL_MAX, PERIOD_MULTIPLIER_MAX, RULES_LIMIT } from '@shared/subscriptions/model'
import { normalizeColor, normalizeIcon } from '@shared/subscriptions/identity'
import { addCalendarPeriodInTimezone } from '@shared/subscriptions/time'
import { newId } from '../lib/id'
import { ITEM_COLUMNS, PAYMENT_COLUMNS, RULE_COLUMNS, toMs, toRule } from './subscriptions-store-support'
import type { ItemRow, PaymentRow, RuleRow, StoreContext } from './subscriptions-store-support'
import { SubscriptionsStoreItems } from './subscriptions-store-items'
export abstract class SubscriptionsStorePayments extends SubscriptionsStoreItems {

  /**
   * Renew by hand: a new period, a receipt for it, and a start date that follows the chosen mode.
   *
   * `reset` means "this payment starts a fresh term from the day it was made", which is what a plan
   * bought mid-cycle means; `cycle` means "extend from where the current term ends", which is what a
   * reader paying early expects. Both are the reference project's own two modes.
   */
  async renew(id: string, options: RenewOptions, context: StoreContext): Promise<SubscriptionDetail | null> {
    const now = context.now ?? Date.now()
    const existing = await this.itemRow(id)
    if (!existing) return null

    const paymentAt = toMs(options.paymentDate, context.timezone) ?? now
    const multiplier = Math.min(PERIOD_MULTIPLIER_MAX, Math.max(1, Math.trunc(options.periodMultiplier ?? 1)))
    const amount = options.amount === undefined
      ? roundMoney((existing.amount ?? 0) * multiplier)
      : roundMoney(options.amount)
    const mode = existing.subscription_mode === 'reset' ? 'reset' : 'cycle'
    const currentExpiry = existing.expiry_date
    const startAt = mode === 'reset'
      ? paymentAt
      : currentExpiry > paymentAt ? currentExpiry : paymentAt

    const advance = (from: number, count: number): number => existing.use_lunar === 1
      ? this.addLunarPeriods(from, existing.period_value * count, existing.period_unit as 'day' | 'week' | 'month' | 'year', context.timezone)
      : addCalendarPeriodInTimezone(
        from,
        existing.period_value * count,
        existing.period_unit as 'day' | 'week' | 'month' | 'year',
        context.timezone,
      ).getTime()
    const expiry = advance(startAt, multiplier)
    const lastStart = multiplier > 1 ? advance(startAt, multiplier - 1) : startAt

    const paymentId = newId()
    await this.db.batch([
      this.db.prepare(
        `INSERT INTO sub_payment (${PAYMENT_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
      ).bind(
        this.userId,
        paymentId,
        id,
        paymentAt,
        amount,
        existing.currency,
        'manual',
        options.note ?? '',
        lastStart,
        expiry,
        multiplier,
        now,
      ),
      this.db.prepare(
        `UPDATE sub_item SET start_date = ?3, expiry_date = ?4, last_payment_date = ?5, updated_at = ?6
          WHERE user_id = ?1 AND id = ?2`,
      ).bind(this.userId, id, lastStart, expiry, paymentAt, now),
      this.clearAcknowledgementsStatement(id),
    ])
    return this.get(id, context)
  }

  /**
   * Roll an expired subscription forward, writing the receipt that says so.
   *
   * This is what an auto-renewing plan does on the morning it lapses, and it runs before the reminder
   * rules are evaluated — a subscription that renewed itself is no longer overdue, and telling a reader
   * it expired when it did not would be the one notification they remember.
   *
   * `cycle` continues from the old expiry date, so a lapse of three days still leaves the next term
   * ending on the anniversary; `reset` starts today, which is what a plan that was dormant means. Both
   * are the reference project's two modes, and both loop rather than adding a single period: a
   * subscription untouched for a year is caught up in one pass.
   */
  async autoRenew(id: string, context: StoreContext): Promise<SubscriptionItem | null> {
    const now = context.now ?? Date.now()
    const existing = await this.itemRow(id)
    if (!existing || (existing.auto_renew !== 1 && (existing.fixed_term !== 1 || existing.trial_ends_at === null)) || existing.deleted_at !== null || existing.is_active !== 1) return null
    if (existing.paused_until !== null && existing.paused_until > now) return null
    if (existing.trial_ends_at !== null && existing.trial_ends_at > now) return null

    const trialPaymentId = existing.trial_ends_at === null ? null : `trial:${id}:${existing.trial_ends_at}`
    const priorTrialPayment = trialPaymentId === null
      ? null
      : await this.db.prepare(`SELECT id FROM sub_payment WHERE user_id = ?1 AND subscription_id = ?2 AND id = ?3`)
        .bind(this.userId, id, trialPaymentId).first<{ id: string }>()
    const convertingTrial = trialPaymentId !== null && priorTrialPayment === null
    if (existing.fixed_term === 1 && !convertingTrial) return null
    if (!convertingTrial && existing.expiry_date > now) return null

    const mode = existing.subscription_mode === 'reset' ? 'reset' : 'cycle'
    const unit = existing.period_unit as 'day' | 'week' | 'month' | 'year'
    let expiry = convertingTrial
      ? Math.max(existing.trial_ends_at!, existing.paused_until ?? 0)
      : existing.paused_until !== null && existing.paused_until > existing.expiry_date
        ? existing.paused_until
        : existing.expiry_date
    const previousExpiry = expiry
    let lastStart = existing.expiry_date
    let periods = 0
    const ceiling = existing.use_lunar === 1 ? 60 : 120

    while (expiry <= now && periods < ceiling) {
      if (mode === 'reset') expiry = now
      const previous = expiry
      expiry = existing.use_lunar === 1
        ? this.addLunarPeriods(expiry, existing.period_value, unit, context.timezone)
        : addCalendarPeriodInTimezone(expiry, existing.period_value, unit, context.timezone).getTime()
      lastStart = previous
      periods++
    }
    if (periods === 0) return null

    const paymentId = convertingTrial ? trialPaymentId! : `auto:${id}:${previousExpiry}`
    const results = await this.db.batch([
      this.db.prepare(
        `INSERT OR IGNORE INTO sub_payment (${PAYMENT_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
      ).bind(
        this.userId,
        paymentId,
        id,
        now,
        roundMoney((convertingTrial ? (existing.intro_price ?? existing.amount ?? 0) : (existing.amount ?? 0)) * periods),
        existing.currency,
        convertingTrial ? 'initial' : 'auto',
        '',
        lastStart,
        expiry,
        periods,
        now,
      ),
      this.db.prepare(
        `UPDATE sub_item SET start_date = ?3, expiry_date = ?4, last_payment_date = ?5, paused_until = NULL, updated_at = ?6
          WHERE user_id = ?1 AND id = ?2 AND expiry_date = ?7 AND is_active = 1 AND deleted_at IS NULL
            AND (auto_renew = 1 OR (fixed_term = 1 AND trial_ends_at IS NOT NULL))`,
      ).bind(this.userId, id, lastStart, expiry, now, now, existing.expiry_date),
      this.clearAcknowledgementsStatement(id),
    ])
    if ((results[1]?.meta.changes ?? 0) === 0) return null
    const detail = await this.get(id, context)
    return detail?.item ?? null
  }

  /** Every rule the account owns, grouped by subscription, for a sweep that must not query per item. */
  async allRules(): Promise<Map<string, ReminderRule[]>> {
    const { results } = await this.db.prepare(
      `SELECT ${RULE_COLUMNS} FROM sub_reminder_rule WHERE user_id = ?1 ORDER BY value DESC`,
    ).bind(this.userId).all<RuleRow>()
    const grouped = new Map<string, ReminderRule[]>()
    for (const row of results) {
      const list = grouped.get(row.subscription_id) ?? []
      list.push(toRule(row))
      grouped.set(row.subscription_id, list)
    }
    return grouped
  }

  async addRefund(id: string, input: { date: string; amount: number; currency?: string; note: string }, context: StoreContext): Promise<SubscriptionDetail | null> {
    const existing = await this.itemRow(id)
    if (!existing) return null
    const paidAt = toMs(input.date, context.timezone)
    if (paidAt === null || !Number.isFinite(input.amount) || input.amount <= 0) throw new Error('invalid_refund')
    await this.db.prepare(
      `INSERT INTO sub_payment (${PAYMENT_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'refund', ?7, NULL, NULL, 1, ?8)`,
    ).bind(this.userId, newId(), id, paidAt, -roundMoney(input.amount), input.currency ?? existing.currency, input.note, context.now ?? Date.now()).run()
    await this.db.prepare(`UPDATE sub_item SET last_payment_date = ?3, updated_at = ?4 WHERE user_id = ?1 AND id = ?2`)
      .bind(this.userId, id, paidAt, context.now ?? Date.now()).run()
    return this.get(id, context)
  }

  async updatePayment(
    id: string,
    paymentId: string,
    patch: { date?: string; amount?: number; currency?: string; note?: string },
    context: StoreContext,
  ): Promise<SubscriptionDetail | null> {
    const existing = await this.itemRow(id)
    if (!existing) return null
    const payment = await this.db.prepare(
      `SELECT ${PAYMENT_COLUMNS} FROM sub_payment WHERE user_id = ?1 AND subscription_id = ?2 AND id = ?3`,
    ).bind(this.userId, id, paymentId).first<PaymentRow>()
    if (!payment) return null

    const paidAt = toMs(patch.date, context.timezone) ?? payment.paid_at
    await this.db.prepare(
      `UPDATE sub_payment SET paid_at = ?4, amount = ?5, currency = ?6, note = ?7
        WHERE user_id = ?1 AND subscription_id = ?2 AND id = ?3`,
    ).bind(
      this.userId,
      id,
      paymentId,
      paidAt,
      payment.kind === 'refund'
        ? -Math.abs(patch.amount === undefined ? payment.amount : roundMoney(patch.amount))
        : patch.amount === undefined ? payment.amount : roundMoney(patch.amount),
      patch.currency ?? payment.currency,
      patch.note ?? payment.note,
    ).run()

    const latest = await this.db.prepare(
      `SELECT MAX(paid_at) AS latest FROM sub_payment WHERE user_id = ?1 AND subscription_id = ?2`,
    ).bind(this.userId, id).first<{ latest: number | null }>()
    await this.db.prepare(`UPDATE sub_item SET last_payment_date = ?3 WHERE user_id = ?1 AND id = ?2`)
      .bind(this.userId, id, latest?.latest ?? null)
      .run()
    return this.get(id, context)
  }

  /**
   * Remove a receipt, and put the expiry date back where that receipt had left it.
   *
   * A receipt is the only record of why the date moved, so deleting one without moving the date back
   * would leave a subscription whose history does not explain its own expiry — and a reader who
   * deleted the wrong row would have no way to notice.
   */
  async deletePayment(id: string, paymentId: string, context: StoreContext): Promise<SubscriptionDetail | null> {
    const existing = await this.itemRow(id)
    if (!existing) return null
    const payment = await this.db.prepare(
      `SELECT ${PAYMENT_COLUMNS} FROM sub_payment WHERE user_id = ?1 AND subscription_id = ?2 AND id = ?3`,
    ).bind(this.userId, id, paymentId).first<PaymentRow>()
    if (!payment) return null

    await this.db.prepare(`DELETE FROM sub_payment WHERE user_id = ?1 AND subscription_id = ?2 AND id = ?3`)
      .bind(this.userId, id, paymentId)
      .run()

    const remaining = await this.paymentRows(id)
    const receipts = remaining.filter((entry) => entry.kind !== 'refund')
    let expiry = existing.expiry_date
    let lastPaid: number | null = existing.last_payment_date
    if (receipts.length > 0) {
      const byPeriodEnd = receipts.toSorted((left, right) => (right.period_end ?? 0) - (left.period_end ?? 0))
      if (byPeriodEnd[0]?.period_end) expiry = byPeriodEnd[0].period_end
      const byDate = receipts.toSorted((left, right) => right.paid_at - left.paid_at)
      lastPaid = byDate[0]?.paid_at ?? null
    } else if (payment.kind !== 'refund') {
      if (payment.period_start) expiry = payment.period_start
      lastPaid = existing.start_date ?? existing.created_at ?? expiry
    }

    await this.db.prepare(`UPDATE sub_item SET expiry_date = ?3, last_payment_date = ?4, updated_at = ?5 WHERE user_id = ?1 AND id = ?2`)
      .bind(this.userId, id, expiry, lastPaid, context.now ?? Date.now())
      .run()
    return this.get(id, context)
  }

  async replaceRules(id: string, rules: readonly ReminderRuleInput[]): Promise<ReminderRule[] | null> {
    const existing = await this.itemRow(id)
    if (!existing) return null
    if (rules.length > RULES_LIMIT) throw new Error('too_many_rules')
    const normalized = rules.map((rule) => normalizeRule(rule, newId))
    await this.db.batch([
      this.db.prepare(`DELETE FROM sub_reminder_rule WHERE user_id = ?1 AND subscription_id = ?2`).bind(this.userId, id),
      ...normalized.map((rule) => this.insertRuleStatement(id, rule)),
    ])
    return normalized
  }

  async addRule(id: string, input: ReminderRuleInput): Promise<'not_found' | 'limit' | ReminderRule> {
    const existing = await this.itemRow(id)
    if (!existing) return 'not_found'
    const current = await this.ruleRows(id)
    if (current.length >= RULES_LIMIT) return 'limit'
    const rule = normalizeRule(input, newId)
    await this.insertRuleStatement(id, rule).run()
    return rule
  }

  async updateRule(id: string, ruleId: string, patch: ReminderRuleInput): Promise<ReminderRule | null> {
    const current = await this.db.prepare(
      `SELECT ${RULE_COLUMNS} FROM sub_reminder_rule WHERE user_id = ?1 AND subscription_id = ?2 AND id = ?3`,
    ).bind(this.userId, id, ruleId).first<RuleRow>()
    if (!current) return null
    const merged = normalizeRule({ ...toRule(current), ...patch, id: ruleId }, newId)
    await this.db.prepare(
      `UPDATE sub_reminder_rule SET kind = ?4, value = ?5, unit = ?6, repeat_interval = ?7,
         repeat_until = ?8, acknowledged_at = ?9, enabled = ?10
       WHERE user_id = ?1 AND subscription_id = ?2 AND id = ?3`,
    ).bind(
      this.userId,
      id,
      ruleId,
      merged.type,
      merged.value,
      merged.unit,
      merged.repeatInterval,
      merged.repeatUntil,
      merged.acknowledgedAt ? Date.parse(merged.acknowledgedAt) : null,
      merged.isEnabled ? 1 : 0,
    ).run()
    return merged
  }

  /**
   * Mark a rule as seen, which is what makes `repeat_until: acknowledged` mean anything.
   *
   * Scoped to one rule rather than the subscription: a reader who has dealt with a lapse does not always
   * mean "and also stop the three-days-before rule I set for next term", and a blanket mute would have
   * to be un-muted by hand before the next cycle.
   */
  async acknowledgeRule(id: string, ruleId: string, context: StoreContext): Promise<ReminderRule | null> {
    const current = await this.db.prepare(
      `SELECT ${RULE_COLUMNS} FROM sub_reminder_rule WHERE user_id = ?1 AND subscription_id = ?2 AND id = ?3`,
    ).bind(this.userId, id, ruleId).first<RuleRow>()
    if (!current) return null
    await this.db.prepare(`UPDATE sub_reminder_rule SET acknowledged_at = ?4 WHERE user_id = ?1 AND subscription_id = ?2 AND id = ?3`)
      .bind(this.userId, id, ruleId, context.now ?? Date.now())
      .run()
    return { ...toRule(current), acknowledgedAt: new Date(context.now ?? Date.now()).toISOString() }
  }

  /** A new term means the reader has not seen this one's expiry, so a mute must not carry into it. */
  clearAcknowledgementsStatement(subscriptionId: string): D1PreparedStatement {
    return this.db.prepare(`UPDATE sub_reminder_rule SET acknowledged_at = NULL WHERE user_id = ?1 AND subscription_id = ?2`)
      .bind(this.userId, subscriptionId)
  }

  async deleteRule(id: string, ruleId: string): Promise<boolean> {
    const result = await this.db.prepare(
      `DELETE FROM sub_reminder_rule WHERE user_id = ?1 AND subscription_id = ?2 AND id = ?3`,
    ).bind(this.userId, id, ruleId).run()
    return (result.meta.changes ?? 0) > 0
  }

  async listLabels(kind: LabelKind): Promise<LabelEntry[]> {
    const { results } = await this.db.prepare(
      `SELECT name, icon, color FROM ${SubscriptionsStorePayments.labelTable(kind)} WHERE user_id = ?1 ORDER BY name`,
    ).bind(this.userId).all<{ name: string; icon: string; color: string }>()
    return results.map((row) => ({ name: row.name, icon: row.icon, color: row.color }))
  }

  /**
   * Learn every label one raw field names, keeping any face the reader already gave them.
   *
   * This is where the reference project's bug is fixed: it stored the whole composite string, so
   * a two-tag value came back as one suggestion while the filter rail showed its two tags separately.
   * Splitting on write means the suggestion list and the rail are built from the same rows.
   *
   * `ON CONFLICT DO NOTHING` rather than a upsert that blanks `icon`/`color`: a label the reader
   * decorated must keep its face when another subscription starts using it.
   */
  async registerLabels(kind: LabelKind, raw: string | null | undefined): Promise<void> {
    const statements = this.labelInsertStatements(kind, [raw], Date.now())
    if (statements.length) await this.db.batch(statements)
  }

  labelInsertStatements(kind: LabelKind, raws: ReadonlyArray<string | null | undefined>, now: number): D1PreparedStatement[] {
    const names = new Set<string>()
    for (const raw of raws) {
      for (const name of labelNamesOf(raw, kind)) names.add(name.slice(0, LABEL_MAX))
    }
    if (!names.size) return []
    const table = SubscriptionsStorePayments.labelTable(kind)
    return [...names].map((name) => this.db.prepare(
      `INSERT INTO ${table} (user_id, name, icon, color, created_at) VALUES (?1, ?2, '', '', ?3)
       ON CONFLICT DO NOTHING`,
    ).bind(this.userId, name, now))
  }

  /**
   * Rename a label and move every subscription that carried the old one.
   *
   * A rename that only touched the registry would leave twelve rows saying the old word while the rail
   * showed the new one — the face and the name would disagree, which is worse than no rename at all.
   *
   * Categories are composite strings, so their rewrite goes through TypeScript: split, substitute the
   * one token, rejoin. Types are a single label and go straight through SQL.
   */
  async renameLabel(kind: LabelKind, from: string, to: string): Promise<boolean> {
    const target = to.trim().slice(0, LABEL_MAX)
    const source = from.trim()
    if (!source || !target || source === target) return false
    const table = SubscriptionsStorePayments.labelTable(kind)
    const clash = await this.db.prepare(
      `SELECT 1 AS hit FROM ${table} WHERE user_id = ?1 AND name = ?2`,
    ).bind(this.userId, target).first()
    if (clash) return false

    const statements = [
      this.db.prepare(`UPDATE ${table} SET name = ?2 WHERE user_id = ?1 AND name = ?3`).bind(this.userId, target, source),
    ]
    if (kind === 'type') {
      statements.push(this.db.prepare(
        `UPDATE sub_item SET custom_type = ?2, updated_at = ?3 WHERE user_id = ?1 AND custom_type = ?4`,
      ).bind(this.userId, target, Date.now(), source))
    } else {
      const { results } = await this.db.prepare(
        `SELECT id, category FROM sub_item WHERE user_id = ?1 AND category LIKE ?2`,
      ).bind(this.userId, `%${source}%`).all<{ id: string; category: string }>()
      const now = Date.now()
      for (const row of results) {
        const tokens = labelNamesOf(row.category, 'category')
        if (!tokens.includes(source)) continue
        const rebuilt = tokens.map((token) => token === source ? target : token).join('/')
        statements.push(this.db.prepare(
          `UPDATE sub_item SET category = ?2, updated_at = ?3 WHERE user_id = ?1 AND id = ?4`,
        ).bind(this.userId, rebuilt, now, row.id))
      }
    }
    await this.db.batch(statements)
    return true
  }

  /**
   * Set a label's face.
   *
   * Only the axes the caller names are written: a reader who changes a colour has not asked to lose the
   * icon they picked last week, and a picker that sent the *resolved* icon alongside it would quietly
   * promote a default into a choice — after which a preset change could never reach that label again.
   * An explicit null is still a clearing, which is what the "reset" swatch means.
   */
  async setLabelStyle(kind: LabelKind, name: string, style: { icon?: string | null; color?: string | null }): Promise<LabelEntry | null> {
    const label = name.trim().slice(0, LABEL_MAX)
    if (!label) return null
    const table = SubscriptionsStorePayments.labelTable(kind)
    const existing = await this.db.prepare(`SELECT icon, color FROM ${table} WHERE user_id = ?1 AND name = ?2`)
      .bind(this.userId, label)
      .first<{ icon: string; color: string }>()
    const icon = 'icon' in style ? (normalizeIcon(style.icon) ?? '') : existing?.icon ?? ''
    const color = 'color' in style ? (normalizeColor(style.color) ?? '') : existing?.color ?? ''
    await this.db.prepare(
      `INSERT INTO ${table} (user_id, name, icon, color, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(user_id, name) DO UPDATE SET icon = excluded.icon, color = excluded.color`,
    ).bind(this.userId, label, icon, color, Date.now()).run()
    return { name: label, icon, color }
  }

  /**
   * Forget a label.
   *
   * Only the registry row goes: the subscriptions that still carry the word keep it, because deleting a
   * suggestion is not the same act as editing twelve records, and a reader who changes their mind about
   * the second one can undo it while they cannot undo the first.
   */
  async removeLabel(kind: LabelKind, name: string): Promise<boolean> {
    const label = name.trim()
    if (!label) return false
    const result = await this.db.prepare(
      `DELETE FROM ${SubscriptionsStorePayments.labelTable(kind)} WHERE user_id = ?1 AND name = ?2`,
    ).bind(this.userId, label).run()
    return (result.meta.changes ?? 0) > 0
  }

  /** Every payment the account has, newest first, for the dashboard's aggregates. */
  async allPayments(): Promise<Array<{ subscriptionId: string; paidAt: number; amount: number; currency: string; note: string; periodCount: number }>> {
    const { results } = await this.db.prepare(
      `SELECT subscription_id, paid_at, amount, currency, note, period_count FROM sub_payment
        WHERE user_id = ?1 AND amount != 0 ORDER BY paid_at DESC`,
    ).bind(this.userId).all<{ subscription_id: string; paid_at: number; amount: number; currency: string; note: string; period_count: number }>()
    return results.map((row) => ({
      subscriptionId: row.subscription_id,
      paidAt: row.paid_at,
      amount: row.amount,
      currency: row.currency,
      note: row.note,
      periodCount: Math.max(1, row.period_count),
    }))
  }

  async itemRow(id: string): Promise<ItemRow | null> {
    return this.db.prepare(`SELECT ${ITEM_COLUMNS} FROM sub_item WHERE user_id = ?1 AND id = ?2`)
      .bind(this.userId, id)
      .first<ItemRow>()
  }

  async paymentRows(id: string): Promise<PaymentRow[]> {
    const { results } = await this.db.prepare(
      `SELECT ${PAYMENT_COLUMNS} FROM sub_payment WHERE user_id = ?1 AND subscription_id = ?2 ORDER BY paid_at DESC`,
    ).bind(this.userId, id).all<PaymentRow>()
    return results
  }

  async ruleRows(id: string): Promise<RuleRow[]> {
    const { results } = await this.db.prepare(
      `SELECT ${RULE_COLUMNS} FROM sub_reminder_rule WHERE user_id = ?1 AND subscription_id = ?2 ORDER BY value DESC`,
    ).bind(this.userId, id).all<RuleRow>()
    return results
  }

  insertRuleStatement(subscriptionId: string, rule: ReminderRule): D1PreparedStatement {
    return this.db.prepare(
      `INSERT INTO sub_reminder_rule (${RULE_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
    ).bind(
      this.userId,
      rule.id,
      subscriptionId,
      rule.type,
      rule.value,
      rule.unit,
      rule.repeatInterval,
      rule.repeatUntil,
      rule.acknowledgedAt ? Date.parse(rule.acknowledgedAt) : null,
      rule.isEnabled ? 1 : 0,
      Date.parse(rule.createdAt),
    )
  }
}
