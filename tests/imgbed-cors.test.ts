// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import { saveSettingsGroup } from '../src/worker/imgbed/store'
import { parseSecuritySettings } from '../src/shared/imgbed/settings'
import { createApp } from '../src/worker/app'
import type { AppBindings } from '../src/worker/env'

async function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const env = testBindings(db)
  await saveSettingsGroup(db, 'security', { access: { allowedClientOrigins: ['app://obsidian.md'] } })
  const app = new Hono<AppBindings>()
  app.route('/api/imgbed', imgbedUploadRoutes)
  return { app, env }
}

describe('imgbed client CORS', () => {
  it('allows the configured Obsidian origin on preflight and rejects unlisted origins', async () => {
    const { app, env } = await setup()
    const allowed = await app.request('/api/imgbed/upload', { method: 'OPTIONS', headers: { Origin: 'app://obsidian.md', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization' } }, env)
    expect(allowed.status).toBe(204)
    expect(allowed.headers.get('access-control-allow-origin')).toBe('app://obsidian.md')
    expect(allowed.headers.get('access-control-allow-headers')).toContain('authorization')
    const denied = await app.request('/api/imgbed/upload', { method: 'OPTIONS', headers: { Origin: 'https://untrusted.example' } }, env)
    expect(denied.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('keeps preflight working when mounted in the complete Worker app', async () => {
    const { env } = await setup()
    const app = createApp()
    const response = await app.request('/api/imgbed/upload', {
      method: 'OPTIONS', headers: { Origin: 'app://obsidian.md', 'Access-Control-Request-Method': 'POST' },
    }, env)
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe('app://obsidian.md')
  })

  it('keeps same-origin requests working and validates origin entries', async () => {
    const { app, env } = await setup()
    const response = await app.request('/api/imgbed/upload', { method: 'POST' }, env)
    expect(response.status).toBe(401)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    const crossOrigin = await app.request('/api/imgbed/upload', { method: 'POST', headers: { Origin: 'app://obsidian.md' } }, env)
    expect(crossOrigin.status).toBe(401)
    expect(crossOrigin.headers.get('access-control-allow-origin')).toBe('app://obsidian.md')
    const parsed = parseSecuritySettings({ access: { allowedClientOrigins: ['app://obsidian.md', 'https://img.example', '*', 'not-an-origin'] } })
    expect(parsed.access.allowedClientOrigins).toEqual(['app://obsidian.md', 'https://img.example'])
  })
})
