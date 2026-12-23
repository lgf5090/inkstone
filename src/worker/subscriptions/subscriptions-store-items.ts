/** Subscription item lifecycle, trash and bulk methods. */
import type { SubscriptionDetail, SubscriptionExpiry, SubscriptionExpiryPage, SubscriptionItem, SubscriptionInput, ReminderRule } from '@shared/subscriptions/model'
import { BULK_LIMIT, defaultPresetRules, normalizeRule, roundMoney, RULES_LIMIT, type BulkAction, type CurrencyCode } from '@shared/subscriptions/model'
import { spendingByYear, type SpendingInput } from '@shared/subscriptions/currency'
import { normalizeSearchText, SUBSCRIPTION_SEARCH_LIMIT, SUBSCRIPTION_SEARCH_MAX } from '@shared/subscriptions/search'
import { getNextFireTime, soonestFire } from '@shared/subscriptions/reminder-engine'
import { calendarDayBounds } from '@shared/calendar/day-bounds'
import { newId } from '../lib/id'
import { errorLogContext } from '../lib/errors'
import { DEFAULT_EXPIRY_LIMIT, ITEM_COLUMNS, PAYMENT_COLUMNS, PURGE_CHUNK, RULE_COLUMNS, SUBSCRIPTION_EXPIRY_LIMIT, encodeExpiryCursor, expiryCursor, toIso, toMs, toPayment, toRule } from './subscriptions-store-support'
import type { CreateManyFailure, CreateManyOutcome, ItemRow, PaidTotals, RuleRow, StoreContext } from './subscriptions-store-support'
import { SubscriptionsStoreBase } from './subscriptions-store-base'

const IMPORT_BATCH_STATEMENTS = 90

export abstract class SubscriptionsStoreItems extends SubscriptionsStoreBase {

  /**
   * One shelf of subscriptions.
   *
   * `live` is the default and the only thing the scheduler, the overview and the app's first paint ask
   * for, which is what keeps a trashed subscription from renewing itself or sending reminders while
   * nobody is looking at it.
   */
  async list(context: StoreContext, view: 'live' | 'trash' = 'live', options: { paymentTotals?: boolean } = {}): Promise<SubscriptionItem[]> {
    const now = context.now ?? Date.now()
    const shelf = view === 'trash' ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'
    const order = view === 'trash' ? 'deleted_at DESC' : 'expiry_date'
    const paymentsQuery: Promise<{ results: Array<{ subscription_id: string; currency: string; count: number; total: number | null }> }> = options.paymentTotals === false
      ? Promise.resolve({ results: [] })
      : this.db.prepare(
        `SELECT subscription_id, currency, COUNT(*) AS count, SUM(amount) AS total
           FROM sub_payment WHERE user_id = ?1 GROUP BY subscription_id, currency`,
      ).bind(this.userId).all<{ subscription_id: string; currency: string; count: number; total: number | null }>()
    const [items, payments, rules] = await Promise.all([
      this.db.prepare(`SELECT ${ITEM_COLUMNS} FROM sub_item WHERE user_id = ?1 AND ${shelf} ORDER BY ${order}`)
        .bind(this.userId).all<ItemRow>(),
      paymentsQuery,
      this.db.prepare(`SELECT ${RULE_COLUMNS} FROM sub_reminder_rule WHERE user_id = ?1`)
        .bind(this.userId).all<RuleRow>(),
    ])

    return this.hydrateItems(items.results, payments.results, rules.results, context, now)
  }

  async searchRows(context: StoreContext, query: string, limit: number): Promise<SubscriptionItem[]> {
    const wanted = normalizeSearchText(query.slice(0, SUBSCRIPTION_SEARCH_MAX))
    if (!wanted) return []
    const capped = Math.min(Math.max(1, Math.trunc(Number.isFinite(limit) ? limit : SUBSCRIPTION_SEARCH_LIMIT)), 20)
    if (/[\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff]/.test(wanted)) return this.list(context)
    const now = context.now ?? Date.now()
    const pattern = `%${wanted.replace(/[\\%_]/g, '\\$&')}%`
    const { results } = await this.db.prepare(
      `SELECT ${ITEM_COLUMNS} FROM sub_item
        WHERE user_id = ?1 AND deleted_at IS NULL
          AND (name LIKE ?2 ESCAPE '\\' OR custom_type LIKE ?2 ESCAPE '\\'
            OR category LIKE ?2 ESCAPE '\\' OR notes LIKE ?2 ESCAPE '\\')
        ORDER BY expiry_date, id LIMIT ?3`,
    ).bind(this.userId, pattern, capped * 2).all<ItemRow>()
    if (!results.length) return []
    const ids = results.map((row) => row.id)
    const placeholders = ids.map((_, index) => `?${index + 2}`).join(', ')
    const [payments, rules] = await Promise.all([
      this.db.prepare(
        `SELECT subscription_id, currency, COUNT(*) AS count, SUM(amount) AS total
           FROM sub_payment WHERE user_id = ?1 AND subscription_id IN (${placeholders}) GROUP BY subscription_id, currency`,
      ).bind(this.userId, ...ids).all<{ subscription_id: string; currency: string; count: number; total: number | null }>(),
      this.db.prepare(
        `SELECT ${RULE_COLUMNS} FROM sub_reminder_rule WHERE user_id = ?1 AND subscription_id IN (${placeholders})`,
      ).bind(this.userId, ...ids).all<RuleRow>(),
    ])
    return this.hydrateItems(results, payments.results, rules.results, context, now)
  }

  private hydrateItems(
    items: readonly ItemRow[],
    payments: ReadonlyArray<{ subscription_id: string; currency: string; count: number; total: number | null }>,
    rules: readonly RuleRow[],
    context: StoreContext,
    now: number,
  ): SubscriptionItem[] {
    // Per currency, never across them: a dollar receipt on a yuan plan is a second figure the reader has
    // to see, not an amount that belongs in the yuan total.
    const paid = new Map<string, PaidTotals>()
    for (const row of payments) {
      const entry = paid.get(row.subscription_id) ?? { count: 0, byCurrency: [] }
      entry.count += row.count
      entry.byCurrency.push({ currency: row.currency as CurrencyCode, amount: roundMoney(row.total ?? 0) })
      paid.set(row.subscription_id, entry)
    }
    const bySubscription = new Map<string, ReminderRule[]>()
    for (const row of rules) {
      const list = bySubscription.get(row.subscription_id) ?? []
      list.push(toRule(row))
      bySubscription.set(row.subscription_id, list)
    }
    return items.map((row) => this.toItem(row, context, now, paid.get(row.id), bySubscription.get(row.id) ?? []))
  }

  async listExpiring(
    context: StoreContext,
    day: string,
    limit = DEFAULT_EXPIRY_LIMIT,
    cursor?: string,
  ): Promise<SubscriptionExpiryPage> {
    if (!Number.isInteger(limit) || limit < 1) throw new Error('invalid_limit')
    const size = Math.min(limit, SUBSCRIPTION_EXPIRY_LIMIT)
    let bounds: { start: number; end: number }
    try {
      bounds = calendarDayBounds(day, context.timezone)
    } catch {
      throw new Error('invalid_day')
    }
    const after = expiryCursor(cursor)
    const keyset = after ? 'AND (expiry_date > ?5 OR (expiry_date = ?5 AND id > ?6))' : ''
    const values = after
      ? [this.userId, bounds.start, bounds.end, size + 1, after.expiryDate, after.id]
      : [this.userId, bounds.start, bounds.end, size + 1]
    const { results } = await this.db.prepare(
      `SELECT ${ITEM_COLUMNS} FROM sub_item
        WHERE user_id = ?1 AND deleted_at IS NULL AND expiry_date >= ?2 AND expiry_date < ?3
        ${keyset}
        ORDER BY expiry_date, id LIMIT ?4`,
    ).bind(...values).all<ItemRow>()
    const page = results.slice(0, size)
    return {
      items: page.map((row) => ({
        id: row.id,
        name: row.name,
        amount: row.amount === null ? null : roundMoney(row.amount),
        currency: row.currency as SubscriptionExpiry['currency'],
        expiryDate: toIso(row.expiry_date)!,
        isActive: row.is_active === 1,
      })),
      nextCursor: results.length > size && page.length > 0 ? encodeExpiryCursor(page[page.length - 1]!) : null,
    }
  }

  async get(id: string, context: StoreContext): Promise<SubscriptionDetail | null> {
    const now = context.now ?? Date.now()
    const row = await this.itemRow(id)
    if (!row) return null
    const [payments, rules] = await Promise.all([this.paymentRows(id), this.ruleRows(id)])
    const mapped = rules.map(toRule)
    const byCurrency = new Map<string, number>()
    for (const payment of payments) {
      byCurrency.set(payment.currency, (byCurrency.get(payment.currency) ?? 0) + payment.amount)
    }
    const paid: PaidTotals = {
      count: payments.length,
      byCurrency: [...byCurrency].map(([currency, amount]) => ({
        currency: currency as CurrencyCode,
        amount: roundMoney(amount),
      })),
    }
    const expiryIso = toIso(row.expiry_date)!
    const trialEndIso = toIso(row.trial_ends_at)
    const nowIso = new Date(now).toISOString()
    return {
      item: this.toItem(row, context, now, paid, mapped),
      payments: payments.slice(0, context.paymentLimit).map(toPayment),
      rules: mapped,
      yearlySpend: spendingByYear(payments.map((payment) => ({
        paidAt: payment.paid_at,
        amount: payment.amount,
        currency: payment.currency as SpendingInput['currency'],
      })), context.timezone),
      nextReminder: soonestFire(mapped, expiryIso, nowIso, { timezone: context.timezone, notificationHours: context.notificationHours ?? [] }, trialEndIso),
      upcoming: mapped
        .map((rule) => ({ rule, at: getNextFireTime(rule, expiryIso, nowIso, { timezone: context.timezone, notificationHours: context.notificationHours ?? [] }, trialEndIso) }))
        .filter((entry): entry is { rule: ReminderRule; at: string } => entry.at !== null)
        .sort((left, right) => Date.parse(left.at) - Date.parse(right.at))
        .map((entry) => ({
          ruleId: entry.rule.id,
          type: entry.rule.type,
          value: entry.rule.value,
          unit: entry.rule.unit,
          nextFireTime: entry.at,
        })),
    }
  }

  createStatementsFor(id: string, input: SubscriptionInput, context: StoreContext, now: number): D1PreparedStatement[] {
    const expiry = this.resolveExpiry(input, context, now)
    const amount = input.amount === undefined || input.amount === null ? null : roundMoney(input.amount)
    const currency = input.currency ?? 'CNY'
    const startDate = toMs(input.startDate ?? null, context.timezone)
    const trialEnd = toMs(input.trialEndsAt ?? null, context.timezone)
    const createdAt = now

    const statements = [
      this.db.prepare(
        `INSERT INTO sub_item (${ITEM_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26)`,
      ).bind(
        this.userId,
        id,
        input.name,
        (input.customType ?? '').trim(),
        (input.category ?? '').trim(),
        amount,
        currency,
        startDate,
        expiry,
        Math.max(1, Math.trunc(input.periodValue ?? 1)),
        input.periodUnit ?? 'month',
        input.subscriptionMode ?? 'cycle',
        input.useLunar ? 1 : 0,
        input.isActive === false ? 0 : 1,
        input.fixedTerm === true ? 0 : input.autoRenew === false ? 0 : 1,
        input.notes ?? '',
        startDate ?? createdAt,
        trialEnd,
        (input.paymentMethod ?? '').trim(),
        (input.managementUrl ?? '').trim(),
        toMs(input.pausedUntil ?? null, context.timezone),
        input.fixedTerm === true ? 1 : 0,
        input.introPrice === undefined || input.introPrice === null ? null : roundMoney(input.introPrice),
        null,
        createdAt,
        createdAt,
      ),
    ]

    if (amount !== null && trialEnd === null) {
      statements.push(this.db.prepare(
        `INSERT INTO sub_payment (${PAYMENT_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
      ).bind(
        this.userId,
        newId(),
        id,
        startDate ?? createdAt,
        input.introPrice === undefined || input.introPrice === null ? amount : roundMoney(input.introPrice),
        currency,
        'initial',
        '',
        startDate ?? createdAt,
        expiry,
        1,
        createdAt,
      ))
    }

    const rules = input.reminderRules && input.reminderRules.length > 0
      ? input.reminderRules.slice(0, RULES_LIMIT).map((rule) => normalizeRule(rule, newId, now))
      : trialEnd === null
        ? defaultPresetRules(newId, now)
        : [
            ...defaultPresetRules(newId, now),
            normalizeRule({ type: 'before_trial_end', value: 3, unit: 'days' }, newId, now),
          ]
    for (const rule of rules) statements.push(this.insertRuleStatement(id, rule))
    return statements
  }

  async create(input: SubscriptionInput, context: StoreContext): Promise<SubscriptionDetail> {
    const now = context.now ?? Date.now()
    const id = newId()
    await this.db.batch(this.createStatementsFor(id, input, context, now))
    await this.registerLabels('type', input.customType)
    await this.registerLabels('category', input.category)
    return (await this.get(id, context))!
  }

  async createMany(inputs: readonly SubscriptionInput[], context: StoreContext): Promise<CreateManyOutcome> {
    const now = context.now ?? Date.now()
    const failures: CreateManyFailure[] = []
    const built: Array<{ index: number; input: SubscriptionInput; statements: D1PreparedStatement[] }> = []
    inputs.forEach((input, index) => {
      try {
        built.push({ index, input, statements: this.createStatementsFor(newId(), input, context, now) })
      } catch (error) {
        failures.push({ index, kind: 'invalid', error })
      }
    })

    const chunks: Array<typeof built> = []
    let current: typeof built = []
    let statementsInChunk = 0
    for (const entry of built) {
      if (current.length > 0 && statementsInChunk + entry.statements.length > IMPORT_BATCH_STATEMENTS) {
        chunks.push(current)
        current = []
        statementsInChunk = 0
      }
      current.push(entry)
      statementsInChunk += entry.statements.length
    }
    if (current.length > 0) chunks.push(current)

    let created = 0
    const types: Array<string | null | undefined> = []
    const categories: Array<string | null | undefined> = []
    for (const chunk of chunks) {
      try {
        await this.db.batch(chunk.flatMap((entry) => entry.statements))
        created += chunk.length
        for (const entry of chunk) {
          types.push(entry.input.customType)
          categories.push(entry.input.category)
        }
      } catch (error) {
        console.error('[inkstone] Subscription import chunk failed:', chunk[0]!.index + 1, errorLogContext(error))
        for (const entry of chunk) failures.push({ index: entry.index, kind: 'storage' })
      }
    }

    const labelStatements = [
      ...this.labelInsertStatements('type', types, now),
      ...this.labelInsertStatements('category', categories, now),
    ]
    for (let offset = 0; offset < labelStatements.length; offset += IMPORT_BATCH_STATEMENTS) {
      await this.db.batch(labelStatements.slice(offset, offset + IMPORT_BATCH_STATEMENTS))
    }
    failures.sort((left, right) => left.index - right.index)
    return { created, failures }
  }

  async update(id: string, input: SubscriptionInput, context: StoreContext): Promise<SubscriptionDetail | null> {
    const now = context.now ?? Date.now()
    const existing = await this.itemRow(id)
    if (!existing) return null

    const expiry = toMs(input.expiryDate, context.timezone)
    if (expiry === null) throw new Error('invalid_expiry')

    const amount = input.amount === undefined
      ? existing.amount
      : input.amount === null ? null : roundMoney(input.amount)
    const currency = input.currency ?? existing.currency
    const startDate = input.startDate === undefined ? existing.start_date : toMs(input.startDate, context.timezone)
    const category = input.category === undefined ? existing.category : input.category.trim()

    await this.db.prepare(
      `UPDATE sub_item SET name = ?3, custom_type = ?4, category = ?5, amount = ?6, currency = ?7,
         start_date = ?8, expiry_date = ?9, period_value = ?10, period_unit = ?11,
         subscription_mode = ?12, use_lunar = ?13, is_active = ?14, auto_renew = ?15, notes = ?16,
         last_payment_date = ?17, trial_ends_at = ?19, payment_method = ?20, management_url = ?21,
         paused_until = ?22, fixed_term = ?23, intro_price = ?24, updated_at = ?18
       WHERE user_id = ?1 AND id = ?2`,
    ).bind(
      this.userId,
      id,
      input.name,
      (input.customType ?? existing.custom_type).trim(),
      category,
      amount,
      currency,
      startDate,
      expiry,
      Math.max(1, Math.trunc(input.periodValue ?? existing.period_value)),
      input.periodUnit ?? existing.period_unit,
      input.subscriptionMode ?? existing.subscription_mode,
      (input.useLunar ?? existing.use_lunar === 1) ? 1 : 0,
      (input.isActive ?? existing.is_active === 1) ? 1 : 0,
      (input.fixedTerm ?? existing.fixed_term === 1) ? 0 : (input.autoRenew ?? existing.auto_renew === 1) ? 1 : 0,
      input.notes ?? existing.notes,
      existing.last_payment_date,
      now,
      input.trialEndsAt === undefined
        ? existing.trial_ends_at
        : toMs(input.trialEndsAt, context.timezone),
      input.paymentMethod === undefined ? existing.payment_method : input.paymentMethod.trim(),
      input.managementUrl === undefined ? existing.management_url : input.managementUrl.trim(),
      input.pausedUntil === undefined
        ? existing.paused_until
        : toMs(input.pausedUntil, context.timezone),
      input.fixedTerm === undefined ? existing.fixed_term : input.fixedTerm ? 1 : 0,
      input.introPrice === undefined
        ? existing.intro_price
        : input.introPrice === null ? null : roundMoney(input.introPrice),
    ).run()

    // An absent `reminderRules` means "not what this edit is about"; an empty array means "no rules",
    // which is a thing a reader can genuinely decide and must be able to say.
    if (input.reminderRules) await this.replaceRules(id, input.reminderRules)
    await this.registerLabels('type', input.customType ?? existing.custom_type)
    await this.registerLabels('category', category)
    return this.get(id, context)
  }

  /**
   * Move a subscription to the trash.
   *
   * Only the row's own timestamp changes: the receipts and the rules stay, because they are the reason
   * the row is worth keeping. A trashed subscription is excluded from `list('live')`, so it stops
   * renewing, reminding and counting towards a total the moment it lands here — no other bookkeeping.
   */
  async trash(id: string, context: StoreContext): Promise<boolean> {
    const result = await this.db.prepare(
      `UPDATE sub_item SET deleted_at = ?3, updated_at = ?3 WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
    ).bind(this.userId, id, context.now ?? Date.now()).run()
    return (result.meta.changes ?? 0) > 0
  }

  async restore(id: string, context: StoreContext): Promise<SubscriptionDetail | null> {
    const result = await this.db.prepare(
      `UPDATE sub_item SET deleted_at = NULL, updated_at = ?3 WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NOT NULL`,
    ).bind(this.userId, id, context.now ?? Date.now()).run()
    if (!(result.meta.changes ?? 0)) return null
    return this.get(id, context)
  }

  /** Erase a subscription and everything under it. This is the one that cannot be undone. */
  async purge(id: string): Promise<boolean> {
    const existing = await this.itemRow(id)
    if (!existing || existing.deleted_at === null) return false
    await this.db.batch([
      this.db.prepare(`DELETE FROM sub_payment WHERE user_id = ?1 AND subscription_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM sub_reminder_rule WHERE user_id = ?1 AND subscription_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM sub_notify_log WHERE user_id = ?1 AND subscription_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM sub_item WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id),
    ])
    return true
  }

  /** Every trashed row, gone for good. Returns how many went. */
  async emptyTrash(): Promise<number> {
    const trashed = await this.db.prepare(
      `SELECT id FROM sub_item WHERE user_id = ?1 AND deleted_at IS NOT NULL`,
    ).bind(this.userId).all<{ id: string }>()
    const ids = trashed.results.map((row) => row.id)
    if (!ids.length) return 0
    const statements = ids.flatMap((id) => [
      this.db.prepare(`DELETE FROM sub_payment WHERE user_id = ?1 AND subscription_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM sub_reminder_rule WHERE user_id = ?1 AND subscription_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM sub_notify_log WHERE user_id = ?1 AND subscription_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM sub_item WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id),
    ])
    // D1 caps a batch well below a thousand statements, and four per row means a reader with 300
    // trashed subscriptions would have had it fail halfway through the emptying.
    for (let offset = 0; offset < statements.length; offset += PURGE_CHUNK) {
      await this.db.batch(statements.slice(offset, offset + PURGE_CHUNK))
    }
    return ids.length
  }

  /**
   * Apply one action to a named set of subscriptions.
   *
   * Ids that are not the account's, or no longer exist, are skipped rather than failing the whole call —
   * a reader who selected twelve and had one restored elsewhere should not have the other eleven refuse.
   * The count that comes back is what actually changed, so the toast can be true.
   */
  async bulk(ids: readonly string[], action: BulkAction, options: { category?: string } = {}): Promise<number> {
    const unique = [...new Set(ids)].filter(Boolean).slice(0, BULK_LIMIT)
    if (!unique.length) return 0
    const now = Date.now()
    const idPlaceholders = unique.map((_, index) => `?${index + 2}`).join(', ')
    const nowPlaceholder = unique.length + 2
    if (action === 'trash') {
      const result = await this.db.prepare(
        `UPDATE sub_item SET deleted_at = ?${nowPlaceholder}, updated_at = ?${nowPlaceholder}
          WHERE user_id = ?1 AND id IN (${idPlaceholders}) AND deleted_at IS NULL`,
      ).bind(this.userId, ...unique, now).run()
      return result.meta.changes ?? 0
    }
    if (action === 'set_category') {
      const category = (options.category ?? '').trim()
      const categoryPlaceholder = nowPlaceholder + 1
      const result = await this.db.prepare(
        `UPDATE sub_item SET category = ?${categoryPlaceholder}, updated_at = ?${nowPlaceholder}
          WHERE user_id = ?1 AND id IN (${idPlaceholders}) AND deleted_at IS NULL`,
      ).bind(this.userId, ...unique, now, category).run()
      const changed = result.meta.changes ?? 0
      if (changed > 0) await this.registerLabels('category', category)
      return changed
    }
    const set = action === 'activate' ? 'is_active = 1' : 'is_active = 0'
    const result = await this.db.prepare(
      `UPDATE sub_item SET ${set}, updated_at = ?${nowPlaceholder} WHERE user_id = ?1 AND id IN (${idPlaceholders}) AND deleted_at IS NULL`,
    ).bind(this.userId, ...unique, now).run()
    return result.meta.changes ?? 0
  }

  async trashCount(): Promise<number> {
    const row = await this.db.prepare(
      `SELECT COUNT(*) AS count FROM sub_item WHERE user_id = ?1 AND deleted_at IS NOT NULL`,
    ).bind(this.userId).first<{ count: number }>()
    return row?.count ?? 0
  }

  async setActive(id: string, isActive: boolean, context: StoreContext): Promise<SubscriptionDetail | null> {
    const existing = await this.itemRow(id)
    if (!existing) return null
    await this.db.prepare(`UPDATE sub_item SET is_active = ?3, updated_at = ?4 WHERE user_id = ?1 AND id = ?2`)
      .bind(this.userId, id, isActive ? 1 : 0, context.now ?? Date.now())
      .run()
    return this.get(id, context)
  }
}
