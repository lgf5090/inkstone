// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readCastSlice } from '../src/worker/webssh/recording/slice'
import { castOutputEvent, encodeCastEvent, encodeCastHeader } from '../src/worker/webssh/recording/cast'
import { WEBSSH_RECORDING_SLICE_MAX_BYTES } from '../src/worker/webssh/constants'

describe('large recording slices', () => {
  it('seeks near the end of a 100 MiB cast without buffering the whole object', async () => {
    const header = new TextEncoder().encode(encodeCastHeader({ version: 2, width: 120, height: 40, timestamp: 1 }))
    const output = 'x'.repeat(256 * 1024)
    const line = new TextEncoder().encode(encodeCastEvent(castOutputEvent(0, 1, output)))
    const totalSize = header.length + line.length * 401
    let largestRead = 0
    const bucket = {
      async head() { return { size: totalSize } },
      async get(_key: string, options: { range: { offset: number; length: number } }) {
        const { offset, length } = options.range
        largestRead = Math.max(largestRead, length)
        const bytes = new Uint8Array(length)
        let written = 0
        if (offset < header.length) {
          const count = Math.min(length, header.length - offset)
          bytes.set(header.subarray(offset, offset + count))
          written = count
        }
        const lineOffset = Math.max(0, offset - header.length)
        for (let index = written; index < length; index += 1) {
          bytes[index] = line[(lineOffset + index - written) % line.length]!
        }
        return { arrayBuffer: async () => bytes.buffer }
      },
    } as unknown as R2Bucket

    expect(totalSize).toBeGreaterThan(100 * 1024 * 1024)
    const first = await readCastSlice(bucket, 'recording.cast', 0, WEBSSH_RECORDING_SLICE_MAX_BYTES)
    expect(first?.header).toMatchObject({ version: 2, width: 120, height: 40 })
    expect(first?.frames.length).toBeGreaterThan(0)

    const tail = await readCastSlice(bucket, 'recording.cast', totalSize - line.length, WEBSSH_RECORDING_SLICE_MAX_BYTES)
    expect(tail?.complete).toBe(true)
    expect(tail?.frames.at(-1)?.[2]).toHaveLength(output.length)
    expect(largestRead).toBeLessThanOrEqual(WEBSSH_RECORDING_SLICE_MAX_BYTES + 1)
  })
})
