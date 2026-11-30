// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readJsonPreference, readTextPreference, writeJsonPreference, writeTextPreference } from './preferences'

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('database preferences', () => {
  it('round-trips text and JSON values under the existing keys', () => {
    writeTextPreference('text', '13')
    writeJsonPreference('json', { enabled: true, count: 2 })

    expect(readTextPreference('text')).toBe('13')
    expect(readJsonPreference('json', {})).toEqual({ enabled: true, count: 2 })
  })

  it('returns the fallback for missing or invalid JSON', () => {
    expect(readJsonPreference('missing', ['fallback'])).toEqual(['fallback'])
    localStorage.setItem('broken', '{')
    expect(readJsonPreference('broken', ['fallback'])).toEqual(['fallback'])
  })

  it('does not throw when browser storage rejects a write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect(() => writeJsonPreference('json', { value: 1 })).not.toThrow()
  })
})
