import { describe, expect, it } from 'vitest'
import {
  normalizeQuery,
  normalizeTagIds,
  YOUTUBE_MAX_QUERY_LENGTH,
  YOUTUBE_TAG_ID_RE,
  youtubeColor,
} from './validate'

const TAG_ID = '0000000000000000000000000a'

describe('YouTube shared validation', () => {
  it('uses one tag-id shape for references and deduplicates them', () => {
    expect(YOUTUBE_TAG_ID_RE.test(TAG_ID)).toBe(true)
    expect(normalizeTagIds([TAG_ID, TAG_ID])).toEqual([TAG_ID])
    expect(normalizeTagIds([TAG_ID.toUpperCase()])).toBeNull()
    expect(normalizeTagIds([TAG_ID.slice(1)])).toBeNull()
  })

  it('bounds normalized discover queries with the shared limit', () => {
    expect(normalizeQuery(`  ${'x'.repeat(YOUTUBE_MAX_QUERY_LENGTH + 10)}  `)).toHaveLength(YOUTUBE_MAX_QUERY_LENGTH)
    expect(normalizeQuery('a\u0000b\nc')).toBe('abc')
  })

  it('keeps palette colours and resolves legacy stored colour names', () => {
    expect(youtubeColor('#64748b')).toBe('#64748b')
    expect(youtubeColor('red')).toBe('#dc2626')
    expect(youtubeColor('emerald')).toBe('#059669')
    expect(youtubeColor('unknown')).toBe('#64748b')
  })
})
