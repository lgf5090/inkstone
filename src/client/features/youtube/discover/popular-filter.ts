import {
  rangeCutoff,
  type SortKey,
  type TimeRange,
  type YouTubeVideo,
} from '@shared/youtube/model'

/** Whether a video matches a lowercased, trimmed keyword over its title, channel and description. */
export function matchesVideoQuery(video: YouTubeVideo, needle: string): boolean {
  if (!needle) return true
  return `${video.title}\n${video.channelTitle}\n${video.description}`.toLowerCase().includes(needle)
}

export function filterPopular(
  videos: readonly YouTubeVideo[],
  range: TimeRange,
  sort: SortKey,
  now: number = Date.now(),
): YouTubeVideo[] {
  const cutoff = rangeCutoff(range, now)
  const inRange = videos.filter((video) => {
    const published = Date.parse(video.publishedAt)
    if (!Number.isFinite(published)) return false
    return cutoff === null || published >= cutoff
  })
  if (sort === 'relevance') return inRange
  return inRange.toSorted((left, right) => {
    if (sort === 'viewCount') return right.viewCount - left.viewCount
    if (sort === 'rating') return right.likeCount - left.likeCount
    return Date.parse(right.publishedAt) - Date.parse(left.publishedAt)
  })
}
