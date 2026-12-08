// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readCappedBody } from '../src/worker/development/api-tester/body'

function streamResponse(chunks: Uint8Array[], onCancel?: () => void): Response {
  let index = 0
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= chunks.length) {
        controller.close()
        return
      }
      controller.enqueue(chunks[index]!)
      index += 1
    },
    cancel() {
      onCancel?.()
    },
  }))
}

describe('API Tester capped body reader', () => {
  it('reads a body that fits and reports its size', async () => {
    const body = await readCappedBody(streamResponse([new Uint8Array([1, 2]), new Uint8Array([3])]), 16)
    expect(body.tooLarge).toBe(false)
    expect(body.size).toBe(3)
    expect([...(body.bytes ?? [])]).toEqual([1, 2, 3])
  })

  it('cancels the stream the moment the cap is crossed', async () => {
    let canceled = false
    const body = await readCappedBody(
      streamResponse([new Uint8Array(8), new Uint8Array(8), new Uint8Array(8)], () => { canceled = true }),
      10,
    )
    expect(body.tooLarge).toBe(true)
    expect(body.bytes).toBeNull()
    expect(body.size).toBeGreaterThan(10)
    expect(canceled).toBe(true)
  })

  it('treats a body-less response as empty rather than an error', async () => {
    const body = await readCappedBody(new Response(null), 10)
    expect(body).toEqual({ bytes: new Uint8Array(0), size: 0, tooLarge: false })
  })
})
