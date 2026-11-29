import type { BlogPostStatus } from './model'

export function syncedBlogPostStatus(
  current: BlogPostStatus | undefined,
  published: boolean,
  scheduledAt: number | null,
  now: number,
  renderMatches: boolean,
): BlogPostStatus {
  if (current === 'withdrawn') return 'withdrawn'
  if (!published) return 'draft'
  if (scheduledAt !== null && scheduledAt > now) return 'scheduled'
  return current === 'published' || renderMatches ? 'published' : 'pending_snapshot'
}

export function rescheduledBlogPostStatus(
  current: BlogPostStatus,
  publishedAt: number | null,
  now: number,
  renderReady: boolean,
): BlogPostStatus {
  if (current !== 'published' && current !== 'scheduled') return current
  if (publishedAt === null) return current
  if (publishedAt > now) return 'scheduled'
  return renderReady ? 'published' : 'pending_snapshot'
}
