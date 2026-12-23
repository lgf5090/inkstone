import type { GithubRepo } from '@shared/development/github/types'

export type RepoHealthLevel = 'healthy' | 'watch' | 'stale'

export interface RepoHealth {
  score: number
  level: RepoHealthLevel
}

const DAY_MS = 86_400_000

const HEALTH_LEVELS: readonly RepoHealthLevel[] = ['healthy', 'watch', 'stale']

export function isRepoHealthLevel(value: unknown): value is RepoHealthLevel {
  return typeof value === 'string' && (HEALTH_LEVELS as readonly string[]).includes(value)
}

export function computeRepoHealth(repo: GithubRepo, now = Date.now()): RepoHealth {
  if (repo.isArchived) return { score: 0, level: 'stale' }
  let score = 0
  const updatedAt = Date.parse(repo.updatedAt)
  const days = Number.isFinite(updatedAt) ? Math.floor(Math.max(0, now - updatedAt) / DAY_MS) : 9999
  if (days <= 30) score += 30
  else if (days <= 90) score += 20
  else if (days <= 180) score += 10
  else if (days <= 365) score += 5
  if (repo.stargazersCount >= 5000) score += 25
  else if (repo.stargazersCount >= 500) score += 20
  else if (repo.stargazersCount >= 100) score += 15
  else if (repo.stargazersCount >= 10) score += 10
  else if (repo.stargazersCount >= 1) score += 5
  if (repo.forksCount >= 500) score += 15
  else if (repo.forksCount >= 50) score += 10
  else if (repo.forksCount >= 5) score += 5
  if (repo.license) score += 10
  if (repo.stargazersCount > 0 && repo.openIssuesCount > repo.stargazersCount * 2) score -= 10
  else if (repo.openIssuesCount <= repo.stargazersCount * 0.25) score += 10
  score = Math.max(0, Math.min(100, score))
  const level: RepoHealthLevel = score >= 65 ? 'healthy' : score >= 35 ? 'watch' : 'stale'
  return { score, level }
}