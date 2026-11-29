import type { YouTubeComment } from './model'

export type YouTubeCommentSort = 'relevance' | 'date'

export interface YouTubeCommentPage {
  items: YouTubeComment[]
  total: number
  nextPageToken: string | null
  commentsDisabled: boolean
}

export interface FetchYouTubeCommentsOptions {
  pageToken?: string
  parentId?: string
  order?: YouTubeCommentSort
  signal?: AbortSignal
}
