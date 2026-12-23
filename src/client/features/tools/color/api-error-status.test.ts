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

  it('rejects a 200 response whose envelope says ok is false', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ok: false, error: 'Service unavailable' }),
      }),
    )

    await expect(colorApi.getSettings()).rejects.toThrow('Service unavailable')
  })

  it('unwraps data on ok responses and keeps message-only delete answers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, data: { stripHash: false } }),
      }),
    )
    await expect(colorApi.getSettings()).resolves.toEqual({ stripHash: false })

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, message: 'Deleted' }),
      }),
    )
    await expect(colorApi.deleteFavorite('fav_a001')).resolves.toEqual({ ok: true, message: 'Deleted' })
  })
})