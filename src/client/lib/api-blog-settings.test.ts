import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, clearBlogSettingsCache } from './api'

const settings = { site: { title: 'Inkstone' } }

beforeEach(() => clearBlogSettingsCache())
afterEach(() => {
  clearBlogSettingsCache()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('blog settings API cache', () => {
  it('shares an in-flight read and reuses it briefly', async () => {
    let finish!: (response: Response) => void
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { finish = resolve }))
    vi.stubGlobal('fetch', fetchMock)

    const first = api.blog.settings.get()
    const second = api.blog.settings.get()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    finish(Response.json(settings))
    await expect(first).resolves.toEqual(settings)
    await expect(second).resolves.toEqual(settings)
    await expect(api.blog.settings.get()).resolves.toEqual(settings)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('expires the cached read after five seconds', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const fetchMock = vi.fn(async () => Response.json(settings))
    vi.stubGlobal('fetch', fetchMock)

    await api.blog.settings.get()
    vi.setSystemTime(6_001)
    await api.blog.settings.get()

    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('serves the patch response and prevents an older read from replacing it', async () => {
    let finish!: (response: Response) => void
    const fetchMock = vi.fn((_url: string, options?: RequestInit) => {
      if (options?.method === 'PATCH') return Promise.resolve(Response.json({ site: { title: 'Saved' } }))
      return new Promise<Response>((resolve) => { finish = resolve })
    })
    vi.stubGlobal('fetch', fetchMock)

    const staleRead = api.blog.settings.get()
    await expect(api.blog.settings.patch('site', { title: 'Saved' })).resolves.toEqual({ site: { title: 'Saved' } })
    finish(Response.json(settings))
    await staleRead
    await expect(api.blog.settings.get()).resolves.toEqual({ site: { title: 'Saved' } })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('invalidates cached settings after a successful settings import', async () => {
    const fetchMock = vi.fn(async (_url: string, options?: RequestInit) => options?.method === 'POST'
      ? Response.json({ ok: true, settings: 2, redirects: 0 })
      : Response.json(settings))
    vi.stubGlobal('fetch', fetchMock)

    await api.blog.settings.get()
    await api.blog.tools.importData({ settings: {} })
    await api.blog.settings.get()

    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('does not cache failures or populate after an account boundary clears it', async () => {
    let finish!: (response: Response) => void
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => {
        finish = resolve
      }))
      .mockResolvedValueOnce(Response.json({ site: { title: 'Next account' } }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(api.blog.settings.get()).rejects.toMatchObject({ name: 'ApiError', code: 'offline', status: 0 })
    const pending = api.blog.settings.get()
    clearBlogSettingsCache()
    finish(Response.json(settings))
    await pending
    await expect(api.blog.settings.get()).resolves.toEqual({ site: { title: 'Next account' } })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})
