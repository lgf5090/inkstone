/**
 * Today's usage, read from Cloudflare's analytics rather than guessed from request counts.
 *
 * Workers and Pages Functions are two separate datasets, so each is queried on its own: one failing
 * must not zero the other. A failed Workers query answers `null` ("no number") rather than zero, so a
 * stale stored counter is kept instead of being overwritten by a fake zero; the single exception is
 * the Pages dataset, which degrades to `pages: null` because the Workers number is still valid. The
 * AI query still throws — the AI tab has somewhere to show the failure.
 */
import type { CloudflareAuth } from './cf-api'
import { cfGraphQL } from './cf-api'

export interface WorkersUsage {
  /** Workers requests plus Pages Functions requests: what the shared 100k daily allowance counts. */
  requests: number
  workers: number
  /** Null when the Pages Functions dataset could not be read; `requests` then covers Workers only. */
  pages: number | null
  errors: number
  subrequests: number
  cpuTimeMs: number
}

export interface AiUsage {
  totalNeurons: number
  models: Array<{ modelId: string; neurons: number; requests: number }>
}

interface WorkersRecord {
  sum?: { requests?: number; errors?: number; subrequests?: number; cpuTimeUs?: number }
}

interface PagesRecord {
  sum?: { requests?: number; errors?: number }
}

const WORKERS_USAGE_QUERY = `query CfWorkersUsage($accountTag: string!, $datetimeStart: Time!, $datetimeEnd: Time!) {
  viewer {
    accounts(filter: {accountTag: $accountTag}) {
      workersInvocationsAdaptive(
        filter: { datetime_geq: $datetimeStart, datetime_leq: $datetimeEnd }
        limit: 10000
      ) { sum { requests errors subrequests cpuTimeUs } }
    }
  }
}`

const PAGES_USAGE_QUERY = `query CfPagesUsage($accountTag: string!, $todayDate: Date!) {
  viewer {
    accounts(filter: {accountTag: $accountTag}) {
      pagesFunctionsInvocationsAdaptiveGroups(filter: { date: $todayDate }, limit: 1) { sum { requests errors } }
    }
  }
}`

export function utcDayStart(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString()
}

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10)
}

export async function getWorkersUsageToday(
  auth: CloudflareAuth,
  cfAccountId: string | null,
  now = new Date(),
): Promise<WorkersUsage | null> {
  if (!cfAccountId) return { requests: 0, workers: 0, pages: 0, errors: 0, subrequests: 0, cpuTimeMs: 0 }
  const [workersResult, pagesResult] = await Promise.allSettled([
    cfGraphQL<{ viewer?: { accounts?: Array<{ workersInvocationsAdaptive?: WorkersRecord[] }> } }>(
      auth,
      WORKERS_USAGE_QUERY,
      { accountTag: cfAccountId, datetimeStart: utcDayStart(now), datetimeEnd: now.toISOString() },
    ),
    cfGraphQL<{ viewer?: { accounts?: Array<{ pagesFunctionsInvocationsAdaptiveGroups?: PagesRecord[] }> } }>(
      auth,
      PAGES_USAGE_QUERY,
      { accountTag: cfAccountId, todayDate: utcDay(now) },
    ),
  ])
  if (workersResult.status === 'rejected') {
    console.warn('[inkstone] Workers usage query failed:', (workersResult.reason as Error)?.message)
    return null
  }
  let workers = 0
  let errors = 0
  let subrequests = 0
  let cpuUs = 0
  for (const record of workersResult.value.viewer?.accounts?.[0]?.workersInvocationsAdaptive ?? []) {
    workers += record.sum?.requests ?? 0
    errors += record.sum?.errors ?? 0
    subrequests += record.sum?.subrequests ?? 0
    cpuUs += record.sum?.cpuTimeUs ?? 0
  }
  let pages: number | null = 0
  if (pagesResult.status === 'fulfilled') {
    let pageRequests = 0
    for (const record of pagesResult.value.viewer?.accounts?.[0]?.pagesFunctionsInvocationsAdaptiveGroups ?? []) {
      pageRequests += record.sum?.requests ?? 0
      errors += record.sum?.errors ?? 0
    }
    pages = pageRequests
  } else {
    console.warn('[inkstone] Pages Functions usage query failed:', (pagesResult.reason as Error)?.message)
    pages = null
  }
  return {
    requests: workers + (pages ?? 0),
    workers,
    pages,
    errors,
    subrequests,
    cpuTimeMs: Math.round(cpuUs / 1000),
  }
}

export async function getAiUsageToday(auth: CloudflareAuth, cfAccountId: string | null): Promise<AiUsage> {
  if (!cfAccountId) throw new Error('The account has no Cloudflare account id')
  const now = new Date()
  const data = await cfGraphQL<{
    viewer?: {
      accounts?: Array<{
        total?: Array<{ sum?: { totalNeurons?: number } }>
        byModel?: Array<{ count?: number; sum?: { totalNeurons?: number }; dimensions?: { modelId?: string } }>
      }>
    }
  }>(
    auth,
    `query CfAiUsage($accountTag: string!, $start: Time!, $end: Time!) {
      viewer { accounts(filter: {accountTag: $accountTag}) {
        total: aiInferenceAdaptiveGroups(filter: { datetime_geq: $start, datetime_leq: $end }, limit: 1) {
          sum { totalNeurons }
        }
        byModel: aiInferenceAdaptiveGroups(
          filter: { datetime_geq: $start, datetime_leq: $end }
          limit: 100
          orderBy: [sum_totalNeurons_DESC]
        ) {
          count
          sum { totalNeurons }
          dimensions { modelId }
        }
      } }
    }`,
    { accountTag: cfAccountId, start: utcDayStart(now), end: now.toISOString() },
  )
  const account = data.viewer?.accounts?.[0]
  const totalNeurons = account?.total?.[0]?.sum?.totalNeurons ?? 0
  const models = (account?.byModel ?? [])
    .filter((row) => row.dimensions?.modelId)
    .map((row) => ({
      modelId: row.dimensions?.modelId as string,
      neurons: row.sum?.totalNeurons ?? 0,
      requests: row.count ?? 0,
    }))
  // The total is left unrounded: the model rows below are not rounded either, and a share taken
  // against a rounded whole can exceed 100%.
  return { totalNeurons, models }
}
