import { describe, expect, it } from 'vitest'
import { generatePassphrase, generateRandomPassword, generateUsername } from './generator'

describe('generator', () => {
  it('respects charset toggles and requested length', () => {
    const password = generateRandomPassword({
      length: 24,
      uppercase: false,
      lowercase: true,
      numbers: false,
      symbols: false,
    })
    expect(password).toHaveLength(24)
    expect(password).toMatch(/^[a-z]+$/)
  })

  it('returns an empty string when no charset is selected', () => {
    expect(
      generateRandomPassword({
        uppercase: false,
        lowercase: false,
        numbers: false,
        symbols: false,
      }),
    ).toBe('')
  })

  it('builds passphrases with the requested word count and separator', () => {
    const phrase = generatePassphrase({
      wordCount: 5,
      separator: '.',
      capitalize: true,
      includeNumber: false,
    })
    const words = phrase.split('.')
    expect(words).toHaveLength(5)
    expect(words.every((word) => /^[A-Z][a-z]+$/.test(word))).toBe(true)
  })

  it('appends a four-digit group to passphrases when requested', () => {
    const phrase = generatePassphrase({ wordCount: 4, separator: '-', includeNumber: true })
    expect(phrase.split('-')).toHaveLength(5)
    expect(phrase.split('-').at(-1)).toMatch(/^\d{4}$/)
  })

  it('generates distinct neutral usernames', () => {
    const a = generateUsername()
    const b = generateUsername()
    expect(a).toMatch(/^[a-z]+_[a-z]+_\d{4}$/)
    expect(a).not.toBe(b)
  })
})