// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings } from '../src/worker/env'
import { ApiError, errorResponse } from '../src/worker/lib/errors'
import { musicSharePageRoutes } from '../src/worker/routes/music-share'
import { makeD1 } from './doubles/d1-sqlite'

const SHELL = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Inkstone</title>
    <script type="module" src="/assets/index.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>`

const HOSTILE_NAME = "A $& $' $` $$ playlist"
const SLUG = 'a'.repeat(20)

let sqlite: DatabaseSync
let db: D1Database
const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.route('/m', musicSharePageRoutes)

function env(): AppBindings['Bindings'] {
  return {
    DB: db,
    APP_NAME: 'Inkstone',
    ASSETS: { fetch: async () => new Response(SHELL, { headers: { 'Content-Type': 'text/html' } }) },
  } as unknown as AppBindings['Bindings']
}

function insertSharedPlaylist(name: string): void {
  sqlite.prepare(
    `INSERT INTO music_playlist (user_id, id, name, description, cover_url, share_slug, created_at, updated_at)
     VALUES ('u1', 'p1', ?1, 'desc', '', ?2, 1, 1)`,
  ).run(name, SLUG)
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

describe('music share page shell', () => {
  it('keeps the shell intact when the playlist name contains replacement patterns', async () => {
    insertSharedPlaylist(HOSTILE_NAME)
    const response = await app.request(`/m/${SLUG}`, {}, env())
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const html = await response.text()
    expect(html.match(/<\/head>/g)).toHaveLength(1)
    expect(html.match(/<script type="module"/g)).toHaveLength(1)
    expect(html).toContain('<meta property="og:title" content="A $&amp; $&#39; $` $$ playlist" />')
    expect(html).not.toContain('</head>    <meta')
    expect(html.indexOf('<meta property="og:title"')).toBeLessThan(html.indexOf('</head>'))
    expect(html).toContain('</head>\n  <body>')
  })

  it('renders the default shell for unknown slugs and escapes plain names', async () => {
    insertSharedPlaylist('Road <Trip>')
    const found = await (await app.request(`/m/${SLUG}`, {}, env())).text()
    expect(found).toContain('<title>Road &lt;Trip&gt; · Inkstone</title>')
    expect(found).not.toContain('<title>Inkstone</title>')
    const missing = await (await app.request(`/m/${'b'.repeat(20)}`, {}, env())).text()
    expect(missing).toContain('<title>Shared playlist · Inkstone</title>')
    expect(missing).toContain('A playlist shared from Inkstone')
  })
})