import type {
  SavedYouTubeChannel,
  SavedYouTubePlaylist,
  SavedYouTubeVideo,
  YouTubeChannel,
  YouTubePlaylist,
  YouTubeTag,
  YouTubeVideo,
} from '@shared/youtube/model'
import { YOUTUBE_MAX_LIBRARY_VIDEOS } from '@shared/youtube/model'
import {
  isYoutubeColor,
  isYoutubeId,
  YOUTUBE_MAX_NOTES_LENGTH,
  YOUTUBE_MAX_TAGS_PER_VIDEO,
  YOUTUBE_MAX_TAG_NAME_LENGTH,
  YOUTUBE_MAX_THUMBNAIL_LENGTH,
  YOUTUBE_MAX_TITLE_LENGTH,
  YOUTUBE_TAG_ID_RE,
} from '@shared/youtube/validate'
import { ApiError } from '../lib/errors'
import { MAX_BATCH_STATEMENTS } from '../db/writes'
import {
  YOUTUBE_MAX_LIBRARY_CHANNELS,
  YOUTUBE_MAX_LIBRARY_PLAYLISTS,
  YOUTUBE_MAX_LIBRARY_TAGS,
} from './limits'

export const YOUTUBE_BACKUP_VERSION = 1 as const
const MAX_TAG_DEPTH = 32
const DESCRIPTION_MAX = 10_000
const DATE_MAX = 64
const DURATION_MAX = 32
const CATEGORY_MAX = 32
const UPSTREAM_TAGS_MAX = 100
const COUNT_MAX = Number.MAX_SAFE_INTEGER
const TIMESTAMP_MAX = 8_640_000_000_000_000

export interface YouTubeBackupDocument {
  app: 'inkstone'
  kind: 'youtube-library'
  version: typeof YOUTUBE_BACKUP_VERSION
  exportedAt: string
  tags: YouTubeTag[]
  videos: SavedYouTubeVideo[]
  channels: SavedYouTubeChannel[]
  playlists: SavedYouTubePlaylist[]
}

export interface YouTubeBackupSummary {
  tags: number
  videos: number
  channels: number
  playlists: number
  complete: boolean
}

interface TagRow {
  id: string
  name: string
  color: string
  parent_id: string | null
  sort_order: number
  pinned: number
  created_at: number
}

interface VideoRow {
  id: string
  title: string
  thumbnail_url: string
  channel_id: string
  channel_title: string
  data_json: string
  tag_ids: string
  pinned: number
  favorited: number
  notes: string
  created_at: number
  updated_at: number
}

interface ChannelRow {
  id: string
  data_json: string
  tag_ids: string
  pinned: number
  sort_order: number
  notes: string
  created_at: number
  updated_at: number
}

interface PlaylistRow {
  id: string
  data_json: string
  tag_ids: string
  pinned: number
  favorited: number
  sort_order: number
  notes: string
  created_at: number
  updated_at: number
}

export async function readBackupYouTube(db: D1Database, userId: string): Promise<string | null> {
  const [tags, videos, channels, playlists] = await Promise.all([
    db.prepare(
      `SELECT id, name, color, parent_id, sort_order, pinned, created_at
         FROM youtube_tags WHERE user_id = ?1 ORDER BY sort_order ASC, created_at ASC, id ASC`,
    ).bind(userId).all<TagRow>(),
    db.prepare(
      `SELECT id, title, thumbnail_url, channel_id, channel_title, data_json, tag_ids,
              pinned, favorited, notes, created_at, updated_at
         FROM youtube_videos WHERE user_id = ?1 ORDER BY updated_at DESC, id ASC`,
    ).bind(userId).all<VideoRow>(),
    db.prepare(
      `SELECT id, data_json, tag_ids, pinned, sort_order, notes, created_at, updated_at
         FROM youtube_channels WHERE user_id = ?1 ORDER BY sort_order ASC, updated_at DESC, id ASC`,
    ).bind(userId).all<ChannelRow>(),
    db.prepare(
      `SELECT id, data_json, tag_ids, pinned, favorited, sort_order, notes, created_at, updated_at
         FROM youtube_playlists WHERE user_id = ?1 ORDER BY sort_order ASC, updated_at DESC, id ASC`,
    ).bind(userId).all<PlaylistRow>(),
  ])
  if (!tags.results.length && !videos.results.length && !channels.results.length && !playlists.results.length) {
    return null
  }
  const candidate = {
    app: 'inkstone' as const,
    kind: 'youtube-library' as const,
    version: YOUTUBE_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    tags: tags.results.map((row) => ({
      id: row.id,
      name: row.name,
      color: row.color,
      parentId: row.parent_id,
      sortOrder: row.sort_order,
      pinned: row.pinned === 1,
      createdAt: row.created_at,
    })),
    videos: videos.results.map((row) => ({
      id: row.id,
      title: row.title,
      thumbnailUrl: row.thumbnail_url,
      channelId: row.channel_id,
      channelTitle: row.channel_title,
      data: parseStoredData(row.data_json),
      tagIds: parseStoredTagIds(row.tag_ids),
      pinned: row.pinned === 1,
      favorited: row.favorited === 1,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    channels: channels.results.map((row) => ({
      id: row.id,
      data: parseStoredData(row.data_json),
      tagIds: parseStoredTagIds(row.tag_ids),
      pinned: row.pinned === 1,
      sortOrder: row.sort_order,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    playlists: playlists.results.map((row) => ({
      id: row.id,
      data: parseStoredData(row.data_json),
      tagIds: parseStoredTagIds(row.tag_ids),
      pinned: row.pinned === 1,
      favorited: row.favorited === 1,
      sortOrder: row.sort_order,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  }
  const document = validateYouTubeBackup(candidate)
  return JSON.stringify(document)
}

export async function applyBackupYouTube(
  db: D1Database,
  userId: string,
  value: unknown,
): Promise<YouTubeBackupSummary> {
  const document = validateYouTubeBackup(value)
  const limits = [
    ['youtube_tags', YOUTUBE_MAX_LIBRARY_TAGS],
    ['youtube_videos', YOUTUBE_MAX_LIBRARY_VIDEOS],
    ['youtube_channels', YOUTUBE_MAX_LIBRARY_CHANNELS],
    ['youtube_playlists', YOUTUBE_MAX_LIBRARY_PLAYLISTS],
  ] as const
  for (const [table, maximum] of limits) {
    const ids = table === 'youtube_tags'
      ? document.tags.map((row) => row.id)
      : table === 'youtube_videos'
        ? document.videos.map((row) => row.id)
        : table === 'youtube_channels'
          ? document.channels.map((row) => row.id)
          : document.playlists.map((row) => row.id)
    const [count, existing] = await Promise.all([
      db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE user_id = ?1`).bind(userId).first<{ count: number }>(),
      db.prepare(
        `SELECT id FROM ${table} WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))`,
      ).bind(userId, JSON.stringify(ids)).all<{ id: string }>(),
    ])
    const existingIds = new Set(existing.results.map((row) => row.id))
    const added = ids.filter((id) => !existingIds.has(id)).length
    if (Number(count?.count ?? 0) + added > maximum) {
      throw ApiError.badRequest(`The YouTube backup exceeds the ${table} restore limit`)
    }
  }

  const rows = {
    tags: document.tags.map((tag) => ({
      id: tag.id,
      name: tag.name,
      color: tag.color,
      parentId: tag.parentId,
      sortOrder: tag.sortOrder,
      pinned: tag.pinned ? 1 : 0,
      createdAt: tag.createdAt,
    })),
    videos: document.videos.map((video) => ({
      id: video.id,
      title: video.title,
      thumbnailUrl: video.thumbnailUrl,
      channelId: video.channelId,
      channelTitle: video.channelTitle,
      dataJson: JSON.stringify(video.data),
      tagIds: video.tagIds,
      pinned: video.pinned ? 1 : 0,
      favorited: video.favorited ? 1 : 0,
      notes: video.notes,
      createdAt: video.createdAt,
      updatedAt: video.updatedAt,
    })),
    channels: document.channels.map((channel) => ({
      id: channel.id,
      dataJson: JSON.stringify(channel.data),
      tagIds: channel.tagIds,
      pinned: channel.pinned ? 1 : 0,
      sortOrder: channel.sortOrder,
      notes: channel.notes,
      createdAt: channel.createdAt,
      updatedAt: channel.updatedAt,
    })),
    playlists: document.playlists.map((playlist) => ({
      id: playlist.id,
      dataJson: JSON.stringify(playlist.data),
      tagIds: playlist.tagIds,
      pinned: playlist.pinned ? 1 : 0,
      favorited: playlist.favorited ? 1 : 0,
      sortOrder: playlist.sortOrder,
      notes: playlist.notes,
      createdAt: playlist.createdAt,
      updatedAt: playlist.updatedAt,
    })),
  }
  const statementGroups = [
    chunk(rows.tags, 100).map((chunk) => db.prepare(
      `INSERT OR IGNORE INTO youtube_tags
         (user_id, id, name, color, parent_id, sort_order, pinned, created_at)
       SELECT ?1, json_extract(value, '$.id'), json_extract(value, '$.name'),
              json_extract(value, '$.color'), json_extract(value, '$.parentId'),
              json_extract(value, '$.sortOrder'), json_extract(value, '$.pinned'),
              json_extract(value, '$.createdAt')
         FROM json_each(?2)`,
    ).bind(userId, JSON.stringify(chunk))),
    chunk(rows.videos, 16).map((chunk) => db.prepare(
      `INSERT OR IGNORE INTO youtube_videos
         (user_id, id, title, thumbnail_url, channel_id, channel_title, data_json, tag_ids,
          pinned, favorited, notes, created_at, updated_at)
       SELECT ?1, json_extract(value, '$.id'), json_extract(value, '$.title'),
              json_extract(value, '$.thumbnailUrl'), json_extract(value, '$.channelId'),
              json_extract(value, '$.channelTitle'), json_extract(value, '$.dataJson'),
              json_extract(value, '$.tagIds'), json_extract(value, '$.pinned'),
              json_extract(value, '$.favorited'), json_extract(value, '$.notes'),
              json_extract(value, '$.createdAt'), json_extract(value, '$.updatedAt')
         FROM json_each(?2)`,
    ).bind(userId, JSON.stringify(chunk))),
    chunk(rows.channels, 16).map((chunk) => db.prepare(
      `INSERT OR IGNORE INTO youtube_channels
         (user_id, id, data_json, tag_ids, pinned, sort_order, notes, created_at, updated_at)
       SELECT ?1, json_extract(value, '$.id'), json_extract(value, '$.dataJson'),
              json_extract(value, '$.tagIds'), json_extract(value, '$.pinned'),
              json_extract(value, '$.sortOrder'), json_extract(value, '$.notes'),
              json_extract(value, '$.createdAt'), json_extract(value, '$.updatedAt')
         FROM json_each(?2)`,
    ).bind(userId, JSON.stringify(chunk))),
    chunk(rows.playlists, 16).map((chunk) => db.prepare(
      `INSERT OR IGNORE INTO youtube_playlists
         (user_id, id, data_json, tag_ids, pinned, favorited, sort_order, notes, created_at, updated_at)
       SELECT ?1, json_extract(value, '$.id'), json_extract(value, '$.dataJson'),
              json_extract(value, '$.tagIds'), json_extract(value, '$.pinned'),
              json_extract(value, '$.favorited'), json_extract(value, '$.sortOrder'),
              json_extract(value, '$.notes'), json_extract(value, '$.createdAt'),
              json_extract(value, '$.updatedAt')
         FROM json_each(?2)`,
    ).bind(userId, JSON.stringify(chunk))),
  ]
  const summary: YouTubeBackupSummary = { tags: 0, videos: 0, channels: 0, playlists: 0, complete: true }
  const keys = ['tags', 'videos', 'channels', 'playlists'] as const
  const entries = statementGroups.flatMap((statements, groupIndex) => statements.map((statement) => ({
    key: keys[groupIndex]!,
    statement,
  })))
  for (let index = 0; index < entries.length; index += MAX_BATCH_STATEMENTS) {
    const batch = entries.slice(index, index + MAX_BATCH_STATEMENTS)
    let outcomes: D1Result[]
    try {
      outcomes = await db.batch(batch.map((entry) => entry.statement))
    } catch (error) {
      console.warn('[youtube] backup restore interrupted', error)
      return { ...summary, complete: false }
    }
    for (const [outcomeIndex, result] of outcomes.entries()) {
      summary[batch[outcomeIndex]!.key] += result.meta.changes ?? 0
    }
  }
  return summary
}

function chunk<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size))
  return chunks
}

function validateYouTubeBackup(value: unknown): YouTubeBackupDocument {
  if (!isRecord(value) || value.app !== 'inkstone' || value.kind !== 'youtube-library'
    || value.version !== YOUTUBE_BACKUP_VERSION || typeof value.exportedAt !== 'string'
    || !Number.isFinite(Date.parse(value.exportedAt))) {
    throw ApiError.badRequest('The YouTube backup has an unsupported shape')
  }
  const rawTags = records(value.tags, YOUTUBE_MAX_LIBRARY_TAGS, 'tags')
  const rawVideos = records(value.videos, YOUTUBE_MAX_LIBRARY_VIDEOS, 'videos')
  const rawChannels = records(value.channels, YOUTUBE_MAX_LIBRARY_CHANNELS, 'channels')
  const rawPlaylists = records(value.playlists, YOUTUBE_MAX_LIBRARY_PLAYLISTS, 'playlists')
  const tags = rawTags.map(parseTag)
  const tagIds = new Set(tags.map((tag) => tag.id))
  if (tagIds.size !== tags.length) throw ApiError.badRequest('The YouTube backup contains duplicate tags')
  const tagById = new Map(tags.map((tag) => [tag.id, tag]))
  for (const tag of tags) {
    if (tag.parentId && !tagIds.has(tag.parentId)) {
      throw ApiError.badRequest('The YouTube backup contains a missing parent tag')
    }
    const seen = new Set<string>([tag.id])
    let parentId = tag.parentId
    let depth = 0
    while (parentId) {
      if (seen.has(parentId) || ++depth > MAX_TAG_DEPTH) {
        throw ApiError.badRequest('The YouTube backup contains a cyclic or excessively deep tag hierarchy')
      }
      seen.add(parentId)
      parentId = tagById.get(parentId)?.parentId ?? null
    }
  }
  const parseTagIds = (raw: unknown): string[] => {
    if (!Array.isArray(raw) || raw.length > YOUTUBE_MAX_TAGS_PER_VIDEO
      || raw.some((id) => typeof id !== 'string' || !YOUTUBE_TAG_ID_RE.test(id) || !tagIds.has(id))
      || new Set(raw).size !== raw.length) {
      throw ApiError.badRequest('The YouTube backup contains invalid tag references')
    }
    return raw as string[]
  }
  const videos = rawVideos.map((raw) => parseVideo(raw, parseTagIds))
  const channels = rawChannels.map((raw) => parseChannel(raw, parseTagIds))
  const playlists = rawPlaylists.map((raw) => parsePlaylist(raw, parseTagIds))
  for (const [rows, label] of [[videos, 'videos'], [channels, 'channels'], [playlists, 'playlists']] as const) {
    if (new Set(rows.map((row) => row.id)).size !== rows.length) {
      throw ApiError.badRequest(`The YouTube backup contains duplicate ${label}`)
    }
  }
  return {
    app: 'inkstone',
    kind: 'youtube-library',
    version: YOUTUBE_BACKUP_VERSION,
    exportedAt: value.exportedAt,
    tags,
    videos,
    channels,
    playlists,
  }
}

function parseTag(value: unknown): YouTubeTag {
  const raw = record(value)
  const id = text(raw.id, 26, 'tag id')
  if (!YOUTUBE_TAG_ID_RE.test(id)) throw ApiError.badRequest('The YouTube backup contains an invalid tag id')
  const name = text(raw.name, YOUTUBE_MAX_TAG_NAME_LENGTH, 'tag name')
  if (!name.trim()) throw ApiError.badRequest('The YouTube backup contains an empty tag name')
  const color = text(raw.color, 32, 'tag color')
  if (!isYoutubeColor(color)) throw ApiError.badRequest('The YouTube backup contains an invalid tag color')
  const parentId = raw.parentId === null ? null : text(raw.parentId, 26, 'parent tag id')
  if (parentId !== null && !YOUTUBE_TAG_ID_RE.test(parentId)) {
    throw ApiError.badRequest('The YouTube backup contains an invalid parent tag id')
  }
  return {
    id,
    name,
    color,
    parentId,
    sortOrder: integer(raw.sortOrder, -1_000_000_000, 1_000_000_000, 'tag sort order'),
    pinned: boolean(raw.pinned, 'tag pinned'),
    createdAt: timestamp(raw.createdAt, 'tag created at'),
  }
}

function parseVideo(value: unknown, tagIds: (value: unknown) => string[]): SavedYouTubeVideo {
  const raw = record(value)
  const id = youtubeId(raw.id)
  const data = parseVideoData(raw.data, id)
  return {
    id,
    title: text(raw.title, YOUTUBE_MAX_TITLE_LENGTH, 'video title'),
    thumbnailUrl: text(raw.thumbnailUrl, YOUTUBE_MAX_THUMBNAIL_LENGTH, 'video thumbnail'),
    channelId: text(raw.channelId, 64, 'video channel id'),
    channelTitle: text(raw.channelTitle, YOUTUBE_MAX_TITLE_LENGTH, 'video channel title'),
    data,
    tagIds: tagIds(raw.tagIds),
    pinned: boolean(raw.pinned, 'video pinned'),
    favorited: boolean(raw.favorited, 'video favorited'),
    notes: text(raw.notes, YOUTUBE_MAX_NOTES_LENGTH, 'video notes'),
    createdAt: timestamp(raw.createdAt, 'video created at'),
    updatedAt: timestamp(raw.updatedAt, 'video updated at'),
  }
}

function parseVideoData(value: unknown, id: string): YouTubeVideo {
  const raw = record(value)
  if (raw.id !== id) throw ApiError.badRequest('The YouTube backup contains mismatched video data')
  const tags = stringArray(raw.tags, UPSTREAM_TAGS_MAX, 200, 'video tags')
  const liveBroadcastContent = raw.liveBroadcastContent
  if (liveBroadcastContent !== undefined && liveBroadcastContent !== 'none'
    && liveBroadcastContent !== 'live' && liveBroadcastContent !== 'upcoming') {
    throw ApiError.badRequest('The YouTube backup contains an invalid live broadcast state')
  }
  return {
    id,
    title: text(raw.title, YOUTUBE_MAX_TITLE_LENGTH, 'video data title'),
    description: text(raw.description, DESCRIPTION_MAX, 'video description'),
    publishedAt: text(raw.publishedAt, DATE_MAX, 'video published at'),
    channelId: text(raw.channelId, 64, 'video data channel id'),
    channelTitle: text(raw.channelTitle, YOUTUBE_MAX_TITLE_LENGTH, 'video data channel title'),
    thumbnailUrl: text(raw.thumbnailUrl, YOUTUBE_MAX_THUMBNAIL_LENGTH, 'video data thumbnail'),
    thumbnailHighUrl: text(raw.thumbnailHighUrl, YOUTUBE_MAX_THUMBNAIL_LENGTH, 'video data high thumbnail'),
    duration: text(raw.duration, DURATION_MAX, 'video duration'),
    viewCount: count(raw.viewCount, 'video view count'),
    likeCount: count(raw.likeCount, 'video like count'),
    commentCount: count(raw.commentCount, 'video comment count'),
    tags,
    categoryId: text(raw.categoryId, CATEGORY_MAX, 'video category'),
    isLive: boolean(raw.isLive, 'video live state'),
    ...(liveBroadcastContent ? { liveBroadcastContent } : {}),
  }
}

function parseChannel(value: unknown, tagIds: (value: unknown) => string[]): SavedYouTubeChannel {
  const raw = record(value)
  const id = youtubeId(raw.id)
  const dataRaw = record(raw.data)
  if (dataRaw.id !== id) throw ApiError.badRequest('The YouTube backup contains mismatched channel data')
  const data: YouTubeChannel = {
    id,
    title: text(dataRaw.title, YOUTUBE_MAX_TITLE_LENGTH, 'channel title'),
    description: text(dataRaw.description, DESCRIPTION_MAX, 'channel description'),
    customUrl: dataRaw.customUrl === null ? null : text(dataRaw.customUrl, YOUTUBE_MAX_THUMBNAIL_LENGTH, 'channel custom URL'),
    thumbnailUrl: text(dataRaw.thumbnailUrl, YOUTUBE_MAX_THUMBNAIL_LENGTH, 'channel thumbnail'),
    subscriberCount: integer(dataRaw.subscriberCount, -1, COUNT_MAX, 'channel subscriber count'),
    videoCount: count(dataRaw.videoCount, 'channel video count'),
    uploadsPlaylistId: text(dataRaw.uploadsPlaylistId, 64, 'channel uploads playlist'),
    publishedAt: text(dataRaw.publishedAt, DATE_MAX, 'channel published at'),
  }
  return {
    id,
    data,
    tagIds: tagIds(raw.tagIds),
    pinned: boolean(raw.pinned, 'channel pinned'),
    sortOrder: integer(raw.sortOrder, -1_000_000_000, 1_000_000_000, 'channel sort order'),
    notes: text(raw.notes, YOUTUBE_MAX_NOTES_LENGTH, 'channel notes'),
    createdAt: timestamp(raw.createdAt, 'channel created at'),
    updatedAt: timestamp(raw.updatedAt, 'channel updated at'),
  }
}

function parsePlaylist(value: unknown, tagIds: (value: unknown) => string[]): SavedYouTubePlaylist {
  const raw = record(value)
  const id = youtubeId(raw.id)
  const dataRaw = record(raw.data)
  if (dataRaw.id !== id) throw ApiError.badRequest('The YouTube backup contains mismatched playlist data')
  const data: YouTubePlaylist = {
    id,
    title: text(dataRaw.title, YOUTUBE_MAX_TITLE_LENGTH, 'playlist title'),
    description: text(dataRaw.description, DESCRIPTION_MAX, 'playlist description'),
    channelId: text(dataRaw.channelId, 64, 'playlist channel id'),
    channelTitle: text(dataRaw.channelTitle, YOUTUBE_MAX_TITLE_LENGTH, 'playlist channel title'),
    thumbnailUrl: text(dataRaw.thumbnailUrl, YOUTUBE_MAX_THUMBNAIL_LENGTH, 'playlist thumbnail'),
    itemCount: count(dataRaw.itemCount, 'playlist item count'),
    publishedAt: text(dataRaw.publishedAt, DATE_MAX, 'playlist published at'),
  }
  return {
    id,
    data,
    tagIds: tagIds(raw.tagIds),
    pinned: boolean(raw.pinned, 'playlist pinned'),
    favorited: boolean(raw.favorited, 'playlist favorited'),
    sortOrder: integer(raw.sortOrder, -1_000_000_000, 1_000_000_000, 'playlist sort order'),
    notes: text(raw.notes, YOUTUBE_MAX_NOTES_LENGTH, 'playlist notes'),
    createdAt: timestamp(raw.createdAt, 'playlist created at'),
    updatedAt: timestamp(raw.updatedAt, 'playlist updated at'),
  }
}

function parseStoredData(value: string): unknown {
  try {
    return JSON.parse(value) as unknown
  } catch {
    throw ApiError.badRequest('The YouTube library contains invalid snapshot JSON')
  }
}

function parseStoredTagIds(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    if (!Array.isArray(parsed)) throw new Error('not an array')
    return parsed as string[]
  } catch {
    throw ApiError.badRequest('The YouTube library contains invalid tag JSON')
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw ApiError.badRequest('The YouTube backup contains an invalid row')
  return value
}

function records(value: unknown, maximum: number, field: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length > maximum) {
    throw ApiError.badRequest(`The YouTube backup contains an invalid ${field} list`)
  }
  return value.map(record)
}

function text(value: unknown, maximum: number, field: string): string {
  if (typeof value !== 'string' || value.length > maximum) {
    throw ApiError.badRequest(`The YouTube backup contains an invalid ${field}`)
  }
  return value
}

function youtubeId(value: unknown): string {
  const id = text(value, 64, 'YouTube id')
  if (!isYoutubeId(id)) throw ApiError.badRequest('The YouTube backup contains an invalid YouTube id')
  return id
}

function stringArray(value: unknown, maximum: number, itemMaximum: number, field: string): string[] {
  if (!Array.isArray(value) || value.length > maximum) {
    throw ApiError.badRequest(`The YouTube backup contains an invalid ${field}`)
  }
  return value.map((entry) => text(entry, itemMaximum, field))
}

function boolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw ApiError.badRequest(`The YouTube backup contains an invalid ${field}`)
  return value
}

function integer(value: unknown, minimum: number, maximum: number, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw ApiError.badRequest(`The YouTube backup contains an invalid ${field}`)
  }
  return value
}

function count(value: unknown, field: string): number {
  return integer(value, 0, COUNT_MAX, field)
}

function timestamp(value: unknown, field: string): number {
  return integer(value, 0, TIMESTAMP_MAX, field)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
