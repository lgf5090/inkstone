/**
 * One per-account and per-source budget for every path that makes the worker call the music provider.
 *
 * Discovery, lyrics, account status, online playback and download slices each build a provider and
 * spend an upstream request; keeping the counter beside the provider factory is what stops a client
 * from bypassing discovery's old route-local limit through one of the other doors.
 *
 * Non-Netease providers issue HTTP through `http.ts` rather than calling a Netease-style hook, so a
 * factory-built provider runs its methods inside an AsyncLocalStorage budget context. `http.ts`
 * spends that context once per logical upstream read (manual 302 hops stay under the existing
 * four-hop cap and per-hop SSRF guard rather than multiplying the logical charge). The isolate-local
 * sliding window is the first brake; when an `env` with the shared limiter binding is present, the
 * same spend also charges the deployment-wide Durable Object counter.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Env } from '../../env'
import { createMinuteBudget } from '../../lib/rate-limit'
import { spendCrossIsolateBudget } from '../../lib/cross-isolate-limiter'
import type { MusicProvider } from './types'

export const PROVIDER_READ_BUDGET = 120
export const PROVIDER_READ_MESSAGE = 'Too many music requests. Try again in a minute.'

export const spendProviderRead = createMinuteBudget(PROVIDER_READ_BUDGET, PROVIDER_READ_MESSAGE)

export interface ProviderBudgetContext {
  userId: string
  source: string
  env?: Env
}

const scopedReadBudget = createMinuteBudget(PROVIDER_READ_BUDGET, PROVIDER_READ_MESSAGE)
const budgetContextStorage = new AsyncLocalStorage<ProviderBudgetContext>()

export function currentProviderBudget(): ProviderBudgetContext | undefined {
  return budgetContextStorage.getStore()
}

export async function spendScopedProviderBudget(context: ProviderBudgetContext): Promise<void> {
  scopedReadBudget(`${context.userId}:${context.source}`)
  if (context.env) {
    await spendCrossIsolateBudget(
      context.env,
      `music:provider-read:${context.source}:${context.userId}`,
      PROVIDER_READ_BUDGET,
      PROVIDER_READ_MESSAGE,
    )
  }
}

/** Wrap provider methods so every internal HTTP helper call inherits this caller's budget identity. */
export function withProviderBudgetContext(provider: MusicProvider, context: ProviderBudgetContext): MusicProvider {
  return new Proxy(provider, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) => budgetContextStorage.run(context, () => Reflect.apply(value, target, args))
    },
  })
}
