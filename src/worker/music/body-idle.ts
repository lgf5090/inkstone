/**
 * Server-side idle timeout for long music response bodies.
 *
 * A proxy that only guards the time-to-first-byte lets an upstream stall forever after sending
 * headers. This wrapper cancels the reader and errors the stream when no chunk arrives within the
 * idle window, while clearing the timer on every chunk so slow-but-alive transfers keep working.
 */
export const MUSIC_BODY_IDLE_TIMEOUT_MS = 15_000

export function withBodyIdleTimeout(
  body: ReadableStream<Uint8Array>,
  timeoutMs: number = MUSIC_BODY_IDLE_TIMEOUT_MS,
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Music stream body idle timeout')), timeoutMs)
      })
      try {
        const result = await Promise.race([reader.read(), timeout])
        if (result.done) {
          controller.close()
          return
        }
        controller.enqueue(result.value)
      } catch (error) {
        await reader.cancel(error).catch(() => undefined)
        controller.error(error)
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined)
    },
  })
}
