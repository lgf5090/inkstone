/**
 * The to-do app's HTTP surface.
 *
 * Static paths are registered before `/:id`, because Hono matches in registration order and `/lists`
 * would otherwise be read as the id of a task called "lists". Everything below `use` requires a
 * session, every mutating method spends the caller's write budget, and every query goes through the
 * store, which scopes by the account the session named — an id from another account is a 404 rather
 * than a 403, because a refusal that confirms an id exists is still a leak.
 *
 * Validation lives here rather than in the store: the store's job is the rules that must hold whatever
 * the caller sent, while "a title is required and at most 300 characters" is a property of the request.
 * The task list itself is shared with the assistant's tools, which call the same store methods.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { registerTodoOverviewRoutes } from './todo-routes-overview'
import { registerTodoManageRoutes } from './todo-routes-manage'
import { registerTodoDetailRoutes } from './todo-routes-detail'

import { spendTodoWriteBudget } from './todo-budget'
import { todoD1Budget } from './todo-d1-budget'

import { requireAuth } from '../middleware/auth'

/**
 * How many writes one account may land in a minute, shared by every mutating route in this file.
 *
 * The bucket is the isolate's own: `lib/rate-limit.ts` keeps it in memory, so a cold isolate starts
 * counting again and two warm isolates each hold a full budget. That makes this a brake on a runaway
 * client — a retry loop, a scripted burst — and not a defence against abuse spread across regions. The
 * D1-backed `lib/throttle.ts` would be that defence, at the price of a database write in front of every
 * checkbox, so it stays on the paths where an attempt is genuinely expensive.
 *
 * 60 is someone working fast: ticking tasks off, retitling, moving one between lists and creating a
 * couple, all within a minute of tapping, lands well under it. A client that cannot stay under it is not
 * a person. Reads are unmetered because the app reloads the list whenever it comes back to the
 * foreground, and a limit there would only break the reader's own view.
 */
export { WRITE_BUDGET_PER_MINUTE } from './todo-budget'

export const todoRoutes = new Hono<AppBindings>()

todoRoutes.use('*', requireAuth)
todoRoutes.use('*', todoD1Budget)

/**
 * Spends the caller's write budget before any mutation runs.
 *
 * Mounted after `requireAuth` so the caller is known by the time a bucket is picked, and it spends even
 * when the handler then rejects the body — a client hammering invalid writes is exactly what this is
 * for. Ordered before every route, so a task, a list, a tag and a step come off the same budget.
 */
todoRoutes.use('*', async (c, next) => {
  const method = c.req.method.toUpperCase()
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') spendTodoWriteBudget(c.get('userId'))
  await next()
})

/**
 * The window and granularity a request names, read and no further judged.
 *
 * `from` and `to` are calendar days in the account's zone, both inclusive; missing values mean the last
 * 30 days, with `to` measured from the day the request lands on. A day that does not exist (30 February)
 * or a range that runs backwards is a 400 rather than an empty answer, because the reader asked a
 * different question than the one an empty range would answer. The comparison is lexical, which is exact
 * for `YYYY-MM-DD` and needs no zone arithmetic.
 *
 * How long the window may be is not decided here: `statsRange` adds that on for the reads whose answer
 * grows with the window, and the worklog, which reads one row per account day at most, is bounded by the
 * `eachDay` ceiling inside its own module.
 */
export { MAX_STATS_RANGE_DAYS } from '../todos/stats'

/** Reads one of the statistics screens may spend in a minute. */
export { READ_BUDGET_PER_MINUTE } from './todo-budget'

registerTodoOverviewRoutes(todoRoutes)
registerTodoManageRoutes(todoRoutes)
registerTodoDetailRoutes(todoRoutes)
