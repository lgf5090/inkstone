import { describe, expect, it } from 'vitest'
import { mergeSettings } from '../src/shared/settings-merge'

describe('local snapshot settings', () => {
  it('defaults to a 5 minute interval and 7 day retention', () => {
    const notes = mergeSettings({}).notes
    expect(notes.snapshotIntervalMinutes).toBe(5)
    expect(notes.snapshotRetentionDays).toBe(7)
  })

  it('clamps stored values to the supported ranges', () => {
    const low = mergeSettings({ notes: { snapshotIntervalMinutes: 0, snapshotRetentionDays: -3 } }).notes
    expect(low.snapshotIntervalMinutes).toBe(1)
    expect(low.snapshotRetentionDays).toBe(1)
    const high = mergeSettings({ notes: { snapshotIntervalMinutes: 999, snapshotRetentionDays: 365 } }).notes
    expect(high.snapshotIntervalMinutes).toBe(120)
    expect(high.snapshotRetentionDays).toBe(90)
  })
})