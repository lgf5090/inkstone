import { z } from 'zod'
import {
  YOUTUBE_MAX_THUMBNAIL_LENGTH,
  YOUTUBE_MAX_TITLE_LENGTH,
} from './validate'

const id = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/)
const shortText = z.string().max(64)
const title = z.string().max(YOUTUBE_MAX_TITLE_LENGTH)
const thumbnail = z.string().max(YOUTUBE_MAX_THUMBNAIL_LENGTH)
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const timestamp = z.string().max(64)

export const youtubeVideoSnapshotSchema = z.object({
  id,
  title,
  description: z.string().max(10_000),
  publishedAt: timestamp,
  channelId: shortText,
  channelTitle: title,
  thumbnailUrl: thumbnail,
  thumbnailHighUrl: thumbnail,
  duration: z.string().max(32),
  viewCount: count,
  likeCount: count,
  commentCount: count,
  tags: z.array(z.string().max(200)).max(100),
  categoryId: z.string().max(32),
  isLive: z.boolean(),
  liveBroadcastContent: z.enum(['none', 'live', 'upcoming']).optional(),
}).passthrough()

export const youtubeChannelSnapshotSchema = z.object({
  id,
  title,
  description: z.string().max(10_000),
  customUrl: z.string().max(YOUTUBE_MAX_THUMBNAIL_LENGTH).nullable(),
  thumbnailUrl: thumbnail,
  subscriberCount: z.number().int().min(-1).max(Number.MAX_SAFE_INTEGER),
  videoCount: count,
  uploadsPlaylistId: shortText,
  publishedAt: timestamp,
}).passthrough()

export const youtubePlaylistSnapshotSchema = z.object({
  id,
  title,
  description: z.string().max(10_000),
  channelId: shortText,
  channelTitle: title,
  thumbnailUrl: thumbnail,
  itemCount: count,
  publishedAt: timestamp,
}).passthrough()
