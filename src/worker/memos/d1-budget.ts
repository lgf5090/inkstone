import type { MiddlewareHandler } from 'hono'
import type { AppBindings } from '../env'
import { D1Budget } from '../lib/d1-budget'

export const MEMO_D1_MAX_QUERIES = 50
export const MEMO_D1_MAX_RESULT_BYTES = 50_000_000

/**
 * Memos' share of the D1 query ceiling. Kept as its own class so the memos tests can hold the
 * defaults while the counting itself lives in `lib/d1-budget.ts` for every surface to use.
 */
export class MemoD1Budget extends D1Budget {
  constructor(inner: D1Database, maxQueries = MEMO_D1_MAX_QUERIES, maxResultBytes = MEMO_D1_MAX_RESULT_BYTES) {
    super(inner, { label: 'Memos', maxQueries, maxResultBytes, refusalStatus: 400 })
  }
}

export const memoD1Budget: MiddlewareHandler<AppBindings> = async (c, next) => {
  c.env = { ...c.env, DB: new MemoD1Budget(c.env.DB).db }
  await next()
}