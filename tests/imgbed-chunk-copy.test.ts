// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ImgbedFile } from '../src/shared/imgbed/model'
import type { ResolvedChannel } from '../src/worker/imgbed/channels'
import { copyWholeFile, getWholeFile } from '../src/worker/imgbed/storage'
import { testBindings } from './doubles/bindings'

function chunkedFile(): ImgbedFile {
  return {
    id: 'chunked.txt', objectKey: 'file-0', thumbnailKey: '', fileName: 'chunked.txt', fileType: 'text/plain', category: 'other',
    sizeBytes: 10, sha256: null, width: null, height: null, uploadIp: null, uploadAddress: null,
    listType: 'None', label: 'None', directory: '', source: 'telegram',
    externalLink: null, channel: 'TelegramNew', channelName: 'TG', channelId: 'tg-1',
    isChunked: true, parts: [{ index: 1, fileId: 'f2', size: 5 }, { index: 0, fileId: 'f1', size: 5 }],
    uploaderId: null, galleryPublished: true, favorite: false, pinned: false, deletedAt: null,
    viewCount: 0, bandwidthBytes: 0, createdAt: 1, updatedAt: 1, tags: [],
  }
}

const channel = {
  id: 'tg-1', type: 'telegram', name: 'TG', config: { chatId: 'chat' }, credentials: { botToken: 'TOKEN' },
  enabled: true, fixed: false, quota: { enabled: false, limitGB: null, threshold: 95 },
} as unknown as ResolvedChannel

function mockTelegram(uploaded: string[]) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/getFile?file_id=')) {
      const fileId = new URL(url).searchParams.get('file_id')
      return Response.json({ ok: true, result: { file_path: fileId === 'f1' ? 'p1' : 'p2', file_size: 5 } })
    }
    if (url.endsWith('/p1')) return new Response('hello')
    if (url.endsWith('/p2')) return new Response('world')
    if (url.endsWith('/sendDocument')) {
      const form = init?.body as FormData
      uploaded.push(await (form.get('document') as Blob).text())
      return Response.json({ ok: true, result: { message_id: 99, document: { file_id: 'new-f1', file_size: 10 } } })
    }
    return new Response('not found', { status: 404 })
  }))
}

describe('imgbed chunked source streaming', () => {
  it('reads chunked telegram files in order and copies them to a single object', async () => {
    const uploaded: string[] = []
    mockTelegram(uploaded)
    try {
      const env = testBindings({} as D1Database)
      const source = chunkedFile()
      const whole = await getWholeFile(env, channel, source)
      expect(whole?.status).toBe(200)
      expect(await whole?.text()).toBe('helloworld')
      const committed: string[] = []
      const result = await copyWholeFile(env, channel, source, 'copied.txt', async (key) => { committed.push(key) })
      expect(committed).toEqual(['new-f1'])
      expect(result.objectKey).toBe('new-f1')
      expect(uploaded).toEqual(['helloworld'])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})