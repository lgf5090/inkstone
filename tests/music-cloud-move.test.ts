// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { moveMusicObject, type MusicWebdavContext } from '../src/worker/music/cloud/webdav'
import { moveAlistFile } from '../src/worker/music/cloud/alist'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('music cloud move primitives', () => {
  it('moves a WebDAV file without overwriting an existing destination', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)
    const context: MusicWebdavContext = {
      targetId: 'target', config: {} as unknown as MusicWebdavContext['config'], secret: {} as unknown as MusicWebdavContext['secret'], dir: '',
      base: new URL('https://dav.example.com/music/'), auth: 'Basic test',
    }

    await expect(moveMusicObject(context, 'Album/song.mp3', 'song.mp3')).resolves.toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(String(url)).toBe('https://dav.example.com/music/Album/song.mp3')
    expect(init.method).toBe('MOVE')
    expect(new Headers(init.headers).get('Destination')).toBe('https://dav.example.com/music/song.mp3')
    expect(new Headers(init.headers).get('Overwrite')).toBe('F')
  })

  it('reports WebDAV destination conflicts and invalid paths', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 412 }))
    vi.stubGlobal('fetch', fetchMock)
    const context: MusicWebdavContext = {
      targetId: 'target', config: {} as unknown as MusicWebdavContext['config'], secret: {} as unknown as MusicWebdavContext['secret'], dir: '',
      base: new URL('https://dav.example.com/music/'), auth: 'Basic test',
    }

    await expect(moveMusicObject(context, 'Album/song.mp3', 'song.mp3')).rejects.toMatchObject({ status: 409 })
    await expect(moveMusicObject(context, '../song.mp3', 'song.mp3')).rejects.toMatchObject({ status: 400 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('moves an Alist file through fs/move with root-relative directories', async () => {
    const fetchMock = vi.fn(async () => Response.json({ code: 200, data: null }))
    vi.stubGlobal('fetch', fetchMock)
    const context = {
      mount: {} as unknown as Parameters<typeof moveAlistFile>[0]['mount'],
      base: new URL('https://alist.example.com/'),
      root: '/music',
      token: 'alist-token',
    }

    await expect(moveAlistFile(context, 'Album/song.mp3', 'Favorites/song.mp3')).resolves.toBe(true)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit]
    expect(String(url)).toBe('https://alist.example.com/api/fs/move')
    expect(new Headers(init.headers).get('Authorization')).toBe('alist-token')
    expect(JSON.parse(String(init.body))).toEqual({
      src_dir: '/music/Album', dst_dir: '/music/Favorites', names: ['song.mp3'],
    })
  })
})
