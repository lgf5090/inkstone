import { describe, expect, it } from 'vitest'
import { rescheduledBlogPostStatus, syncedBlogPostStatus } from './state'

describe('blog post state transitions', () => {
  it('keeps withdrawn posts withdrawn during note sync', () => {
    expect(syncedBlogPostStatus('withdrawn', true, null, 100, true)).toBe('withdrawn')
  })

  it('does not revive drafts when only the date changes', () => {
    expect(rescheduledBlogPostStatus('draft', 200, 100, true)).toBe('draft')
    expect(rescheduledBlogPostStatus('withdrawn', 200, 100, true)).toBe('withdrawn')
  })

  it('schedules and publishes only posts already in the public lifecycle', () => {
    expect(rescheduledBlogPostStatus('published', 200, 100, true)).toBe('scheduled')
    expect(rescheduledBlogPostStatus('scheduled', 50, 100, true)).toBe('published')
    expect(rescheduledBlogPostStatus('scheduled', 50, 100, false)).toBe('pending_snapshot')
  })

  it('requires a render match before a newly published note becomes public', () => {
    expect(syncedBlogPostStatus('draft', true, null, 100, false)).toBe('pending_snapshot')
    expect(syncedBlogPostStatus('draft', true, null, 100, true)).toBe('published')
  })
})
