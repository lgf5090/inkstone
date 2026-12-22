/** Subscription overview tool definitions. */
import { type ToolDefinition } from './tool-contract'
import { buildOverview } from '../subscriptions/overview'
import { type RateTable } from '@shared/subscriptions/currency'
import { isListSort, LIST_SORTS, sortSubscriptions } from '@shared/subscriptions/sort'
import { matchesSubscriptionSearch } from '@shared/subscriptions/search'
import { loadSettings } from '../subscriptions/settings'
import { labelNamesOf, SOON_DAYS } from '@shared/subscriptions/model'
import { tool } from './tool-kit'
import { subscriptionAccess, accountRateTable, presentSubscription, resolveSubscriptionOrThrow } from './subscription-tool-support'
export const SUBSCRIPTION_OVERVIEW_TOOLS: ToolDefinition[] = [
  tool({
      name: 'list_subscriptions',
      permission: 'read',
      maxCallsPerTurn: 3,
      description: 'List the reader\'s subscriptions with their price, cycle, expiry and how many days are left. Filter to what is due, overdue, switched off, sitting in the trash, or matching a word in a name, type, category or note. `trash` is the only way to see what has been deleted but not yet erased — ask for it before saying nothing was deleted.',
      fields: {
        status: { type: 'string', enum: ['all', 'soon', 'expired', 'active', 'disabled', 'trash'], optional: true, description: 'soon = due within a week. trash = deleted subscriptions that can still be restored. Defaults to all, which excludes the trash.' },
        query: { type: 'string', maxLength: 120, optional: true },
        category: { type: 'string', maxLength: 40, optional: true },
        limit: { type: 'integer', minimum: 1, maximum: 50, optional: true },
        sort: {
          type: 'string',
          enum: [...LIST_SORTS],
          optional: true,
          description: 'The same ordering the screen\'s toolbar offers: expiry (default, soonest first), cost (what one month of the plan works out to, highest first), amount (one charge, highest first), name. `cost` and `amount` convert to the account\'s total currency before comparing, so a $20 plan does not outrank a ¥150 one.',
        },
      },
      async run(args, ctx) {
        const { store, context, settings } = await subscriptionAccess(ctx)
        const status = (args.status as string) ?? 'all'
        // The trash is a separate read rather than a filter on the live list: `store.list` excludes those
        // rows in SQL, so a model that never learns the word `trash` cannot see them at all — which is how
        // a restore attempt ended up reporting an empty trash that held one subscription.
        const items = status === 'trash' ? await store.list(context, 'trash') : await store.list(context)
        const query = typeof args.query === 'string' ? args.query.trim().toLocaleLowerCase() : ''
        const category = typeof args.category === 'string' ? args.category.trim().toLocaleLowerCase() : ''
        const filtered = items.filter((item) => {
          if (status === 'soon' && !(item.daysRemaining >= 0 && item.daysRemaining <= SOON_DAYS)) return false
          if (status === 'expired' && item.daysRemaining >= 0) return false
          if (status === 'active' && (item.daysRemaining < 0 || !item.isActive)) return false
          if (status === 'disabled' && item.isActive) return false
          if (category && !labelNamesOf(item.category, 'category').some((token) => token.toLocaleLowerCase() === category)) return false
          if (query && !matchesSubscriptionSearch(item, query)) return false
          return true
        })
        const sort = isListSort(args.sort) ? args.sort : 'expiry'
        // Only the two money orderings need the table, and getting it can reach the currency service when
        // the day's cache is cold — a list asked for by name should not pay for that.
        const rates: RateTable = sort === 'cost' || sort === 'amount' ? await accountRateTable(ctx, settings) : {}
        const matched = sortSubscriptions(filtered, sort, rates)
        const limit = Number(args.limit ?? 15)
        const page = matched.slice(0, limit)
        return {
          total: matched.length,
          // Same honesty rule as the note list: a page is not the whole answer, and a model that is not
          // told the difference will summarise fifteen subscriptions as if they were the account.
          returned: page.length,
          more: matched.length > page.length,
          subscriptions: page.map((item) => presentSubscription(item, settings.timezone)),
        }
      },
    }),
  tool({
      name: 'get_subscription',
      permission: 'read',
      maxCallsPerTurn: 3,
      description: 'Read one subscription in full: its reminder rules, when the next one fires, its payment history with what each receipt bought, and what that history adds up to per calendar year and per currency.',
      fields: { ref: { type: 'string', minLength: 1, maxLength: 120, description: 'The id, or the name the reader used.' } },
      async run(args, ctx) {
        const { context, detail } = await resolveSubscriptionOrThrow(args.ref, ctx)
        return {
          subscription: presentSubscription(detail.item, context.timezone),
          notes: detail.item.notes.slice(0, 1000),
          reminders: detail.rules.map((rule) => ({
            id: rule.id,
            type: rule.type,
            value: rule.value,
            unit: rule.unit,
            repeatInterval: rule.repeatInterval,
            repeatUntil: rule.repeatUntil,
            muted: Boolean(rule.acknowledgedAt),
            enabled: rule.isEnabled,
          })),
          nextReminder: detail.nextReminder,
          payments: detail.payments.slice(0, 12).map((payment) => ({
            id: payment.id,
            paidAt: payment.paidAt.slice(0, 10),
            amount: payment.amount,
            currency: payment.currency,
            kind: payment.kind,
            note: payment.note,
          })),
          paymentCount: detail.payments.length,
          // Every receipt the plan has, counted rather than listed: the slice above is the recent history,
          // and "what did 2025 cost" is a question about all of it.
          yearlySpend: detail.yearlySpend,
        }
      },
    }),
  tool({
      name: 'subscription_summary',
      permission: 'read',
      maxCallsPerTurn: 2,
      description: 'The account\'s money picture in one call: what this month and this year have cost in the reader\'s total currency, how that compares with last month, the ceiling the reader set for a month and for a year and whether either is spent, what the months left in the year can still afford, what the current plans commit for a year, where the exchange rates came from and which currencies had none, which trials are about to start charging, which plans changed price, what renews in the next week, where the spending goes by type and by category and which categories the reader capped and whether those caps still hold, how the last twelve months of receipts compare month to month and which days they fell on, and whether the reminder scheduler is still running.',
      fields: {},
      async run(_args, ctx) {
        const settings = await loadSettings(ctx.env.DB, ctx.store.userId)
        const overview = await buildOverview(ctx.env, ctx.env.DB, ctx.store.userId, settings)
        return {
          totalCurrency: settings.baseCurrency,
          timezone: settings.timezone,
          monthly: overview.monthly,
          yearly: overview.yearly,
          // The ceiling is the reader's own number, and `limit: null` means they never set one — which is a
          // different answer from "not over budget". Leaving it out made the tool unable to say either.
          budget: overview.budget,
          // The year gets its own sentence because a monthly ceiling cannot answer a yearly question: an
          // annual plan blows through the month it charges in and is exactly on plan for the year.
          yearlyBudget: overview.yearlyBudget,
          // The categories the reader capped, each with its year so far — including the ones that have spent
          // nothing, which is the answer to "is the cap holding".
          categoryBudgets: overview.categoryBudgets,
          committedYearly: overview.committedYearly,
          // Every amount above was converted from something: which day the rates came from, whether that day
          // was published or merely our own approximation, and which currencies had no rate at all and so sit
          // in no total. Asked live without these, a model promised the rates were current the morning the
          // fetch had failed, and said nothing was pinned while the account carried a USD pin.
          rates: {
            base: overview.rates.base,
            source: overview.rates.source,
            takenAt: overview.rates.at === null ? null : new Date(overview.rates.at).toISOString(),
            pinned: settings.rateOverrides,
            unpriced: overview.rates.unpriced,
            basePriced: overview.rates.basePriced,
            note: [
              overview.rates.source === 'feed'
                ? 'Foreign amounts converted at the published daily rates.'
                : 'The rate feed could not be reached, so foreign amounts converted at the app\'s own built-in approximations, which can be a long way off.',
              Object.keys(settings.rateOverrides).length === 0
                ? 'No rate is pinned, so every foreign amount converted at the table above.'
                : 'A pinned currency converted at the reader\'s own number rather than the feed.',
              overview.rates.unpriced.length === 0
                ? ''
                : `${overview.rates.unpriced.join(', ')} had no rate to convert at, so their money is in none of the totals above. Say which, and offer to pin a rate for them with set_subscription_settings.`,
              overview.rates.basePriced
                ? ''
                : `The total currency ${overview.rates.base} has no rate either, so the totals above are really CNY while the setting names ${overview.rates.base}.`,
            ].filter(Boolean).join(' '),
          },
          trials: overview.trials,
          priceChanges: overview.priceChanges,
          active: overview.active,
          upcoming: overview.upcoming.slice(0, 8),
          // Eight of each, the same number the dashboard's own list and ring draw: a model asked "what does
          // the app show" must not be handed a shorter answer than the reader sees.
          byType: overview.byType.slice(0, 8),
          byCategory: overview.byCategory.slice(0, 8),
          months: overview.months,
          // Only the days that charged something, which for one person is a dozen or so rows rather than
          // 182 — the same picture the heat grid paints, for a reader who asks in words.
          daily: overview.daily,
          scheduler: overview.scheduler
            ? { status: overview.scheduler.status, at: overview.scheduler.startedAt, sent: overview.scheduler.sentCount, reason: overview.scheduler.reason }
            : { status: 'never', note: 'The reminder job has not run yet for this account.' },
        }
      },
    })
]
