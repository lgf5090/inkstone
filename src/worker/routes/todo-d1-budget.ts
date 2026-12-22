import type { MiddlewareHandler } from 'hono'
import type { AppBindings } from '../env'
import { D1Budget } from '../lib/d1-budget'

/**
 * How many D1 round trips one to-do request may spend.
 *
 * D1 stops a Paid invocation at 1,000 queries. The to-do surface's heaviest doors — a batch, an
 * import slice — are sized to finish well below that; this ceiling sits under D1's own so a request
 * that would cross it gets a clear 429 before the statement that does not fit reaches the database.
 */
export const TODO_D1_MAX_QUERIES = 900

/** Largest serialized row set one to-do query may return. */
export const TODO_D1_MAX_RESULT_BYTES = 50_000_000

export const todoD1Budget: MiddlewareHandler<AppBindings> = async (c, next) => {
  c.env = {
    ...c.env,
    DB: new D1Budget(c.env.DB, {
      label: 'to-do',
      maxQueries: TODO_D1_MAX_QUERIES,
      maxResultBytes: TODO_D1_MAX_RESULT_BYTES,
    }).db,
  }
  await next()
}