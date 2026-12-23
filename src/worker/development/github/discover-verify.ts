import { GITHUB_DETAIL_TIMEOUT_MS } from '@shared/development/github/limits'
import { summarizeRelease } from '@shared/development/github/platforms'
import type { GithubDiscoverItem, GithubDiscoverQuery } from '@shared/development/github/types'
import { githubJson } from './github-http'
import { normalizeLatestStableRelease } from './github-repos'

export const VERIFY_CONCURRENCY = 8

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await mapper(items[index]!)
    }
  })
  await Promise.all(workers)
  return results
}

export async function verifyItem(
  item: GithubDiscoverItem,
  platform: GithubDiscoverQuery['platform'],
  token: string | null,
): Promise<{ item: GithubDiscoverItem; ok: boolean }> {
  const parsed = item.repo.fullName.split('/')
  if (parsed.length !== 2) return { item, ok: false }
  try {
    const { data } = await githubJson<unknown[]>(
      `/repos/${encodeURIComponent(parsed[0]!)}/${encodeURIComponent(parsed[1]!)}/releases?per_page=5`,
      { token, timeoutMs: GITHUB_DETAIL_TIMEOUT_MS },
    )
    const release = normalizeLatestStableRelease(Array.isArray(data) ? data : [])
    return { item: { ...item, release: release ? summarizeRelease(release, platform) : null }, ok: true }
  } catch (error) {
    console.warn('[inkstone] GitHub release verification failed for', item.repo.fullName, error)
    return { item, ok: false }
  }
}