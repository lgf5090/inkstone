import type { GithubRepo } from '@shared/development/github/types'
import { githubApi } from '../api'

export const STAR_SYNC_PAGE_SIZE = 100
export const STAR_SYNC_MAX_PAGES = 100
export const STAR_SYNC_CONCURRENCY = 4

export interface StarSyncResult {
  added: number
  failed: number
  scanned: number
  pages: number
  truncated: boolean
}

export type StarSyncPageLoader = (
  page: number,
  perPage: number,
) => Promise<{ items: GithubRepo[]; hasNext: boolean }>

async function mapWithConcurrency<T>(
  items: readonly T[],
  mapper: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0
  const workers = Array.from({ length: Math.min(STAR_SYNC_CONCURRENCY, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      await mapper(items[index]!)
    }
  })
  await Promise.all(workers)
}

export type StarSyncBatchSaver = (repos: GithubRepo[]) => Promise<{ saved: number; failed: number }>

export async function syncStarredRepositories(
  existingIds: ReadonlySet<string>,
  save: (repo: GithubRepo) => Promise<boolean>,
  loadPage: StarSyncPageLoader = (page, perPage) => githubApi.starred(page, perPage),
  saveBatch?: StarSyncBatchSaver,
): Promise<StarSyncResult> {
  const seen = new Set(existingIds)
  let added = 0
  let failed = 0
  let scanned = 0
  let pages = 0
  for (let page = 1; page <= STAR_SYNC_MAX_PAGES; page += 1) {
    const result = await loadPage(page, STAR_SYNC_PAGE_SIZE)
    pages = page
    const pending: GithubRepo[] = []
    for (const repo of result.items) {
      scanned += 1
      const id = String(repo.id)
      if (seen.has(id)) continue
      seen.add(id)
      pending.push(repo)
    }
    if (saveBatch && pending.length > 0) {
      try {
        const outcome = await saveBatch(pending)
        added += outcome.saved
        failed += outcome.failed
      } catch {
        failed += pending.length
      }
    } else {
      await mapWithConcurrency(pending, async (repo) => {
        try {
          if (await save(repo)) added += 1
          else failed += 1
        } catch {
          failed += 1
        }
      })
    }
    if (!result.hasNext || result.items.length === 0) {
      return { added, failed, scanned, pages, truncated: false }
    }
  }
  return { added, failed, scanned, pages, truncated: true }
}
