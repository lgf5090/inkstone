import { GITHUB_PLATFORM_TOPICS, updateState } from '@shared/development/github/platforms'
import { GITHUB_DISCOVER_CATEGORIES } from '@shared/development/github/types'
import type {
  GithubDiscoverCategory,
  GithubDiscoverItem,
  GithubDiscoverQuery,
  GithubTrackedApp,
} from '@shared/development/github/types'

const DAY_MS = 24 * 60 * 60 * 1000
const UPDATED_DAYS: Record<Exclude<GithubDiscoverQuery['updated'], 'any'>, number> = { week: 7, month: 30, year: 365 }

export interface TrackedLookup {
  signature: string
  byRepoId: Map<string, GithubTrackedApp>
}

export interface GithubDiscoverIdentity {
  userId: string
  accountId: string | null
  accountUpdatedAt: number
}

export function createTrackedLookup(apps: readonly GithubTrackedApp[]): TrackedLookup {
  return {
    signature: JSON.stringify(apps.map((app) => [app.repoId, app.updatedAt, app.latestTag, app.installedTag, app.updateCheckEnabled, app.skippedTag])),
    byRepoId: new Map(apps.map((app) => [app.repoId, app])),
  }
}

function dayString(now: Date): string {
  return now.toISOString().slice(0, 10)
}

function daysAgo(now: Date, days: number): string {
  return dayString(new Date(now.getTime() - days * DAY_MS))
}

function topicQualifiers(query: GithubDiscoverQuery): string[] {
  const parts: string[] = []
  const platformTopic = GITHUB_PLATFORM_TOPICS[query.platform]
  if (platformTopic) parts.push(`topic:${platformTopic}`)
  if (query.topic) parts.push(`topic:${query.topic}`)
  const categoryTopic = GITHUB_DISCOVER_CATEGORIES.find((entry) => entry.value === query.category)?.queryTopic
  if (categoryTopic && !parts.includes(`topic:${categoryTopic}`)) parts.push(`topic:${categoryTopic}`)
  return parts
}

export function buildDiscoverQuery(
  query: GithubDiscoverQuery,
  now = new Date(),
): { q: string; sort: 'stars' | 'updated' | 'forks' | null; order: 'asc' | 'desc' } {
  const filters: string[] = []
  if (query.language.trim()) filters.push(`language:${query.language.trim()}`)
  if (query.updated !== 'any') filters.push(`pushed:>=${daysAgo(now, UPDATED_DAYS[query.updated])}`)
  if (query.query.trim()) {
    const parts = [`${query.query.trim()} in:name,description`, 'fork:false', 'archived:false', ...topicQualifiers(query), ...filters]
    return {
      q: parts.join(' '),
      sort: query.sort === 'best-match' ? null : query.sort,
      order: query.order,
    }
  }
  const parts: string[] = ['fork:false', 'archived:false']
  if (query.chart === 'trending') {
    parts.push('stars:>50', `pushed:>=${daysAgo(now, 30)}`)
  } else if (query.chart === 'releases') {
    parts.push('stars:>10', `pushed:>=${daysAgo(now, 14)}`)
  } else {
    parts.push('stars:>1000', `created:<=${daysAgo(now, 180)}`, `pushed:>=${daysAgo(now, 365)}`)
  }
  parts.push(...topicQualifiers(query), ...filters)
  return {
    q: parts.join(' '),
    sort: query.chart === 'releases' ? 'updated' : 'stars',
    order: 'desc',
  }
}

function categoryTopics(category: GithubDiscoverCategory): readonly string[] {
  const entry = GITHUB_DISCOVER_CATEGORIES.find((candidate) => candidate.value === category)
  return entry?.topics ?? []
}

export function matchesCategory(item: GithubDiscoverItem, category: GithubDiscoverCategory): boolean {
  if (category === 'all') return true
  const wanted = categoryTopics(category)
  if (wanted.length === 0) return true
  return item.repo.topics.some((topic) => wanted.includes(topic.toLowerCase()))
}

export function unqualifiedFilters(
  query: GithubDiscoverQuery,
  token: string | null,
): string[] {
  if (token) return []
  const filters: string[] = []
  if (query.platform !== 'all') filters.push('platform')
  if (query.chart === 'releases') filters.push('chart')
  if (query.category !== 'all') filters.push('category')
  if (query.installerOnly) filters.push('installerOnly')
  return filters
}

export function needsTrackedFilter(query: GithubDiscoverQuery): boolean {
  return query.tracked !== 'any' || query.updateStatus !== 'any'
}

export function needsQualification(query: GithubDiscoverQuery): boolean {
  return query.platform !== 'all'
    || query.chart === 'releases'
    || query.query.trim() !== ''
    || query.category !== 'all'
    || query.installerOnly
    || needsTrackedFilter(query)
}

export function keepsItem(item: GithubDiscoverItem, query: GithubDiscoverQuery, tracked?: TrackedLookup): boolean {
  if (!matchesCategory(item, query.category)) return false
  if (query.chart === 'releases' && !item.release) return false
  if ((query.query.trim() !== '' || query.category !== 'all' || query.installerOnly) && (!item.release || item.release.platforms.length === 0)) {
    return false
  }
  if (query.platform !== 'all' && !item.release?.recommendedAsset) return false
  if (query.tracked !== 'any' || query.updateStatus !== 'any') {
    const app = tracked?.byRepoId.get(String(item.repo.id))
    if (query.tracked === 'tracked' && !app) return false
    if (query.tracked === 'untracked' && app) return false
    if (query.updateStatus !== 'any') {
      if (!app) return false
      const state = updateState(app.latestTag, app.installedTag)
      const suppressed = !app.updateCheckEnabled || (app.skippedTag !== '' && app.skippedTag === app.latestTag)
      if (query.updateStatus === 'available' && (suppressed || state !== 'update-available')) return false
      if (query.updateStatus === 'latest' && state === 'update-available' && !suppressed) return false
    }
  }
  return true
}

export function sortedCandidates(items: readonly GithubDiscoverItem[], query: GithubDiscoverQuery): GithubDiscoverItem[] {
  return items.toSorted((left, right) => {
    const direction = query.order === 'asc' ? 1 : -1
    if (query.sort === 'updated') {
      return direction * left.repo.updatedAt.localeCompare(right.repo.updatedAt)
    }
    if (query.sort === 'forks') {
      return direction * (left.repo.forksCount - right.repo.forksCount)
    }
    return direction * (left.repo.stargazersCount - right.repo.stargazersCount)
  })
}