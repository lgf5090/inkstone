// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import { insertFile } from '../src/worker/imgbed/store'
import { imgbedServeRoutes } from '../src/worker/imgbed/serve'
import type { AppBindings } from '../src/worker/env'

async function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  await insertFile(db, {
    id: 'chunked.txt', objectKey: 'unused', fileName: 'chunked.txt', fileType: 'text/plain', sizeBytes: 12,
    width: null, height: null, uploadIp: null, uploadAddress: null,
    source: 'telegram', channel: 'TelegramNew', channelName: 'Telegram_env', channelId: 'env_telegram_0000000000000000',
    isChunked: true,
    parts: [
      { index: 0, fileId: 'f0', messageId: '1', size: 4 },
      { index: 1, fileId: 'f1', messageId: '2', size: 4 },
      { index: 2, fileId: 'f2', messageId: '3', size: 4 },
    ],
    uploaderId: null, createdAt: 1,
  })
  const env = testBindings(db, { TG_BOT_TOKEN: 'bot-token', TG_CHAT_ID: 'chat' })
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/imgbed', imgbedServeRoutes)
  return { app, env, db }
}

function mockTelegram() {
  const requested: string[] = []
  const bodies: Record<string, string> = { f0: 'aaaa', f1: 'bbbb', f2: 'cccc' }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.includes('/getFile?')) {
      const id = new URL(url).searchParams.get('file_id')!
      requested.push(id)
      return Response.json({ ok: true, result: { file_path: `documents/${id}`, file_size: 4 } })
    }
    const id = url.split('/').pop()!
    return new Response(bodies[id] ?? '')
  }))
  return requested
}

describe('imgbed chunk streaming', () => {
  it('fetches only the parts intersected by a range', async () => {
    const { app, env } = await setup()
    const requested = mockTelegram()
    const response = await app.request('/imgbed/file/chunked.txt', { headers: { range: 'bytes=2-7' } }, env)
    expect(response.status).toBe(206)
    expect(await response.text()).toBe('aabbbb')
    expect(requested).toEqual(['f0', 'f1'])
    vi.unstubAllGlobals()
  })

  it('streams all parts in order for a full download', async () => {
    const { app, env } = await setup()
    const requested = mockTelegram()
    const response = await app.request('/imgbed/file/chunked.txt', {}, env)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('aaaabbbbcccc')
    expect(requested).toEqual(['f0', 'f1', 'f2'])
    vi.unstubAllGlobals()
  })

  it('validates and slices ranges for single-object telegram files', async () => {
    const { app, env, db } = await setup()
    await insertFile(db, {
      id: 'single.txt', objectKey: 'f0', fileName: 'single.txt', fileType: 'text/plain', sizeBytes: 4,
      width: null, height: null, uploadIp: null, uploadAddress: null,
      source: 'telegram', channel: 'TelegramNew', channelName: 'Telegram_env', channelId: 'env_telegram_0000000000000000',
      uploaderId: null, createdAt: 1,
    })
    mockTelegram()
    const ranged = await app.request('/imgbed/file/single.txt', { headers: { range: 'bytes=1-99' } }, env)
    expect(ranged.status).toBe(206)
    expect(await ranged.text()).toBe('aaa')
    expect(ranged.headers.get('content-range')).toBe('bytes 1-3/4')
    expect(ranged.headers.get('content-length')).toBe('3')
    const beyond = await app.request('/imgbed/file/single.txt', { headers: { range: 'bytes=4-' } }, env)
    expect(beyond.status).toBe(416)
    expect(beyond.headers.get('content-range')).toBe('bytes */4')
    vi.unstubAllGlobals()
  })
})
