import { describe, expect, it } from 'vitest'
import { musicCoverContentKeyFor } from '../src/worker/music/storage'

const USER_ID = 'a'.repeat(26)

describe('content-addressed music cover keys', () => {
  it('derives one stable key from user and content hash', () => {
    const hash = 'a'.repeat(64)
    expect(musicCoverContentKeyFor({ userId: USER_ID, sha256: hash, extension: 'JPG' }))
      .toBe(`music/covers/${USER_ID}/sha256-${hash}.jpg`)
  })

  it('rejects malformed hashes and sanitizes unsafe extensions', () => {
    expect(() => musicCoverContentKeyFor({ userId: USER_ID, sha256: '../x', extension: 'jpg' })).toThrow()
    expect(musicCoverContentKeyFor({ userId: USER_ID, sha256: 'b'.repeat(64), extension: '../../png' }))
      .toBe(`music/covers/${USER_ID}/sha256-${'b'.repeat(64)}.png`)
  })
})