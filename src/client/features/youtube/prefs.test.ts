import { describe, expect, it } from 'vitest'
import { SORT_KEYS, TIME_RANGES } from '@shared/youtube/model'
import { defaultYouTubeUiPrefs, RANGE_LABELS, SORT_LABELS } from './prefs'

describe('YouTube UI preference constants', () => {
  it('labels every supported sort and range exactly once', () => {
    expect(Object.keys(SORT_LABELS)).toEqual(SORT_KEYS)
    expect(Object.keys(RANGE_LABELS)).toEqual(TIME_RANGES)
    expect(new Set(Object.values(SORT_LABELS)).size).toBe(SORT_KEYS.length)
    expect(new Set(Object.values(RANGE_LABELS)).size).toBe(TIME_RANGES.length)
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
