// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import { createToken } from '../src/worker/imgbed/tokens'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import { deleteWholeFile, getTelegramContent, putWholeFile } from '../src/worker/imgbed/storage'
import type { ResolvedChannel } from '../src/worker/imgbed/channels'
import type { ImgbedFile } from '../src/shared/imgbed/model'
import type { AppBindings, Env } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const env = testBindings(db, { TG_BOT_TOKEN: 'bot-token', TG_CHAT_ID: 'chat' })
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedUploadRoutes)
  return { db, env, app }
}

function channel(): ResolvedChannel {
  return {
    id: 'tg', type: 'telegram', name: 'Telegram_env', fixed: true, enabled: true, hasCredentials: true,
    config: { chatId: 'chat' }, credentials: { botToken: 'bot-token' },
    quota: { enabled: false, limitGB: null, threshold: 95 },
  }
}

describe('imgbed Telegram channel', () => {
  it('stores the original as a document and persists the message id for deletion', async () => {
    const { db, env, app } = setup()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input)
      expect(url).toContain('/sendDocument')
      expect(url).not.toContain('/sendAnimation')
      return Response.json({ ok: true, result: { document: { file_id: 'file-1', file_size: 6 }, message_id: 42 } })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const bearer = (await createToken(db, { name: 'upload', scopes: ['upload'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
      const form = new FormData()
      form.append('file', new File([new TextEncoder().encode('GIF89a')], 'animation.gif', { type: 'image/gif' }))
      const response = await app.request('/api/imgbed/upload?uploadChannel=telegram', {
        method: 'POST', headers: { authorization: `Bearer ${bearer}` }, body: form,
      }, env)
      expect(response.status).toBe(200)
      const row = await db.prepare("SELECT parts FROM imgbed_files WHERE file_name = 'animation.gif'").first<{ parts: string }>()
      expect(JSON.parse(row!.parts)).toEqual([{ index: 0, fileId: 'file-1', messageId: '42', size: 6 }])
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('rejects single files above the Bot API download limit before uploading', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    try {
      await expect(putWholeFile({} as Env, channel(), {
        id: 'large.bin', fileName: 'large.bin', fileType: 'application/octet-stream', bytes: new Uint8Array(20 * 1024 * 1024 + 1),
      })).rejects.toMatchObject({ status: 413 })
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('deletes the Telegram message recorded on a single file', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      expect(url).toContain('/deleteMessage')
      expect(String(init?.body)).toContain('message_id=42')
      return Response.json({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const file = {
        id: 'a.gif', objectKey: 'file-1', fileName: 'a.gif', fileType: 'image/gif', isChunked: false,
        parts: [{ index: 0, fileId: 'file-1', messageId: '42', size: 6 }],
      } as ImgbedFile
      await deleteWholeFile({} as Env, channel(), file)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('refuses to download legacy files above 20 MB', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, result: { file_path: 'documents/file.bin', file_size: 21 * 1024 * 1024 } })))
    try {
      await expect(getTelegramContent(channel(), 'file-1')).rejects.toMatchObject({ status: 413 })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
