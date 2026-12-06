/** The browser-rendering door. */
import type { CloudflareAccount, CloudflareQuotaResponse } from '@shared/cloudflare/model'
import { cfRequest } from './client'

export const RENDER_MODES = [
  'screenshot', 'content', 'markdown', 'pdf', 'links',
  'json', 'scrape', 'snapshot', 'accessibility-tree', 'crawl',
] as const
export type RenderMode = typeof RENDER_MODES[number]

export const RENDER_BROWSERS = ['chrome', 'kitesurf'] as const
export type RenderBrowser = typeof RENDER_BROWSERS[number]

export interface RenderResult {
  mode: RenderMode
  duration: number
  browserMsUsed: number
  screenshot?: string
  pdf?: string
  html?: string
  markdown?: string
  links?: unknown
  json?: unknown
  scrape?: unknown
  snapshot?: unknown
  accessibilityTree?: unknown
  jobId?: string
  accountId?: string
}

export interface RenderInput {
  url: string
  mode: RenderMode
  browser: RenderBrowser
  accountId?: string
  prompt?: string
  schema?: Record<string, unknown>
  selectors?: string[]
  formats?: string[]
  limit?: number
  depth?: number
}

export const browserRenderApi = {
  render: (input: RenderInput) =>
    cfRequest<RenderResult>('/browser-render', { method: 'POST', body: input, timeoutMs: 300_000 }),
  crawlStatus: (jobId: string, accountId: string) =>
    cfRequest<{ result: unknown }>(
      `/browser-render/crawl/${encodeURIComponent(jobId)}?accountId=${encodeURIComponent(accountId)}`,
      { timeoutMs: 60_000 },
    ),
  accounts: () => cfRequest<{ accounts: CloudflareAccount[]; total: number }>('/accounts?pageSize=100'),
  quota: () => cfRequest<CloudflareQuotaResponse>('/quota'),
}

export function renderModeLabelKey(mode: RenderMode) {
  switch (mode) {
    case 'screenshot': return 'cloudflare.browser_render.screenshot' as const
    case 'content': return 'cloudflare.browser_render.html' as const
    case 'markdown': return 'cloudflare.browser_render.markdown' as const
    case 'pdf': return 'cloudflare.browser_render.pdf' as const
    case 'links': return 'cloudflare.browser_render.link_extract' as const
    case 'json': return 'cloudflare.browser_render.json_extract' as const
    case 'scrape': return 'cloudflare.browser_render.scrape' as const
    case 'snapshot': return 'cloudflare.browser_render.snapshot' as const
    case 'accessibility-tree': return 'cloudflare.browser_render.accessibility_tree' as const
    case 'crawl': return 'cloudflare.browser_render.crawl' as const
  }
}
