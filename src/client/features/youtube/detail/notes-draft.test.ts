import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearNoteDraft, hasNoteDraft, noteDraftKey, readNoteDraft, registerNoteLeaveGuard, writeNoteDraft } from './notes-draft'

beforeEach(() => {
  localStorage.clear()
})

describe('video note drafts', () => {
  it('round-trips a draft that differs from the saved note and clears it on demand', () => {
    writeNoteDraft('vid1', 'Draft text', 'Saved')
    expect(localStorage.getItem(noteDraftKey('vid1'))).toContain('Draft text')
    expect(readNoteDraft('vid1', 'Saved')).toBe('Draft text')
    expect(readNoteDraft('vid1', 'Draft text')).toBeNull()
    expect(hasNoteDraft('vid1')).toBe(true)
    clearNoteDraft('vid1')
    expect(hasNoteDraft('vid1')).toBe(false)
  })

  it('drops malformed or empty drafts instead of breaking the editor', () => {
    localStorage.setItem(noteDraftKey('vid1'), '{bad json')
    expect(readNoteDraft('vid1', '')).toBeNull()
    localStorage.setItem(noteDraftKey('vid1'), JSON.stringify({ draft: 42 }))
    expect(readNoteDraft('vid1', '')).toBeNull()
    writeNoteDraft('vid1', '', 'Saved')
    expect(hasNoteDraft('vid1')).toBe(false)
  })

  it('only registers the leave guard while active', () => {
    const dispose = registerNoteLeaveGuard(true)
    const active = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(active)
    expect(active.defaultPrevented).toBe(true)
    dispose()
    const inactive = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(inactive)
    expect(inactive.defaultPrevented).toBe(false)

    registerNoteLeaveGuard(false)
    const disabled = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(disabled)
    expect(disabled.defaultPrevented).toBe(false)
  })
})