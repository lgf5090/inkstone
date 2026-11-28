// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { deleteWholeFile, getWholeFile } from '../src/worker/imgbed/storage'
import type { ResolvedChannel } from '../src/worker/imgbed/channels'
import type { ImgbedFile } from '../src/shared/imgbed/model'
import type { Env } from '../src/worker/env'

function channel(): ResolvedChannel {
  return {
    id: 'hf', type: 'huggingface', name: 'HF', fixed: false, enabled: true, hasCredentials: true,
    config: { repo: 'owner/repo' }, credentials: { token: 'hf-token' },
    quota: { enabled: false, limitGB: null, threshold: 95 },
  }
}

const file = {
  id: 'folder/image.png', objectKey: 'folder/image.png', fileName: 'image.png', fileType: 'image/png',
} as ImgbedFile

describe('imgbed HuggingFace channel', () => {
  it('uses the documented deletedEntries JSON schema', async () => {
    let payload: Record<string, unknown> | null = null
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      payload = JSON.parse(String(init?.body)) as Record<string, unknown>
      return new Response(null, { status: 200 })
    }))
    try {
      await deleteWholeFile({} as Env, channel(), file)
      expect(payload).toEqual({ summary: 'delete folder/image.png', deletedEntries: [{ path: 'folder/image.png' }] })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reads the resolved object with bearer auth and range support', async () => {
    const requests: Request[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init))
      return new Response('bytes', { status: 206 })
    }))
    try {
      const response = await getWholeFile({} as Env, channel(), file, 'bytes=0-3')
      expect(response).not.toBeNull()
      expect(response!.status).toBe(206)
      expect(requests[0]?.url).toBe('https://huggingface.co/datasets/owner/repo/resolve/main/folder/image.png')
      expect(requests[0]?.headers.get('authorization')).toBe('Bearer hf-token')
      expect(requests[0]?.headers.get('range')).toBe('bytes=0-3')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
