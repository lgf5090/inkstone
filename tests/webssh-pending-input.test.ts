// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  PENDING_INPUT_LIMIT,
  appendPendingInput,
} from '../src/client/features/webssh/transport/pending-input'

describe('appendPendingInput', () => {
  it('keeps keystrokes in order while there is room', () => {
    const first = appendPendingInput('', 'ls\r')
    expect(first).toEqual({ pending: 'ls\r', overflow: false })
    const second = appendPendingInput(first.pending, 'pwd\r')
    expect(second).toEqual({ pending: 'ls\rpwd\r', overflow: false })
  })

  it('truncates at the limit and reports the dropped tail', () => {
    const merged = appendPendingInput('abcd', 'efghij', 6)
    expect(merged).toEqual({ pending: 'abcdef', overflow: true })
    expect(PENDING_INPUT_LIMIT).toBe(4 * 1024)
  })

  it('ignores empty input', () => {
    expect(appendPendingInput('abc', '')).toEqual({ pending: 'abc', overflow: false })
  })
})