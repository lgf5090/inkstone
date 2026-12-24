// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NavBackup } from '../src/shared/nav/model'
import { pruneOrphanNavArchiveObjects } from '../src/worker/nav/archives'
import { retryNavIconDeletions } from '../src/worker/nav/icon-store'
import { NAV_SCHEMA_STATEMENTS } from '../src/worker/nav/schema'
import { NavStore } from '../src/worker/nav/store'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'

const USER = 'b'.repeat(26)

let sqlite: DatabaseSync
let r2: ReturnType<typeof testR2Bucket>
let env: ReturnType<typeof testBindings>

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of NAV_SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  r2 = testR2Bucket()
  env = testBindings(makeD1(sqlite), { FILES: r2 })
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

function archiveKey(linkId: string): string {
  return `nav/archives/${USER}/${linkId}.txt`
}

function seedArtifacts(linkId: string): void {
  sqlite.prepare(`INSERT INTO nav_archives (user_id, link_id, title, object_key, content_type, content_text, byte_size, created_at)
    VALUES (?, ?, 'Archived', ?, 'text/plain; charset=utf-8', 'archived body text', 18, 1)`)
    .run(USER, linkId, archiveKey(linkId))
  sqlite.prepare('INSERT INTO nav_archive_fts (link_id, user_id, text) VALUES (?, ?, ?)').run(linkId, USER, 'archived body text')
  sqlite.prepare('INSERT INTO nav_highlights (user_id, id, link_id, quote, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(USER, `${linkId}-hl`, linkId, 'quote', 'note', 1)
}

function artifactCounts(): { archives: number; fts: number; highlights: number; outbox: number } {
  const count = (table: string): number => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
  return {
    archives: count('nav_archives'),
    fts: count('nav_archive_fts'),
    highlights: count('nav_highlights'),
    outbox: count('nav_icon_deletions'),
  }
}

async function seedLink(nav: NavStore) {
  const category = await nav.createCategory({ name: 'Reads', icon: 'folder', parentId: null, passwordHash: null, useDefaultPassword: false })
  const link = await nav.createLink({
    title: 'Article', url: 'https://article.example/', icon: null, description: null,
    categoryId: category.id, pinned: false,
  })
  return { category, link }
}

describe('navigation link artifact cleanup', () => {
  it('keeps archives while a link sits in the trash and removes them on permanent delete', async () => {
    const nav = new NavStore(env.DB, USER)
    const { link } = await seedLink(nav)
    seedArtifacts(link.id)
    await r2.put(archiveKey(link.id), new TextEncoder().encode('archived body text'))

    await nav.deleteLinks([link.id])
    expect(artifactCounts()).toMatchObject({ archives: 1, fts: 1, highlights: 1, outbox: 0 })

    await nav.purgeTrash(link.id)
    expect(artifactCounts()).toEqual({ archives: 0, fts: 0, highlights: 0, outbox: 1 })
    expect(await retryNavIconDeletions(env)).toBe(1)
    expect(await r2.get(archiveKey(link.id))).toBeNull()
    expect(artifactCounts().outbox).toBe(0)
  })

  it('clears highlights and queues stored archives when an import overwrites a link', async () => {
    const nav = new NavStore(env.DB, USER)
    const { category, link } = await seedLink(nav)
    seedArtifacts(link.id)

    await nav.importData(
      [{ id: category.id, name: category.name, icon: category.icon, parentId: null, sortOrder: 0, createdAt: 1 }],
      [{
        id: link.id, title: 'Replaced', url: 'https://replaced.example/', icon: null, description: null,
        categoryId: category.id, tags: [], pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1,
      }],
      false, false, true,
    )
    expect(artifactCounts()).toEqual({ archives: 0, fts: 0, highlights: 0, outbox: 1 })
    expect(sqlite.prepare('SELECT object_key FROM nav_icon_deletions').get()).toEqual({ object_key: archiveKey(link.id) })
  })

  it('queues the stored archive object when a link URL changes', async () => {
    const nav = new NavStore(env.DB, USER)
    const { link } = await seedLink(nav)
    seedArtifacts(link.id)

    await nav.updateLink(link.id, { url: 'https://moved.example/' })

    expect(artifactCounts()).toEqual({ archives: 0, fts: 0, highlights: 0, outbox: 1 })
    expect(sqlite.prepare('SELECT object_key FROM nav_icon_deletions').get()).toEqual({ object_key: archiveKey(link.id) })
  })

  it('clears every stored artifact and queues archive objects when a snapshot replaces the tree', async () => {
    const nav = new NavStore(env.DB, USER)
    const { category, link } = await seedLink(nav)
    seedArtifacts(link.id)
    const backup = {
      format: 'inkstone-nav-backup', version: 1, createdAt: 1,
      categories: [{ id: 'cat-new', name: 'Fresh', icon: 'folder', parentId: null, sortOrder: 0, createdAt: 1, hasPassword: false, passwordMode: 'none' }],
      links: [{
        id: 'link-new', title: 'Fresh Link', url: 'https://fresh.example/', icon: null, description: null,
        categoryId: 'cat-new', tags: [], pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1,
      }],
      visits: {}, settings: {},
    } as unknown as NavBackup

    const result = await nav.restore(backup)
    expect(result.restoredLinks).toBe(1)
    expect(artifactCounts()).toEqual({ archives: 0, fts: 0, highlights: 0, outbox: 1 })
    expect(sqlite.prepare('SELECT object_key FROM nav_icon_deletions').get()).toEqual({ object_key: archiveKey(link.id) })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM nav_links WHERE id = ?').get(category.id)).toEqual({ n: 0 })
  })

  it('prunes old archive objects that have no metadata row', async () => {
    sqlite.prepare(`INSERT INTO nav_archives (user_id, link_id, title, object_key, content_type, content_text, byte_size, created_at)
      VALUES (?, 'kept-link', 'Kept', ?, 'text/plain', 'kept', 4, 1)`).run(USER, archiveKey('kept-link'))
    const old = new Date(Date.now() - 48 * 60 * 60_000)
    const fresh = new Date()
    vi.spyOn(r2, 'list').mockResolvedValue({
      objects: [
        { key: archiveKey('orphan-link'), uploaded: old },
        { key: archiveKey('fresh-orphan'), uploaded: fresh },
        { key: archiveKey('kept-link'), uploaded: old },
      ],
      truncated: false,
      delimitedPrefixes: [],
    } as unknown as R2Objects)
    await r2.put(archiveKey('orphan-link'), new Uint8Array([1]))
    await r2.put(archiveKey('fresh-orphan'), new Uint8Array([1]))
    await r2.put(archiveKey('kept-link'), new Uint8Array([1]))

    expect(await pruneOrphanNavArchiveObjects(env)).toBe(1)
    expect(await r2.get(archiveKey('orphan-link'))).toBeNull()
    expect(await r2.get(archiveKey('fresh-orphan'))).not.toBeNull()
    expect(await r2.get(archiveKey('kept-link'))).not.toBeNull()
  })
})