// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeWithTimeout } from '../src/worker/lib/stream-write'

afterEach(() => {
  vi.useRealTimers()
})

describe('writeWithTimeout', () => {
  it('returns true when the stream accepts the frame', async () => {
    const writer = { write: vi.fn(async () => undefined) }
    await expect(writeWithTimeout(writer, new Uint8Array([1]), 1_000)).resolves.toBe(true)
    expect(writer.write).toHaveBeenCalledTimes(1)
  })

  it('stops waiting for a stalled reader at the deadline', async () => {
    vi.useFakeTimers()
    const writer = { write: vi.fn(() => new Promise<void>(() => undefined)) }
    const pending = writeWithTimeout(writer, new Uint8Array([1]), 500)
    await vi.advanceTimersByTimeAsync(500)
    await expect(pending).resolves.toBe(false)
  })
})
