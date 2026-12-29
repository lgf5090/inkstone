/** Bounded streaming helpers for the music download engine. */
import { logger } from '../lib/logger'

export const BODY_IDLE_TIMEOUT_MS = 30_000

/** A failure the engine has already decided how to retry. */
export class DownloadFailure extends Error {
  constructor(message: string, readonly retryable = true) {
    super(message)
    this.name = 'DownloadFailure'
  }
}

/** Read at most `limit` bytes and drop the rest of the body instead of buffering it. */
export async function readSliceBytes(body: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  const readIdle = (): Promise<ReadableStreamReadResult<Uint8Array>> => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new DownloadFailure('The music source stalled mid-download', true))
    }, BODY_IDLE_TIMEOUT_MS)
    reader.read().then(
      (result) => { clearTimeout(timer); resolve(result) },
      (error: unknown) => { clearTimeout(timer); reject(error) },
    )
  })
  try {
    while (total < limit) {
      const { done, value } = await readIdle()
      if (done) break
      if (value && value.byteLength > 0) {
        chunks.push(value)
        total += value.byteLength
      }
    }
  } finally {
    // A non-conforming range answer can carry the rest of the file; it is dropped, not buffered, and a
    // body that refuses to cancel is already being discarded with the response.
    // The slice reader is being abandoned; a failed cancel has no body left to observe, but the
    // low-level warning is what keeps this from being a silent swallow.
    await reader.cancel().catch((error) => {
      logger.warn('music/queue', '[inkstone] Music download slice reader could not be cancelled:', error)
    })
  }
  const length = Math.min(total, limit)
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    if (offset >= length) break
    const take = Math.min(chunk.byteLength, length - offset)
    bytes.set(chunk.subarray(0, take), offset)
    offset += take
  }
  return bytes
}

/**
 * Hand a whole response body to `sink` in part-sized slices, stopping when the sink says the task no
 * longer wants bytes. The last slice is whatever is left, which is the one R2 allows to be shorter.
 */
export async function forEachBodySlice(
  body: ReadableStream<Uint8Array>,
  sliceBytes: number,
  sink: (bytes: Uint8Array) => Promise<boolean>,
  idleTimeoutMs = BODY_IDLE_TIMEOUT_MS,
): Promise<void> {
  const reader = body.getReader()
  let buffer = new Uint8Array(sliceBytes)
  let filled = 0
  const readIdle = (): Promise<ReadableStreamReadResult<Uint8Array>> => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new DownloadFailure('The music source stalled mid-download', true))
    }, idleTimeoutMs)
    reader.read().then(
      (result) => { clearTimeout(timer); resolve(result) },
      (error: unknown) => { clearTimeout(timer); reject(error) },
    )
  })
  try {
    for (;;) {
      const { done, value } = await readIdle()
      if (done) break
      let chunk = value ?? new Uint8Array()
      while (chunk.byteLength > 0) {
        const take = Math.min(chunk.byteLength, sliceBytes - filled)
        buffer.set(chunk.subarray(0, take), filled)
        filled += take
        chunk = chunk.subarray(take)
        if (filled === sliceBytes) {
          const keepGoing = await sink(buffer)
          buffer = new Uint8Array(sliceBytes)
          filled = 0
          if (!keepGoing) return
        }
      }
    }
    if (filled > 0 && !(await sink(buffer.subarray(0, filled)))) return
  } finally {
    // Stopping early leaves the upstream stream unread on purpose: the task was paused or canceled, and
    // the connection is worth more than the rest of a file nobody will store.
    // The slice reader is being abandoned; a failed cancel has no body left to observe, but the
    // low-level warning is what keeps this from being a silent swallow.
    await reader.cancel().catch((error) => {
      logger.warn('music/queue', '[inkstone] Music download slice reader could not be cancelled:', error)
    })
  }
}

export interface ParsedContentRange {
  start: number | null
  total: number | null
}

/** A `Content-Range` value: a start and a total, either of which an unsatisfied range leaves blank. */
export function parseContentRange(value: string | null): ParsedContentRange {
  const match = /^bytes\s+(?:(\d+)-\d+|\*)\/(\d+|\*)$/i.exec((value ?? '').trim())
  if (!match) return { start: null, total: null }
  return {
    start: match[1] === undefined ? null : Number(match[1]),
    total: match[2] === undefined || match[2] === '*' ? null : Number(match[2]),
  }
}

export async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    // The response is being discarded; a body that refuses to cancel is dropped with it.
  }
}
