// @vitest-environment jsdom
/**
 * A failed request keeps its HTTP status so callers can react to what went wrong, not just that it did.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { colorApi } from './api'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('colorApi request errors', () => {
  it('carries the status and the server message on the thrown error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
        json: async () => ({ error: 'That color id is already saved' }),
      }),
    )

    await expect(
      colorApi.createFavorite({ id: 'fav_a001', hex: '#22aa33', name: '', tags: [], note: '' }),
    ).rejects.toMatchObject({ message: 'That color id is already saved', status: 409 })
  })

  it('falls back to the HTTP status when the body is not JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        json: async () => {
          throw new Error('not json')
        },
      }),
    )

    await expect(colorApi.listFavorites()).rejects.toMatchObject({ message: 'HTTP 502', status: 502 })
  })
})