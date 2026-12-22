/** Subscription manage tool definitions. */
import { ToolError, type ToolDefinition } from './tool-contract'
import { normalizeColor, normalizeIcon } from '@shared/subscriptions/identity'
import { SERVICE_TEMPLATES } from '@shared/subscriptions/templates'
import { loadSettings, saveSettings } from '../subscriptions/settings'
import { queryNotifyLogs, recentScheduleLogs } from '../subscriptions/logs'
import { formatAmount } from '@shared/subscriptions/format'
import { SubscriptionsStore } from '../subscriptions/store'
import { BULK_LIMIT, CURRENCY_CODES, isRateValue, PERIOD_UNITS, type CurrencyCode, type LabelKind, type PeriodUnit, type SubscriptionMode } from '@shared/subscriptions/model'
import { formatLocalDate } from '@shared/subscriptions/time'
import { tool } from './tool-kit'
import { subscriptionAccess, presentSettings, presentSubscription, parseReminderSpec, resolveSubscriptionOrThrow } from './subscription-tool-support'
export const SUBSCRIPTION_MANAGE_TOOLS: ToolDefinition[] = [
  tool({
      name: 'create_subscription',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Add a subscription. `expiryDate` is the day it next ends, as YYYY-MM-DD in the reader\'s own time zone — ask them rather than inventing it, because a wrong date sends every reminder to the wrong day. Four reminders (7, 3 and 1 days before, plus the day itself) are set unless `reminders` says otherwise.',
      fields: {
        name: { type: 'string', minLength: 1, maxLength: 120 },
        expiryDate: { type: 'string', minLength: 10, maxLength: 10, description: 'YYYY-MM-DD.' },
        amount: { type: 'number', minimum: 0, maximum: 1e9, optional: true, description: 'Omit for a free plan; send 0 only for a plan that genuinely costs nothing.' },
        currency: { type: 'string', enum: [...CURRENCY_CODES], optional: true },
        type: { type: 'string', maxLength: 40, optional: true },
        category: { type: 'string', maxLength: 40, optional: true, description: 'Several tags separated by "/".' },
        periodValue: { type: 'integer', minimum: 1, maximum: 120, optional: true },
        periodUnit: { type: 'string', enum: [...PERIOD_UNITS], optional: true },
        mode: { type: 'string', enum: ['cycle', 'reset'], optional: true },
        startDate: { type: 'string', maxLength: 10, optional: true },
        useLunar: { type: 'boolean', optional: true, description: 'True when the reader set the date by the lunar calendar, so the app keeps showing it that way.' },
        isActive: { type: 'boolean', optional: true, description: 'False switches reminders and renewal tracking off. Defaults to on.' },
        autoRenew: { type: 'boolean', optional: true, description: 'False means the plan stops at its expiry instead of charging again, so the app says so. Defaults to on.' },
        trialEndsAt: { type: 'string', maxLength: 10, optional: true, description: 'YYYY-MM-DD the free period turns into a charge. Leave out unless this is a trial.' },
        notes: { type: 'string', maxLength: 2000, optional: true },
        reminders: { type: 'string', maxLength: 200, optional: true, description: 'Comma-separated: "7d" or "12h" for that far ahead, "on" for the day itself, "after:24" to repeat every 24 hours once overdue.' },
      },
      async run(args, ctx) {
        const { store, context } = await subscriptionAccess(ctx)
        const created = await store.create({
          name: String(args.name),
          customType: typeof args.type === 'string' ? args.type : '',
          category: typeof args.category === 'string' ? args.category : '',
          amount: args.amount === undefined ? null : Number(args.amount),
          currency: (args.currency as CurrencyCode) ?? 'CNY',
          startDate: typeof args.startDate === 'string' && args.startDate ? args.startDate : null,
          expiryDate: String(args.expiryDate),
          periodValue: args.periodValue === undefined ? 1 : Number(args.periodValue),
          periodUnit: (args.periodUnit as PeriodUnit) ?? 'month',
          subscriptionMode: (args.mode as SubscriptionMode) ?? 'cycle',
          useLunar: args.useLunar === true,
          isActive: args.isActive === undefined ? true : args.isActive === true,
          autoRenew: args.autoRenew === undefined ? true : args.autoRenew === true,
          trialEndsAt: typeof args.trialEndsAt === 'string' && args.trialEndsAt ? args.trialEndsAt : null,
          notes: typeof args.notes === 'string' ? args.notes : '',
          reminderRules: typeof args.reminders === 'string' ? parseReminderSpec(args.reminders) : undefined,
        }, context)
        return { created: presentSubscription(created.item, context.timezone), reminders: created.rules.length }
      },
    }),
  tool({
      name: 'update_subscription',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Change the fields of one subscription. Only what is named is touched, so leaving `amount` out keeps the price it has. Pass the whole current `expiryDate` unchanged when editing something else, because the server requires the field.',
      fields: {
        ref: { type: 'string', minLength: 1, maxLength: 120 },
        name: { type: 'string', maxLength: 120, optional: true },
        expiryDate: { type: 'string', maxLength: 10, optional: true },
        amount: { type: 'number', minimum: 0, maximum: 1e9, optional: true },
        currency: { type: 'string', enum: [...CURRENCY_CODES], optional: true },
        type: { type: 'string', maxLength: 40, optional: true },
        category: { type: 'string', maxLength: 40, optional: true },
        periodValue: { type: 'integer', minimum: 1, maximum: 120, optional: true },
        periodUnit: { type: 'string', enum: [...PERIOD_UNITS], optional: true },
        mode: { type: 'string', enum: ['cycle', 'reset'], optional: true },
        startDate: { type: 'string', maxLength: 10, optional: true, description: 'YYYY-MM-DD the plan started. It anchors a reset-cycle expiry, so changing it moves the date.' },
        useLunar: { type: 'boolean', optional: true, description: 'Whether the app keeps showing the expiry date by the lunar calendar.' },
        autoRenew: { type: 'boolean', optional: true },
        notes: { type: 'string', maxLength: 2000, optional: true },
      },
      async run(args, ctx) {
        const { store, context, detail } = await resolveSubscriptionOrThrow(args.ref, ctx)
        const current = detail.item
        const updated = await store.update(current.id, {
          name: typeof args.name === 'string' ? args.name : current.name,
          customType: typeof args.type === 'string' ? args.type : current.customType,
          category: typeof args.category === 'string' ? args.category : current.category,
          amount: args.amount === undefined ? current.amount : Number(args.amount),
          currency: (args.currency as CurrencyCode) ?? current.currency,
          startDate: typeof args.startDate === 'string' && args.startDate ? args.startDate : current.startDate,
          expiryDate: typeof args.expiryDate === 'string' && args.expiryDate
            ? args.expiryDate
            : formatLocalDate(current.expiryDate, context.timezone, 'date'),
          periodValue: args.periodValue === undefined ? current.periodValue : Number(args.periodValue),
          periodUnit: (args.periodUnit as PeriodUnit) ?? current.periodUnit,
          subscriptionMode: (args.mode as SubscriptionMode) ?? current.subscriptionMode,
          useLunar: args.useLunar === undefined ? current.useLunar : args.useLunar === true,
          isActive: current.isActive,
          autoRenew: args.autoRenew === undefined ? current.autoRenew : args.autoRenew === true,
          notes: typeof args.notes === 'string' ? args.notes : current.notes,
        }, context)
        if (!updated) throw new ToolError('That subscription is gone.')
        return { updated: presentSubscription(updated.item, context.timezone) }
      },
    }),
  tool({
      name: 'renew_subscription',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Record that a subscription was paid for again: it writes the receipt and moves the expiry date by the cycle. Use this rather than `update_subscription` when the reader says they just paid, because editing the date alone leaves the spending history wrong.',
      fields: {
        ref: { type: 'string', minLength: 1, maxLength: 120 },
        paymentDate: { type: 'string', maxLength: 10, optional: true, description: 'YYYY-MM-DD. Defaults to today.' },
        amount: { type: 'number', minimum: 0, maximum: 1e9, optional: true, description: 'Defaults to the price on file.' },
        periods: { type: 'integer', minimum: 1, maximum: 120, optional: true, description: 'How many cycles this pays for, for an annual prepayment. Defaults to 1.' },
        note: { type: 'string', maxLength: 200, optional: true },
      },
      async run(args, ctx) {
        const { store, context, detail } = await resolveSubscriptionOrThrow(args.ref, ctx)
        if (!detail.item.periodValue || !detail.item.periodUnit) {
          throw new ToolError('That subscription has no cycle set, so there is nothing to extend it by. Give it a period first.')
        }
        const renewed = await store.renew(detail.item.id, {
          paymentDate: typeof args.paymentDate === 'string' && args.paymentDate ? args.paymentDate : undefined,
          amount: args.amount === undefined ? undefined : Number(args.amount),
          periodMultiplier: args.periods === undefined ? 1 : Number(args.periods),
          note: typeof args.note === 'string' ? args.note : undefined,
        }, context)
        if (!renewed) throw new ToolError('That subscription is gone.')
        return { renewed: presentSubscription(renewed.item, context.timezone), payments: renewed.payments.length }
      },
    }),
  tool({
      name: 'set_subscription_reminders',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Replace one subscription\'s reminder rules. Send an empty string to switch reminders off entirely.',
      fields: {
        ref: { type: 'string', minLength: 1, maxLength: 120 },
        reminders: { type: 'string', maxLength: 200, description: 'Comma-separated: "7d", "12h", "on", "after:24". At most 10 rules.' },
      },
      async run(args, ctx) {
        const { store, detail } = await resolveSubscriptionOrThrow(args.ref, ctx)
        const rules = parseReminderSpec(String(args.reminders))
        const saved = await store.replaceRules(detail.item.id, rules)
        if (!saved) throw new ToolError('That subscription is gone.')
        return { reminders: saved.map((rule) => ({ type: rule.type, value: rule.value, unit: rule.unit, repeatInterval: rule.repeatInterval })) }
      },
    }),
  tool({
      name: 'set_subscription_style',
      permission: 'write',
      maxCallsPerTurn: 4,
      description: 'Give a subscription type or a category its icon and colour. The choice applies everywhere that name appears — the list, the filter rail, the spending bars, the detail header — and to every subscription wearing it, not just one row.',
      fields: {
        kind: { type: 'string', enum: ['type', 'category'] },
        name: { type: 'string', minLength: 1, maxLength: 40 },
        icon: { type: 'string', maxLength: 40, optional: true, description: 'As `lucide:<Name>`, e.g. lucide:Cloud. Send an empty string to go back to the default.' },
        color: { type: 'string', maxLength: 7, optional: true, description: 'A palette hex such as #2563eb. Send an empty string for the derived default.' },
      },
      async run(args, ctx) {
        const kind = args.kind as LabelKind
        const name = String(args.name).trim()
        // Checked here as well as in the route, because this is the other door into the same write. The
        // store turns anything it does not recognise into "unset", which for a tool call would mean the
        // model asked for a face, was told nothing went wrong, and quietly got the label cleared instead.
        const icon = typeof args.icon === 'string' && args.icon ? args.icon : undefined
        const color = typeof args.color === 'string' && args.color ? args.color : undefined
        if (icon && !normalizeIcon(icon)) throw new ToolError(`"${icon}" is not an icon the app offers.`)
        if (color && !normalizeColor(color)) throw new ToolError(`"${color}" is not a colour the app offers. Pick one of its sixteen.`)
        const store = new SubscriptionsStore(ctx.env.DB, ctx.store.userId)
        const label = await store.setLabelStyle(kind, name, { icon, color })
        if (!label) throw new ToolError('That label could not be saved.')
        return { label }
      },
    }),
  tool({
      name: 'list_subscription_labels',
      permission: 'read',
      maxCallsPerTurn: 2,
      description: 'The type and category names the reader has registered, each with the icon and colour the app draws for it, in one answer. Read this before naming a label in another tool: a type the reader already has, spelled differently, becomes a second identity for the same service.',
      fields: {},
      async run(_args, ctx) {
        const { store } = await subscriptionAccess(ctx)
        // Both registries at once: the question is always "what do I already call these", and a tool that
        // demands a `kind` first was measured live making the model send an empty call, get refused, and ask
        // again — two wasted round trips to say one sentence.
        const [types, categories] = await Promise.all([store.listLabels('type'), store.listLabels('category')])
        const list = (kind: LabelKind, labels: Awaited<ReturnType<typeof store.listLabels>>) => ({
          kind,
          total: labels.length,
          // A reader who registered nothing gets the built-in presets instead, and saying so keeps the
          // model from reporting an empty registry to somebody who has forty types on screen.
          note: labels.length === 0 ? `Nothing is registered under ${kind} yet; the app is drawing its built-in suggestions.` : undefined,
          labels: labels.map((entry) => ({ name: entry.name, icon: entry.icon || null, color: entry.color || null })),
        })
        return { types: list('type', types), categories: list('category', categories) }
      },
    }),
  tool({
      name: 'list_subscription_templates',
      permission: 'read',
      maxCallsPerTurn: 1,
      description: 'The services this app knows by name — what each one is usually filed as, and how often it charges. A reader adding a plan who names a service without describing it can be started from here. No entry carries a price, because the app never guesses what a plan costs: ask.',
      fields: {},
      async run(_args, ctx) {
        const { settings } = await subscriptionAccess(ctx)
        const slugOf = (key: string): string => key.slice(key.lastIndexOf('.') + 1)
        return {
          templates: SERVICE_TEMPLATES.map((template) => ({
            name: template.name,
            type: slugOf(template.typeKey),
            category: slugOf(template.categoryKey),
            periodValue: template.periodValue,
            periodUnit: template.periodUnit,
          })),
          // The names above are English keys into the app's own label table; what the reader sees on screen
          // is those labels in their language, so a plan filed straight from this list would carry words
          // their own list never shows.
          note: 'type and category are the app\'s built-in label names in English. Before creating a plan from one, read list_subscription_labels and file it under the spelling that reader\'s own list shows — in their language, which is '
            + (settings.locale === 'en-US' ? 'English.' : 'Chinese.')
            + ' The amount is never in this list; ask what they pay.',
        }
      },
    }),
  tool({
      name: 'get_subscription_settings',
      permission: 'read',
      maxCallsPerTurn: 2,
      description: 'How the subscriptions app is configured for this reader: the time zone reminders are judged in, the hours it may send them in, whether dates are shown by the lunar calendar, how many receipts a row carries, the currency the dashboard totals in, the ceilings they set for a month, for a year and for any category, and any exchange rate they pinned over the daily feed. Carrying no answer for one of these is a real fact about the account, so name it rather than guessing.',
      fields: {},
      async run(_args, ctx) {
        return presentSettings(await loadSettings(ctx.env.DB, ctx.store.userId))
      },
    }),
  tool({
      name: 'set_subscription_settings',
      permission: 'write',
      maxCallsPerTurn: 2,
      description: 'Change how the subscriptions app behaves for this reader. Only what is named is touched. `timezone` must be a real IANA zone such as Asia/Shanghai, and `notificationHours` is which hours of the reader\'s own day reminders may arrive in. `rateOverrides` is how the reader wants a currency valued, in yuan per unit, instead of the daily feed.',
      fields: {
        timezone: { type: 'string', maxLength: 40, optional: true, description: 'An IANA zone name, for example Asia/Shanghai or Europe/Berlin.' },
        notificationHours: { type: 'string', maxLength: 80, optional: true, description: 'Comma-separated hours of the day the reader may be woken with a reminder, such as "9,10,19,20". Send "all" for no window, or "none" to stay quiet.' },
        showLunar: { type: 'boolean', optional: true },
        paymentHistoryLimit: { type: 'integer', minimum: 1, maximum: 200, optional: true },
        baseCurrency: { type: 'string', enum: [...CURRENCY_CODES], optional: true },
        budgetMonthly: { type: 'number', minimum: 0, maximum: 1e9, optional: true },
        clearBudget: { type: 'boolean', optional: true, description: 'True removes the monthly ceiling altogether. Leave it out to keep or set one.' },
        budgetYearly: { type: 'number', minimum: 0, maximum: 1e9, optional: true, description: 'What a whole calendar year of these plans may cost, counted against the receipts already in it. A reader who pays for a year at a time needs this rather than twelve times the monthly number.' },
        clearYearlyBudget: { type: 'boolean', optional: true, description: 'True removes the yearly ceiling altogether. Leave it out to keep or set one.' },
        categoryBudgets: {
          type: 'string',
          maxLength: 240,
          optional: true,
          description: 'Ceilings for one category of plans across this calendar year, as "streaming:600, music:200". The names are matched as the reader wrote them, so a category nobody has filed a plan under yet is a ceiling that reads zero. Named categories are added to the ceilings already set; "streaming:none" lets one go uncapped again.',
        },
        clearCategoryBudgets: { type: 'boolean', optional: true, description: 'True removes every category ceiling, so no part of the year is capped.' },
        rateOverrides: {
          type: 'string',
          maxLength: 160,
          optional: true,
          description: 'Rates the reader stated for themselves, as "USD:7.2, JPY:0.045", each meaning 1 of that currency = so many yuan. Named currencies are added to the pins already set; "USD:none" lets one follow the feed again. Every total the app adds up converts with these.',
        },
        clearRates: { type: 'boolean', optional: true, description: 'True removes every pinned rate, so the account converts at the daily feed again.' },
      },
      async run(args, ctx) {
        const patch: Record<string, unknown> = {}
        if (typeof args.timezone === 'string') patch.timezone = args.timezone
        if (typeof args.showLunar === 'boolean') patch.showLunar = args.showLunar
        if (args.paymentHistoryLimit !== undefined) patch.paymentHistoryLimit = Number(args.paymentHistoryLimit)
        if (typeof args.baseCurrency === 'string') patch.baseCurrency = args.baseCurrency
        if (typeof args.notificationHours === 'string') {
          const text = args.notificationHours.trim().toLocaleLowerCase()
          if (text === 'none') patch.notificationHours = []
          else if (text === 'all' || !text) patch.notificationHours = Array.from({ length: 24 }, (_, hour) => String(hour))
          else {
            const hours = text.split(',').map((part) => part.trim()).filter(Boolean)
            if (!hours.every((part) => /^\d{1,2}$/.test(part) && Number(part) >= 0 && Number(part) <= 23)) {
              throw new ToolError(`"${args.notificationHours}" is not a list of hours. Name the hours as numbers 0 to 23, such as "9,10,19,20", or send "all" or "none".`)
            }
            patch.notificationHours = [...new Set(hours)]
          }
        }
        // A ceiling is one of the few settings where "no value" is the answer the reader means, and a number
        // field cannot carry that, so clearing it is its own verb rather than a zero.
        if (args.clearBudget === true) patch.budgetMonthly = null
        else if (args.budgetMonthly !== undefined) patch.budgetMonthly = Number(args.budgetMonthly)
        if (args.clearYearlyBudget === true) patch.budgetYearly = null
        else if (args.budgetYearly !== undefined) patch.budgetYearly = Number(args.budgetYearly)
        // A ceiling is stated one category at a time in a conversation — "and keep video under six hundred
        // this year" — so the names given are merged into what the account already capped. Only
        // `clearCategoryBudgets` answers "drop them all", which a merge cannot express.
        if (args.clearCategoryBudgets === true) patch.budgetCategories = {}
        else if (typeof args.categoryBudgets === 'string') {
          const tokens = args.categoryBudgets.split(',').map((token) => token.trim()).filter(Boolean)
          if (!tokens.length) throw new ToolError('Name a category to cap, such as "streaming:600", or ask to clear the ceilings.')
          const ceilings: Record<string, number> = { ...(await loadSettings(ctx.env.DB, ctx.store.userId)).budgetCategories }
          for (const token of tokens) {
            const [rawName = '', rawValue] = token.split(/[:=]/)
            const name = rawName.trim()
            if (!name) throw new ToolError(`"${token}" names no category. Write <category>:<amount>, such as "streaming:600".`)
            const value = (rawValue ?? '').trim()
            if (value.toLowerCase() === 'none') {
              delete ceilings[name]
              continue
            }
            const numeric = Number(value)
            if (!Number.isFinite(numeric) || numeric <= 0) {
              throw new ToolError(`"${token}" is not a ceiling. Write <category>:<amount>, such as "streaming:600", or "streaming:none" to leave it uncapped.`)
            }
            ceilings[name] = numeric
          }
          patch.budgetCategories = ceilings
        }
        // A pin is stated one currency at a time in a conversation — "and use 7.2 for the dollar" — so the
        // currencies named are merged into what the account already pinned. Only `clearRates` answers "drop
        // them all", because a merge cannot express that and an empty string would be read as either.
        if (args.clearRates === true) patch.rateOverrides = {}
        else if (typeof args.rateOverrides === 'string') {
          const tokens = args.rateOverrides.split(',').map((token) => token.trim()).filter(Boolean)
          if (!tokens.length) throw new ToolError('Name a currency to pin, such as "USD:7.2", or ask to clear the pinned rates.')
          const pinned: Record<string, number> = { ...(await loadSettings(ctx.env.DB, ctx.store.userId)).rateOverrides }
          for (const token of tokens) {
            const [rawCode = '', rawValue] = token.split(/[:=]/)
            const code = rawCode.trim().toUpperCase()
            if (!(CURRENCY_CODES as readonly string[]).includes(code)) {
              throw new ToolError(`"${code}" is not a currency this app converts. It knows ${CURRENCY_CODES.join(', ')}.`)
            }
            if (code === 'CNY') throw new ToolError('The yuan is what every other rate is measured against, so it has no rate of its own to pin.')
            const value = (rawValue ?? '').trim()
            if (value.toLowerCase() === 'none') {
              delete pinned[code]
              continue
            }
            const numeric = Number(value)
            if (!isRateValue(numeric)) {
              throw new ToolError(`"${token}" is not a rate. Write 1 <currency> = <number>, such as "USD:7.2", or "USD:none" to let it follow the feed.`)
            }
            pinned[code] = numeric
          }
          patch.rateOverrides = pinned
        }
        if (!Object.keys(patch).length) throw new ToolError('Name at least one setting to change.')
        let settings
        try {
          settings = await saveSettings(ctx.env.DB, ctx.store.userId, patch)
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          throw new ToolError(reason === 'invalid_timezone'
            ? `"${String(args.timezone)}" is not a time zone the app accepts. Use an IANA name such as Asia/Shanghai, Europe/Berlin or America/New_York.`
            : `That setting could not be saved: ${reason.slice(0, 160)}`)
        }
        return presentSettings(settings)
      },
    }),
  tool({
      name: 'set_subscription_active',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Switch one subscription\'s tracking on or off. Off keeps the row and its receipts and stops reminders for it — it is not the trash, which is what `delete_subscription` is for.',
      fields: {
        ref: { type: 'string', minLength: 1, maxLength: 120 },
        active: { type: 'boolean', description: 'False stops reminders and renewal counting for it; true starts them again.' },
      },
      async run(args, ctx) {
        const { store, context, detail } = await resolveSubscriptionOrThrow(args.ref, ctx)
        const active = args.active === true
        // The bulk write reports the rows it touched, not the rows whose state moved, so a repeat of the
        // same switch would answer "done" while changing nothing. The refusal is read off the row first.
        if (detail.item.isActive === active) {
          throw new ToolError(`That subscription is already ${active ? 'switched on' : 'switched off'}.`)
        }
        await store.bulk([detail.item.id], active ? 'activate' : 'deactivate')
        const after = await store.get(detail.item.id, context)
        return { updated: after ? presentSubscription(after.item, context.timezone) : null }
      },
    }),
  tool({
      name: 'subscription_logs',
      permission: 'read',
      maxCallsPerTurn: 2,
      description: 'What the reminder scheduler actually did: the deliveries it attempted per channel with the reason for each failure, and the sweeps that ran — how many subscriptions it looked at, how many matched, how many were silenced as duplicates. `subscription_summary` answers what is due; this answers whether the app told the reader about it. Titles and bodies are omitted on purpose: the reader can read them in the notification.',
      fields: {
        ref: { type: 'string', maxLength: 120, optional: true, description: 'Limit the deliveries to one subscription, named as the reader named it.' },
        status: { type: 'string', enum: ['all', 'success', 'failed'], optional: true },
        limit: { type: 'integer', minimum: 1, maximum: 50, optional: true },
      },
      async run(args, ctx) {
        const limit = Number(args.limit ?? 15)
        let subscriptionId: string | undefined
        if (typeof args.ref === 'string' && args.ref.trim()) {
          const { detail } = await resolveSubscriptionOrThrow(args.ref, ctx)
          subscriptionId = detail.item.id
        }
        const status = args.status === 'success' || args.status === 'failed' ? args.status : undefined
        const [deliveries, sweeps] = await Promise.all([
          queryNotifyLogs(ctx.env.DB, ctx.store.userId, { subscriptionId, status, limit }),
          recentScheduleLogs(ctx.env.DB, ctx.store.userId, 5),
        ])
        return {
          total: deliveries.length,
          more: deliveries.length === limit,
          deliveries: deliveries.map((entry) => ({
            subscription: entry.subscriptionName,
            channel: entry.channel,
            status: entry.status,
            at: entry.createdAt,
            // The two fields that turn "failed" into something the reader can act on.
            error: entry.error || null,
            detail: entry.detail || null,
          })),
          sweeps: sweeps.map((entry) => ({
            startedAt: entry.startedAt,
            status: entry.status,
            inWindow: entry.inWindow,
            checked: entry.checkedCount,
            matched: entry.matchedCount,
            deduped: entry.dedupedCount,
            sent: entry.sentCount,
            reason: entry.reason || null,
          })),
          note: deliveries.length === 0
            ? 'No delivery has been attempted yet, which is different from nothing being due — check the reminders and the notification window.'
            : undefined,
        }
      },
    }),
  tool({
      name: 'edit_subscription_payment',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Correct one receipt that was already paid: its date, amount, currency or note. Use this rather than `renew_subscription` when the reader says the record is wrong, because renewing writes a second receipt and doubles what the dashboard says they spent. The receipt ids come from `get_subscription`.',
      fields: {
        ref: { type: 'string', minLength: 1, maxLength: 120 },
        payment: { type: 'string', minLength: 1, maxLength: 40, description: 'The receipt\'s id, as `get_subscription` returned it.' },
        date: { type: 'string', maxLength: 10, optional: true, description: 'YYYY-MM-DD.' },
        amount: { type: 'number', minimum: 0, maximum: 1e9, optional: true },
        currency: { type: 'string', enum: [...CURRENCY_CODES], optional: true },
        note: { type: 'string', maxLength: 200, optional: true, description: 'Send an empty string to clear the note.' },
      },
      async run(args, ctx) {
        const { store, context, detail } = await resolveSubscriptionOrThrow(args.ref, ctx)
        const wanted = String(args.payment).trim()
        const payment = detail.payments.find((entry) => entry.id === wanted)
        if (!payment) {
          const held = detail.payments.slice(0, 5).map((entry) => `${entry.id} (${entry.paidAt.slice(0, 10)} ${formatAmount(entry.amount, entry.currency)})`)
          throw new ToolError(`No receipt ${held.length ? 'of this subscription matches' : 'exists to edit'} "${wanted.slice(0, 40)}".${held.length ? ` It holds: ${held.join(', ')}.` : ''} Read the subscription first to get the id.`)
        }
        const patch: { date?: string; amount?: number; currency?: string; note?: string } = {}
        if (typeof args.date === 'string' && args.date) patch.date = args.date.slice(0, 10)
        if (args.amount !== undefined) patch.amount = Number(args.amount)
        if (typeof args.currency === 'string') patch.currency = args.currency
        if (typeof args.note === 'string') patch.note = args.note
        if (!Object.keys(patch).length) throw new ToolError('Name at least one part of the receipt to change.')
        const updated = await store.updatePayment(detail.item.id, payment.id, patch, context)
        if (!updated) throw new ToolError('That receipt is gone.')
        return {
          updated: presentSubscription(updated.item, context.timezone),
          payment: {
            id: payment.id,
            date: formatLocalDate(patch.date ?? payment.paidAt, context.timezone, 'date'),
            amount: patch.amount ?? payment.amount,
            currency: patch.currency ?? payment.currency,
            note: patch.note ?? payment.note,
          },
          payments: updated.payments.length,
        }
      },
    }),
  tool({
      name: 'delete_subscription_payment',
      permission: 'destructive',
      maxCallsPerTurn: 2,
      description: 'Erase one receipt from a subscription\'s history. This is not undoable and it changes what the reader has been told they spent, so it is proposed for approval rather than run.',
      fields: {
        ref: { type: 'string', minLength: 1, maxLength: 120 },
        payment: { type: 'string', minLength: 1, maxLength: 40 },
      },
      async prepare(args, ctx) {
        const { context, detail } = await resolveSubscriptionOrThrow(args.ref, ctx)
        const wanted = String(args.payment).trim()
        const payment = detail.payments.find((entry) => entry.id === wanted)
        if (!payment) throw new ToolError(`No receipt of "${detail.item.name}" matches "${wanted.slice(0, 40)}". Read the subscription to get its ids.`)
        return {
          targetId: `${detail.item.id}:${payment.id}`,
          targetLabel: `${detail.item.name} — ${formatAmount(payment.amount, payment.currency)} on ${formatLocalDate(payment.paidAt, context.timezone, 'date')}`,
        }
      },
      async commit(targetId, ctx, args) {
        const { store, context, detail } = await resolveSubscriptionOrThrow(String(args.ref), ctx)
        const paymentId = targetId.split(':')[1] ?? ''
        if (!detail.payments.some((entry) => entry.id === paymentId)) {
          throw new ToolError(`That receipt is no longer on ${detail.item.name}, so nothing was erased.`)
        }
        const updated = await store.deletePayment(detail.item.id, paymentId, context)
        if (!updated) throw new ToolError('That receipt is gone.')
        return {
          deleted: true,
          subscription: presentSubscription(updated.item, context.timezone),
          payments: updated.payments.length,
          note: 'The receipt is erased; the subscription and its remaining history are untouched.',
        }
      },
    }),
  tool({
      name: 'bulk_update_subscriptions',
      permission: 'write',
      maxCallsPerTurn: 2,
      description: 'Switch tracking on or off, or set the category, for several subscriptions at once. Name them in `refs`, separated by commas. Trashing is deliberately not a bulk verb: one wrong name would multiply a deletion, so `delete_subscription` handles that one plan at a time and asks first.',
      fields: {
        refs: { type: 'string', minLength: 1, maxLength: 2000, description: 'Names or ids, comma-separated. Up to 200.' },
        action: { type: 'string', enum: ['activate', 'deactivate', 'set_category'] },
        category: { type: 'string', maxLength: 40, optional: true, description: 'Required for set_category, ignored otherwise.' },
      },
      async run(args, ctx) {
        const { store, context } = await subscriptionAccess(ctx)
        const action = String(args.action)
        if (action === 'set_category' && !(typeof args.category === 'string' && args.category.trim())) {
          throw new ToolError('set_category needs a `category` to set. Name it, or send several labels separated by "/" to replace the whole set.')
        }
        const wanted = String(args.refs).split(',').map((entry) => entry.trim()).filter(Boolean)
        if (!wanted.length) throw new ToolError('Name at least one subscription.')
        const live = await store.list(context)
        const folded = new Map<string, typeof live[number][]>()
        for (const item of live) {
          const key = item.name.toLocaleLowerCase()
          folded.set(key, [...(folded.get(key) ?? []), item])
        }
        const ids: string[] = []
        const skipped: string[] = []
        for (const name of wanted.slice(0, BULK_LIMIT)) {
          const exact = folded.get(name.toLocaleLowerCase())
          if (exact && exact.length === 1) { ids.push(exact[0]!.id); continue }
          const byId = live.find((item) => item.id === name)
          if (byId) { ids.push(byId.id); continue }
          skipped.push(exact && exact.length > 1 ? `${name} (matches ${exact.length} plans)` : `${name} (no live plan of that name)`)
        }
        if (!ids.length) throw new ToolError(`Nothing was changed. ${skipped.join('; ')}.`)
        const changed = await store.bulk(ids, action as 'activate' | 'deactivate' | 'set_category', { category: typeof args.category === 'string' ? args.category : undefined })
        return {
          action,
          asked: wanted.length,
          matched: ids.length,
          changed,
          skipped,
          more: wanted.length > BULK_LIMIT,
        }
      },
    })
]
