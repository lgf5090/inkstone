import { Parser } from 'htmlparser2'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { NAV_LIMITS, type NavArchive, type NavHighlight, type NavLink } from '@shared/nav/model'
import { deleteNavObject, putNavObject, selectNavStorage } from './storage'
import { guardedFetch, readGuardedBytes } from './safe-fetch'

const ARCHIVE_HTML_BYTES = 2 * 1024 * 1024
const ARCHIVE_TEXT_CHARS = 1_000_000
const BLOCKED_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template'])
const BLOCK_TAGS = new Set(['p', 'div', 'br', 'li', 'h1', 'h2', 'h3', 'h4', 'article', 'section', 'tr'])

export function extractArchiveText(html: string): { title: string; text: string } {
  let title = ''
  let inTitle = false
  let blocked = 0
  const parts: string[] = []
  const parser = new Parser({
    onopentag(name, attributes) {
      if (BLOCKED_TAGS.has(name)) blocked++
      if (name === 'title') inTitle = true
      if (name === 'meta' && (attributes.property ?? attributes.name ?? '').toLowerCase() === 'og:title' && !title) title = attributes.content ?? ''
      if (!blocked && BLOCK_TAGS.has(name)) parts.push('\n')
    },
    ontext(text) {
      if (inTitle && !title) title = text
      if (!blocked) parts.push(text)
    },
    onclosetag(name) {
      if (name === 'title') inTitle = false
      if (BLOCKED_TAGS.has(name) && blocked > 0) blocked--
      if (!blocked && BLOCK_TAGS.has(name)) parts.push('\n')
    },
  })
  parser.write(html)
  parser.end()
  const text = parts.join('').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, ARCHIVE_TEXT_CHARS)
  return { title: title.replace(/\s+/g, ' ').trim().slice(0, NAV_LIMITS.title), text }
}

function objectKey(userId: string, linkId: string): string {
  return `nav/archives/${userId}/${linkId}.txt`
}

export async function captureNavArchive(env: Env, userId: string, link: NavLink): Promise<NavArchive> {
  const result = await guardedFetch(link.url, { method: 'GET', timeoutMs: 10_000, maxRedirects: 3 })
  if (result.error) throw new ApiError(502, 'nav_archive_unavailable', 'The page could not be archived')
  if (!result.response.ok) throw new ApiError(502, 'nav_archive_unavailable', `Archive fetch failed: HTTP ${result.response.status}`)
  if (!(result.response.headers.get('content-type') ?? '').toLowerCase().includes('text/html')) throw new ApiError(415, 'nav_archive_invalid', 'Only HTML pages can be archived')
  const bytes = await readGuardedBytes(result.response, ARCHIVE_HTML_BYTES)
  if (!bytes?.byteLength) throw new ApiError(502, 'nav_archive_unavailable', 'The page was empty')
  const extracted = extractArchiveText(new TextDecoder().decode(bytes))
  if (!extracted.text) throw new ApiError(422, 'nav_archive_invalid', 'No readable text was found')
  const kind = selectNavStorage(env)
  if (!kind) throw new ApiError(503, 'storage_unavailable', 'Archive storage is not configured')
  const key = objectKey(userId, link.id)
  const encoded = new TextEncoder().encode(extracted.text)
  await putNavObject(env, kind, key, encoded, 'text/plain; charset=utf-8')
  const now = Date.now()
  await env.DB.prepare(`INSERT INTO nav_archives (user_id, link_id, title, object_key, content_type, content_text, byte_size, created_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
    ON CONFLICT(user_id, link_id) DO UPDATE SET title = excluded.title, object_key = excluded.object_key, content_type = excluded.content_type, content_text = excluded.content_text, byte_size = excluded.byte_size, created_at = excluded.created_at`)
    .bind(userId, link.id, extracted.title || link.title, key, 'text/plain; charset=utf-8', extracted.text, encoded.byteLength, now).run()
  await env.DB.prepare('DELETE FROM nav_archive_fts WHERE user_id = ?1 AND link_id = ?2').bind(userId, link.id).run()
  await env.DB.prepare('INSERT INTO nav_archive_fts (link_id, user_id, text) VALUES (?1, ?2, ?3)').bind(link.id, userId, extracted.text).run()
  return { linkId: link.id, title: extracted.title || link.title, text: extracted.text, createdAt: now, highlights: await listNavHighlights(env.DB, userId, link.id) }
}

export async function readNavArchive(env: Env, userId: string, linkId: string): Promise<NavArchive | null> {
  const row = await env.DB.prepare('SELECT link_id, title, content_text, created_at FROM nav_archives WHERE user_id = ?1 AND link_id = ?2').bind(userId, linkId).first<{ link_id: string; title: string; content_text: string; created_at: number }>()
  if (!row) return null
  return { linkId: row.link_id, title: row.title, text: row.content_text, createdAt: row.created_at, highlights: await listNavHighlights(env.DB, userId, linkId) }
}

export async function listNavHighlights(db: D1Database, userId: string, linkId: string): Promise<NavHighlight[]> {
  const { results } = await db.prepare('SELECT id, link_id, quote, note, created_at FROM nav_highlights WHERE user_id = ?1 AND link_id = ?2 ORDER BY created_at ASC').bind(userId, linkId).all<{ id: string; link_id: string; quote: string; note: string; created_at: number }>()
  return results.map((row) => ({ id: row.id, linkId: row.link_id, quote: row.quote, note: row.note, createdAt: row.created_at }))
}

export async function addNavHighlight(db: D1Database, userId: string, linkId: string, quote: string, note: string): Promise<NavHighlight> {
  const highlight: NavHighlight = { id: newId(), linkId, quote, note, createdAt: Date.now() }
  await db.prepare('INSERT INTO nav_highlights (user_id, id, link_id, quote, note, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
    .bind(userId, highlight.id, linkId, quote, note, highlight.createdAt).run()
  return highlight
}

export async function findNavHighlightLink(db: D1Database, userId: string, id: string): Promise<string | null> {
  const row = await db.prepare('SELECT link_id FROM nav_highlights WHERE user_id = ?1 AND id = ?2').bind(userId, id).first<{ link_id: string }>()
  return row?.link_id ?? null
}

export async function deleteNavHighlight(db: D1Database, userId: string, id: string): Promise<void> {
  await db.prepare('DELETE FROM nav_highlights WHERE user_id = ?1 AND id = ?2').bind(userId, id).run()
}

export async function archivedLinkIds(db: D1Database, userId: string): Promise<Set<string>> {
  const { results } = await db.prepare('SELECT link_id FROM nav_archives WHERE user_id = ?1').bind(userId).all<{ link_id: string }>()
  return new Set(results.map((row) => row.link_id))
}

export async function archiveSearchMatches(db: D1Database, userId: string, query: string): Promise<Set<string>> {
  const tokens = query.match(/[\p{L}\p{N}]+/gu)?.slice(0, 20).map((token) => `"${token.replaceAll('"', '""')}"`) ?? []
  if (!tokens.length) return new Set()
  const { results } = await db.prepare('SELECT link_id FROM nav_archive_fts WHERE nav_archive_fts MATCH ? AND user_id = ?').bind(tokens.join(' AND '), userId).all<{ link_id: string }>()
  return new Set(results.map((row) => row.link_id))
}

const ARCHIVE_ORPHAN_RETENTION_MS = 24 * 60 * 60 * 1000
const ARCHIVE_ORPHAN_SCAN_LIMIT = 200
const ARCHIVE_ORPHAN_SCAN_PAGES = 5

export async function pruneOrphanNavArchiveObjects(env: Env): Promise<number> {
  if (!env.FILES) return 0
  const cutoff = Date.now() - ARCHIVE_ORPHAN_RETENTION_MS
  let cursor: string | undefined
  let removed = 0
  for (let page = 0; page < ARCHIVE_ORPHAN_SCAN_PAGES; page += 1) {
    const listed = await env.FILES.list({ prefix: 'nav/archives/', cursor, limit: ARCHIVE_ORPHAN_SCAN_LIMIT })
    for (const object of listed.objects) {
      if (object.uploaded.getTime() >= cutoff) continue
      const match = /^nav\/archives\/([^/]+)\/([^/]+)\.txt$/.exec(object.key)
      if (!match) continue
      const row = await env.DB.prepare('SELECT 1 FROM nav_archives WHERE user_id = ?1 AND link_id = ?2')
        .bind(match[1], match[2]).first()
      if (row) continue
      await deleteNavObject(env, 'r2', object.key)
      removed += 1
    }
    if (!listed.truncated || !listed.cursor) break
    cursor = listed.cursor
  }
  return removed
}
