// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { followMusicRedirects } from '../src/worker/music/redirects'

const policy = (raw: string): URL | null => {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && url.hostname.endsWith('.example.com') ? url : null
  } catch {
    return null
  }
}

describe('music redirect policy', () => {
  it('cancels each redirect body and validates every hop', async () => {
    const cancelled = vi.fn()
    const redirect = new Response(new ReadableStream({ cancel: cancelled }), {
      status: 302,
      headers: { location: '/two' },
    })
    const send = vi.fn()
      .mockResolvedValueOnce(redirect)
      .mockResolvedValueOnce(new Response('two', { status: 200 }))
    const response = await followMusicRedirects('https://cdn.example.com/one', policy, send, () => { throw new Error('unexpected failure') })
    expect(response.status).toBe(200)
    expect(send.mock.calls.map(([url]) => url)).toEqual(['https://cdn.example.com/one', 'https://cdn.example.com/two'])
    expect(cancelled).toHaveBeenCalledOnce()
  })

  it('refuses a redirect to an unlisted host', async () => {
    const send = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://evil.test/audio' } }))
    await expect(followMusicRedirects('https://cdn.example.com/one', policy, send, (reason) => {
      throw new Error(reason)
    })).rejects.toThrow('blocked')
    expect(send).toHaveBeenCalledOnce()
  })

  it('names a missing location and caps the hop count', async () => {
    const missing = vi.fn(async () => new Response(null, { status: 302 }))
    await expect(followMusicRedirects('https://cdn.example.com/one', policy, missing, (reason) => {
      throw new Error(reason)
    })).rejects.toThrow('missing_location')

    const loop = vi.fn(async () => new Response(null, { status: 302, headers: { location: '/again' } }))
    await expect(followMusicRedirects('https://cdn.example.com/one', policy, loop, (reason) => {
      throw new Error(reason)
    })).rejects.toThrow('too_many')
    expect(loop).toHaveBeenCalledTimes(4)
  })
})
