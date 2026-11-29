import { describe, expect, it } from 'vitest'
import { messageOf } from './errors'

describe('messageOf', () => {
  it('keeps an Error message and stringifies other rejections', () => {
    expect(messageOf(new Error('network down'))).toBe('network down')
    expect(messageOf('offline')).toBe('offline')
    expect(messageOf(null)).toBe('null')
  })

  it('does not turn an empty Error message into an empty UI sentence', () => {
    expect(messageOf(new Error(''))).toBe('Error')
  })
})
