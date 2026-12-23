import { describe, expect, it } from 'vitest'
import { SORT_KEYS, TIME_RANGES } from '@shared/youtube/model'
import {
  defaultYouTubeUiPrefs,
  loadYouTubeUiPrefs,
  RANGE_LABELS,
  saveYouTubeUiPrefs,
  SORT_LABELS,
  YOUTUBE_MAX_EXPANDED_TAGS,
} from './prefs'

function memoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() { return entries.size },
    clear: () => entries.clear(),
    getItem: (key) => entries.get(key) ?? null,
    key: (index) => [...entries.keys()][index] ?? null,
    removeItem: (key) => { entries.delete(key) },
    setItem: (key, value) => { entries.set(key, value) },
  }
}

describe('YouTube UI preference constants', () => {
  it('labels every supported sort and range exactly once', () => {
    expect(Object.keys(SORT_LABELS)).toEqual(SORT_KEYS)
    expect(Object.keys(RANGE_LABELS)).toEqual(TIME_RANGES)
    expect(new Set(Object.values(SORT_LABELS)).size).toBe(SORT_KEYS.length)
    expect(new Set(Object.values(RANGE_LABELS)).size).toBe(TIME_RANGES.length)
  })

  it('caps expanded tags both when saving and when loading', () => {
    const storage = memoryStorage()
    const tags = Array.from({ length: YOUTUBE_MAX_EXPANDED_TAGS + 50 }, (_, index) => `tag-${index}`)
    saveYouTubeUiPrefs({ ...defaultYouTubeUiPrefs(), expandedTags: tags }, storage)

    const stored = JSON.parse(storage.getItem('inkstone.youtube.ui.v1')!) as { expandedTags: string[] }
    expect(stored.expandedTags).toEqual(tags.slice(0, YOUTUBE_MAX_EXPANDED_TAGS))
    expect(loadYouTubeUiPrefs(storage).expandedTags).toEqual(tags.slice(0, YOUTUBE_MAX_EXPANDED_TAGS))
  })

  it('returns independent defaults for each reset', () => {
    const first = defaultYouTubeUiPrefs()
    const second = defaultYouTubeUiPrefs()
    first.expandedSections.pop()
    first.expandedTags.push('tag')
    expect(second.expandedSections).toEqual(['channels', 'playlists'])
    expect(second.expandedTags).toEqual([])
  })
})
