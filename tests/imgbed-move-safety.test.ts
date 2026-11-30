// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { createToken } from '../src/worker/imgbed/tokens'
import { insertFile } from '../src/worker/imgbed/store'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { moveWholeFile, r2ObjectKey } from '../src/worker/imgbed/storage'
import type { ResolvedChannel } from '../src/worker/imgbed/channels'
import type { ImgbedFile } from '../src/shared/imgbed/model'
import type { AppBindings, Env } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const bucket = testR2Bucket()
  const env = testBindings(db, { FILES: bucket })
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedManageRoutes)
  return { db, bucket, env, app }
}

async function seed(db: D1Database, bucket: ReturnType<typeof testR2Bucket>, id: string, body: string) {
  const objectKey = r2ObjectKey(id, 'image/png', id)
  bucket.objects.set(objectKey, new TextEncoder().encode(body))
  bucket.types.set(objectKey, 'image/png')
  await insertFile(db, {
    id, objectKey, fileName: id.split('/').pop()!, fileType: 'image/png', sizeBytes: body.length,
    width: null, height: null, uploadIp: null, uploadAddress: null,
    source: 'cfr2', channel: 'CloudflareR2', channelName: 'R2_env', channelId: 'env_cfr2_00000000000000000000', uploaderId: 'owner', createdAt: 1,
  })
}

function s3Channel(): ResolvedChannel {
  return {
    id: 's3', type: 's3', name: 'S3', fixed: false, enabled: true, hasCredentials: true,
    config: { bucketName: 'bucket', region: 'auto', endpoint: 'https://s3.example.com' },
    credentials: { accessKeyId: 'key', secretAccessKey: 'secret' },
    quota: { enabled: false, limitGB: null, threshold: 95 },
  }
}

const file = {
  id: 'old.png', objectKey: 'old.png', fileName: 'old.png', fileType: 'image/png',
} as ImgbedFile

describe('imgbed move safety', () => {
  it('rejects a batch whose same-name files map to one target before writing', async () => {
    const { db, bucket, env, app } = setup()
    await seed(db, bucket, 'a/x.png', 'first')
    await seed(db, bucket, 'b/x.png', 'second')
    const bearer = (await createToken(db, { name: 'move', scopes: ['delete'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
    const response = await app.request('/api/imgbed/manage/files/move', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ids: ['a/x.png', 'b/x.png'], dist: 'dist' }),
    }, env)
    expect(response.status).toBe(409)
    expect(new TextDecoder().decode(bucket.objects.get('imgbed/images/a/x.png'))).toBe('first')
    expect(new TextDecoder().decode(bucket.objects.get('imgbed/images/b/x.png'))).toBe('second')
    expect(bucket.objects.has('imgbed/images/dist/x.png')).toBe(false)
  })

  it('uses a conditional R2 write when the target appears after preflight', async () => {
    const { bucket, env } = setup()
    const oldKey = r2ObjectKey('old.png', 'image/png', 'old.png')
    const newKey = r2ObjectKey('new.png', 'image/png', 'new.png')
    bucket.objects.set(oldKey, new TextEncoder().encode('old'))
    bucket.objects.set(newKey, new TextEncoder().encode('existing'))
    const channel: ResolvedChannel = {
      id: 'r2', type: 'cfr2', name: 'R2_env', fixed: true, enabled: true, hasCredentials: true,
      config: {}, credentials: {}, quota: { enabled: false, limitGB: null, threshold: 95 },
    }
    const commit = vi.fn(async () => {})
    await expect(moveWholeFile(env, channel, { ...file, objectKey: oldKey }, 'new.png', 'image/png', commit))
      .rejects.toThrow('The target file already exists')
    expect(commit).not.toHaveBeenCalled()
    expect(new TextDecoder().decode(bucket.objects.get(oldKey))).toBe('old')
    expect(new TextDecoder().decode(bucket.objects.get(newKey))).toBe('existing')
  })

  it('removes the new R2 object when the database commit fails', async () => {
    const { bucket, env } = setup()
    const oldKey = r2ObjectKey('old.png', 'image/png', 'old.png')
    bucket.objects.set(oldKey, new TextEncoder().encode('old'))
    bucket.types.set(oldKey, 'image/png')
    const channel: ResolvedChannel = {
      id: 'r2', type: 'cfr2', name: 'R2_env', fixed: true, enabled: true, hasCredentials: true,
      config: {}, credentials: {}, quota: { enabled: false, limitGB: null, threshold: 95 },
    }
    await expect(moveWholeFile(env, channel, { ...file, objectKey: oldKey }, 'new.png', 'image/png', async () => { throw new Error('db failed') }))
      .rejects.toThrow('db failed')
    expect(bucket.objects.has(oldKey)).toBe(true)
    expect(bucket.objects.has(r2ObjectKey('new.png', 'image/png', 'new.png'))).toBe(false)
  })

  it('does not delete the S3 source after a 200 response containing an embedded error', async () => {
    const methods: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      methods.push(input instanceof Request ? input.method : (init?.method ?? 'GET'))
      return new Response('<Error><Code>InternalError</Code><Message>copy failed</Message></Error>', { status: 200 })
    }))
    try {
      const commit = vi.fn(async () => {})
      await expect(moveWholeFile({} as Env, s3Channel(), file, 'new.png', 'image/png', commit))
        .rejects.toThrow('S3 copy failed')
      expect(commit).not.toHaveBeenCalled()
      expect(methods).toEqual(['PUT'])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('URL-encodes the S3 copy source and sends Content-Type with REPLACE', async () => {
    const requests: Request[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init))
      return new Response('<CopyObjectResult><ETag>"ok"</ETag></CopyObjectResult>', { status: 200 })
    }))
    try {
      const commit = vi.fn(async () => {})
      await moveWholeFile({} as Env, s3Channel(), { ...file, objectKey: '中文/old.png' }, '中文/new.png', 'image/webp', commit)
      expect(commit).toHaveBeenCalledWith('中文/new.png')
      expect(requests.map((request) => request.method)).toEqual(['PUT', 'DELETE'])
      expect(requests[0]?.headers.get('x-amz-copy-source')).toContain('%E4%B8%AD%E6%96%87')
      expect(requests[0]?.headers.get('content-type')).toBe('image/webp')
      expect(requests[0]?.headers.get('x-amz-metadata-directive')).toBe('REPLACE')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('moves a WebDAV object back when the database commit fails', async () => {
    const moves: { source: string; destination: string; overwrite: string | null }[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      moves.push({
        source: String(input),
        destination: headers.get('destination') ?? '',
        overwrite: headers.get('overwrite'),
      })
      return new Response(null, { status: 201 })
    }))
    try {
      const channel: ResolvedChannel = {
        id: 'dav', type: 'webdav', name: 'DAV', fixed: false, enabled: true, hasCredentials: true,
        config: { baseUrl: 'https://dav.example.com', createDirectory: false },
        credentials: { username: 'u', password: 'p' },
        quota: { enabled: false, limitGB: null, threshold: 95 },
      }
      await expect(moveWholeFile({} as Env, channel, file, 'new.png', 'image/png', async () => { throw new Error('db failed') }))
        .rejects.toThrow('db failed')
      expect(moves).toHaveLength(2)
      expect(moves[0]).toMatchObject({ source: 'https://dav.example.com/old.png', destination: 'https://dav.example.com/new.png', overwrite: 'F' })
      expect(moves[1]).toMatchObject({ source: 'https://dav.example.com/new.png', destination: 'https://dav.example.com/old.png', overwrite: 'F' })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
