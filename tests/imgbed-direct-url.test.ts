// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { createToken } from '../src/worker/imgbed/tokens'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import { clientPublicFileUrl } from '../src/worker/imgbed/storage'
import type { ResolvedChannel } from '../src/worker/imgbed/channels'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const env = testBindings(db, { FILES: testR2Bucket() })
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedUploadRoutes)
  return { db, env, app }
}

describe('imgbed direct URL policy', () => {
  it('does not expose a direct URL unless the channel opts in', () => {
    const channel: ResolvedChannel = {
      id: 'c', type: 'cfr2', name: 'R2', fixed: false, enabled: true, hasCredentials: true,
      config: { publicUrl: 'https://cdn.example.com', directUrlEnabled: false }, credentials: {},
      quota: { enabled: false, limitGB: null, threshold: 95 },
    }
    expect(clientPublicFileUrl(channel, 'a.png')).toBe('')
    expect(clientPublicFileUrl({ ...channel, config: { ...channel.config, directUrlEnabled: true } }, 'a.png'))
      .toBe('https://cdn.example.com/imgbed/images/a.png')
  })

  it('omits publicUrl from upload responses by default', async () => {
    const { db, env, app } = setup()
    await db.prepare(`INSERT INTO imgbed_channels
      (id,type,name,config,credentials_ciphertext,credentials_hint,enabled,fixed,quota_enabled,quota_limit_gb,quota_threshold,position,created_at,updated_at)
      VALUES ('custom','cfr2','Custom',?1,'','{}',1,0,0,NULL,95,0,1,1)`)
      .bind(JSON.stringify({ publicUrl: 'https://cdn.example.com', directUrlEnabled: false })).run()
    const bearer = (await createToken(db, { name: 'upload', scopes: ['upload'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
    const form = new FormData()
    form.append('file', new File([new TextEncoder().encode('hello')], 'hello.txt', { type: 'text/plain' }))
    const response = await app.request('/api/imgbed/upload?uploadChannel=cfr2&channelName=Custom', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}` }, body: form,
    }, env)
    expect(response.status).toBe(200)
    const body = await response.json() as { publicUrl?: string }[]
    expect(body[0]?.publicUrl).toBeUndefined()
  })
})
