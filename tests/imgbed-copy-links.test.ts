// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { imgbedSettingsRoutes } from '../src/worker/imgbed/settings-routes'
import { insertFile, saveSettingsGroup } from '../src/worker/imgbed/store'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const bucket = testR2Bucket()
  const env = testBindings(db, { FILES: bucket })
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-user') === 'owner') c.set('user', { id: 'owner', username: 'owner', name: 'owner', avatarUrl: '', login: 'owner', role: 'owner', createdAt: 1, settingsRaw: '' })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedManageRoutes)
  app.route('/api/imgbed', imgbedSettingsRoutes)
  return { db, env, app }
}

describe('imgbed link generation consistency', () => {
  it('uses urlPrefix and channel CDN consistently for copy-links and config', async () => {
    const { db, env, app } = setup()
    await db.prepare(`INSERT INTO imgbed_channels
      (id,type,name,config,credentials_ciphertext,credentials_hint,enabled,fixed,quota_enabled,quota_limit_gb,quota_threshold,position,created_at,updated_at)
      VALUES ('custom-cdn','cfr2','CDN',?1,'','{}',1,0,0,NULL,95,0,1,1)`)
      .bind(JSON.stringify({ publicUrl: 'https://cdn.example.com/', directUrlEnabled: true })).run()
    await insertFile(db, {
      id: 'folder/a.png', objectKey: 'imgbed/images/folder/a.png', fileName: 'a.png', fileType: 'image/png', sizeBytes: 4,
      width: null, height: null, uploadIp: null, uploadAddress: null,
      source: 'cfr2', channel: 'CloudflareR2', channelName: 'CDN', channelId: 'custom-cdn', uploaderId: null, createdAt: 1,
    })
    await saveSettingsGroup(db, 'page', { urlPrefix: 'https://img.example.com/' })
    const headers = { 'x-test-user': 'owner', 'content-type': 'application/json' }
    const copy = async (format: string): Promise<string> => {
      const response = await app.request('/api/imgbed/manage/files/copy-links', {
        method: 'POST', headers, body: JSON.stringify({ ids: ['folder/a.png'], format }),
      }, env)
      expect(response.status).toBe(200)
      return (await response.json() as { links: string }).links
    }
    expect(await copy('originUrl')).toBe('https://img.example.com/folder/a.png')
    expect(await copy('mdUrl')).toBe('![a.png](https://img.example.com/folder/a.png)')
    expect(await copy('htmlUrl')).toBe('<img src="https://img.example.com/folder/a.png" alt="a.png" width="100%" />')
    expect(await copy('bbUrl')).toBe('[img]https://img.example.com/folder/a.png[/img]')
    expect(await copy('publicUrl')).toBe('https://cdn.example.com/imgbed/images/folder/a.png')

    const config = await app.request('/api/imgbed/config', { headers: { 'x-test-user': 'owner' } }, env)
    expect(config.status).toBe(200)
    const body = await config.json() as { page: { urlPrefix: string }; channels: { id: string; publicUrl?: string }[] }
    expect(body.page.urlPrefix).toBe('https://img.example.com/')
    expect(body.channels.find((channel) => channel.id === 'custom-cdn')?.publicUrl).toBe('https://cdn.example.com')
  })
})