/** Shared pure helpers for the YouTube client store. */
import type { YouTubeLibrary } from '@shared/youtube/model'

export function normalizeLibrary(value: YouTubeLibrary): YouTubeLibrary {
  return {
    tags: Array.isArray(value.tags) ? value.tags : [],
    videos: Array.isArray(value.videos) ? value.videos : [],
    channels: Array.isArray(value.channels) ? value.channels : [],
    playlists: Array.isArray(value.playlists) ? value.playlists : [],
    truncated: Boolean(value.truncated),
  }
}

export function upsert<T>(list: T[], item: T, key: (value: T) => string): T[] {
  const id = key(item)
  const index = list.findIndex((entry) => key(entry) === id)
  if (index < 0) return [...list, item]
  const next = list.slice()
  next[index] = item
  return next
}

export function restoreItem<T>(list: T[], id: string, previous: T | null, key: (value: T) => string): T[] {
  if (previous) return upsert(list, previous, key)
  return list.filter((entry) => key(entry) !== id)
}
