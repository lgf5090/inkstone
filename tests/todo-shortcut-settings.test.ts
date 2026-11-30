import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, mergeSettingsPatch } from '@shared/constants'

describe('todo single-key shortcut setting', () => {
  it('is enabled by default', () => {
    expect(DEFAULT_SETTINGS.todo.singleKeyShortcuts).toBe(true)
    expect(mergeSettingsPatch({}, {}).todo.singleKeyShortcuts).toBe(true)
  })

  it('persists an explicit off value', () => {
    const next = mergeSettingsPatch(DEFAULT_SETTINGS, { todo: { singleKeyShortcuts: false } })
    expect(next.todo.singleKeyShortcuts).toBe(false)
  })

  it('falls back to the default for an invalid value', () => {
    const next = mergeSettingsPatch(DEFAULT_SETTINGS, { todo: { singleKeyShortcuts: 'off' } })
    expect(next.todo.singleKeyShortcuts).toBe(true)
  })
})
