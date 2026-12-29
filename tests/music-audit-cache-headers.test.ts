// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { storedImageResponse } from '../src/worker/routes/music-files'
import { withBodyIdleTimeout } from '../src/worker/music/body-idle'

describe('music private cache headers', () => {
  it('keeps full cache headers on a private cover 304 response', async () => {
    const response = storedImageResponse(
      { body: new ReadableStream(), size: 12, contentType: 'image/jpeg', etag: '"cover-v1"' },
      'music/covers/user/track.jpg',
      '"cover-v1"',
    )
    expect(response.status).toBe(304)
    expect(response.headers.get('etag')).toBe('"cover-v1"')
    expect(response.headers.get('cache-control')).toBeTruthy()
    expect(response.headers.get('vary')).toBe('Cookie')
  })

  it('aborts an upstream body that stops producing bytes', async () => {
    const stalled = new ReadableStream<Uint8Array>({ start() {} })
    const wrapped = withBodyIdleTimeout(stalled, 20)
    await expect(wrapped.getReader().read()).rejects.toThrow(/idle timeout/i)
  })
})