import type { MiddlewareHandler } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { D1Budget } from '../lib/d1-budget'

export const PROJECT_D1_MAX_QUERIES = 800
export const PROJECT_D1_MAX_RESULT_BYTES = 30_000_000

export const projectD1Budget: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (/^\/api\/project\/export$/.test(c.req.path)) {
    await next()
    return
  }
  const budget = new D1Budget(c.env.DB, {
    maxQueries: PROJECT_D1_MAX_QUERIES,
    maxResultBytes: PROJECT_D1_MAX_RESULT_BYTES,
    queryError: (max) => {
      console.warn('[inkstone] project request exceeded the D1 query budget:', c.req.method, c.req.path, max)
      return new ApiError(429, 'project_query_budget', `This project request exceeds its ${max}-query database budget`)
    },
    resultError: (max) => {
      console.warn('[inkstone] project query exceeded the D1 result budget:', c.req.method, c.req.path, max)
      return ApiError.tooLarge(`This project query exceeds the ${max}-byte database result budget`)
    },
  })
  c.env = { ...c.env, DB: budget.db }
  await next()
}