// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { getWholeFile } from '../src/worker/imgbed/storage'
import type { ResolvedChannel } from '../src/worker/imgbed/channels'
import type { ImgbedFile } from '../src/shared/imgbed/model'
import type { Env } from '../src/worker/env'

const file = {
  id: 'folder/image.png', objectKey: 'folder/image.png', fileName: 'image.png', fileType: 'image/png',
} as ImgbedFile

function channel(type: ResolvedChannel['type']): ResolvedChannel {
  return {
    id: type, type, name: type, fixed: false, enabled: true, hasCredentials: true,
    config: { repo: 'owner/repo', baseUrl: 'https://dav.example.com' }, credentials: { token: 'token', password: 'pass' },
    quota: { enabled: false, limitGB: null, threshold: 95 },
  }
}

describe('imgbed storage range errors', () => {
  it('maps R2 range failures to 416 and plain failures to 502', async () => {
    const failing = { get: async () => { throw new Error('range rejected') } } as unknown as Env['FILES']
    await expect(getWholeFile({ FILES: failing } as unknown as Env, channel('cfr2'), file, 'bytes=99-')).rejects.toMatchObject({ status: 416 })
    await expect(getWholeFile({ FILES: failing } as unknown as Env, channel('cfr2'), file)).rejects.toMatchObject({ status: 502 })
  })

  it('preserves 416 and 404 for HTTP-backed providers', async () => {
    for (const type of ['huggingface', 'webdav', 'discord'] as const) {
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input)
        if (type === 'discord' && url.includes('/messages/')) {
          return Response.json({ id: 'm1', attachments: [{ id: 'a1', url: 'https://cdn.example.com/file', filename: 'image.png', size: 3 }] })
        }
        return new Response('range rejected', { status: 416 })
      }))
      try {
        await expect(getWholeFile({} as Env, channel(type), file, 'bytes=99-')).rejects.toMatchObject({ status: 416 })
      } finally {
        vi.unstubAllGlobals()
      }
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input)
        if (type === 'discord' && url.includes('/messages/')) {
          return Response.json({ id: 'm1', attachments: [{ id: 'a1', url: 'https://cdn.example.com/file', filename: 'image.png', size: 3 }] })
        }
        return new Response('missing', { status: 404 })
      }))
      try {
        await expect(getWholeFile({} as Env, channel(type), file, 'bytes=0-1')).rejects.toMatchObject({ status: 404 })
      } finally {
        vi.unstubAllGlobals()
      }
    }
  })
})