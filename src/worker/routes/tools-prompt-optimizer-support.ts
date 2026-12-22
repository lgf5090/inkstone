/** Shared request helpers and rate budgets for Prompt Optimizer routes. */
import type { Context } from 'hono'
import type { z } from 'zod'
import type { PromptOptimizerSettings } from '@shared/tools/prompt-optimizer/types'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { createMinuteBudget } from '../lib/rate-limit'
import type { AiFailure } from '../tools/prompt-optimizer/ai'
import { assetDataUrl } from '../tools/prompt-optimizer/assets'
import { PromptOptimizerStore } from '../tools/prompt-optimizer/store'

export function getUserId(c: Context<AppBindings>): string {
  const user = c.get('user')
  const userId = user?.id || c.get('userId')
  if (!userId) throw ApiError.unauthenticated()
  return userId
}

export function getStore(c: Context<AppBindings>): PromptOptimizerStore {
  return new PromptOptimizerStore(c.env.DB, getUserId(c))
}

export async function parseBody<T>(c: Context<AppBindings>, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  const result = schema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw ApiError.badRequest(issue ? `${issue.path.join('.')}: ${issue.message}` : 'Validation failed')
  }
  return result.data
}

export const readBudget = createMinuteBudget(240, 'Too many Prompt Optimizer requests. Try again in a minute.')
export const writeBudget = createMinuteBudget(120, 'Too many Prompt Optimizer writes. Try again in a minute.')
export const aiBudget = createMinuteBudget(40, 'Too many model calls. Try again in a minute.')

export const settingsBudget = createMinuteBudget(120, 'Too many settings changes in one minute.')

export async function settings(c: Context<AppBindings>): Promise<PromptOptimizerSettings> {
  return getStore(c).getSettings()
}

export function mapAiError(error: unknown): never {
  if (error instanceof ApiError) throw error
  const failure = error as { kind?: AiFailure; message?: string }
  const message = failure.message || 'The model call failed'
  const status: 400 | 409 | 429 | 502 | 503 =
    failure.kind === 'no_model' ? 409 : failure.kind === 'quota' ? 429 : failure.kind === 'timeout' ? 503 : 502
  throw new ApiError(status, 'internal', message)
}

export function loader(c: Context<AppBindings>, store: PromptOptimizerStore) {
  return (id: string) => assetDataUrl({ env: c.env, store, userId: getUserId(c), id })
}
