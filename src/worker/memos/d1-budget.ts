import type { MiddlewareHandler } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { D1Budget } from '../lib/d1-budget'

export const MEMO_D1_MAX_QUERIES = 50
export const MEMO_D1_MAX_RESULT_BYTES = 50_000_000

export class MemoD1Budget extends D1Budget {
  constructor(
    inner: D1Database,
    maxQueries = MEMO_D1_MAX_QUERIES,
    maxResultBytes = MEMO_D1_MAX_RESULT_BYTES,
  ) {
    super(inner, {
      maxQueries,
      maxResultBytes,
      queryError: (max) => ApiError.badRequest(`This Memos request exceeds the ${max}-query D1 budget`),
      resultError: (max) => ApiError.tooLarge(`This Memos query exceeds the ${max}-byte D1 result budget`),
    })
  }
}

export const memoD1Budget: MiddlewareHandler<AppBindings> = async (c, next) => {
  c.env = { ...c.env, DB: new MemoD1Budget(c.env.DB).db }
  await next()
}