// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { emptyPageContent, serializePageContent } from '../src/shared/inknote/parse'
import { InknoteStore } from '../src/worker/inknote/store'
import { readBackupInknote } from '../src/worker/inknote/backup'
import { searchInknote } from '../src/worker/inknote/search'
import { createInknoteShare } from '../src/worker/inknote/shares'
import { inknoteAssetIsReferenced } from '../src/worker/inknote/assets'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'
import type { Env } from '../src/worker/env'

const USER = '0123456789abcdefghjkmnpqrs'
const NOTE = '00000000000000000000000001'
const PAGE = '00000000000000000000000002'
const ASSET = '00000000000000000000000003'

let sqlite: DatabaseSync
let env: Env
let bucket: TestR2Bucket
let store: InknoteStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA journal_mode = OFF')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  bucket = testR2Bucket()
  env = testBindings(makeD1(sqlite), { FILES: bucket })
  store = new InknoteStore(env.DB, USER)
  sqlite.prepare(
    `INSERT INTO inknote_notes (
      user_id, id, notebook_id, title, title_key, paper_style, paper_color, paper_spacing,
      page_width, page_height, content_width, content_height, color_tag, pinned, page_count,
      content_bytes, cover_asset_id, rev, created_at, updated_at, deleted_at
    ) VALUES (?, ?, 'notebook', 'Secret title', 'secret title', 'line', 'white', 'normal',
      816, 1056, 816, 1056, NULL, 0, 1, 10, NULL, 1, 1, 1, NULL)`,
  ).run(USER, NOTE)
  const content = {
    ...emptyPageContent(),
    texts: [{
      id: 'text', x: 0, y: 0, w: 0.5, h: 0.1, text: 'secret searchable body', fontSize: 26,
      color: '#1e293b', align: 'left' as const, bold: false, italic: false, underline: false, hl: null, lh: 1.3, list: null,
    }],
    images: [{ id: 'img', x: 0, y: 0, w: 0.2, h: 0.2, assetId: ASSET, url: `/api/inknote/assets/${ASSET}`, rot: 0 }],
  }
  sqlite.prepare(
    `INSERT INTO inknote_pages (user_id, id, note_id, position, content, search_text, rev, created_at, updated_at)
     VALUES (?, ?, ?, 0, ?, 'secret searchable body', 1, 1, 1)`,
  ).run(USER, PAGE, NOTE, serializePageContent(content))
  sqlite.prepare(
    `INSERT INTO inknote_assets (user_id, id, note_id, page_id, kind, filename, mime, size, sha256, object_key, width, height, storage, created_at)
     VALUES (?, ?, ?, ?, 'image', 'secret.png', 'image/png', 3, 'hash', 'secret', NULL, NULL, 'r2', 1)`,
  ).run(USER, ASSET, NOTE, PAGE)
})

describe('Inknote note lock', () => {
  it('adds the encrypted flag to an existing note table', () => {
    sqlite.exec('ALTER TABLE inknote_notes DROP COLUMN encrypted')
    const migration = SCHEMA_MIGRATIONS.find((entry) => entry.version === 566)
    expect(migration).toBeDefined()
    for (const statement of migration!.statements) sqlite.exec(statement)
    expect(sqlite.prepare('PRAGMA table_info(inknote_notes)').all()).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'encrypted', dflt_value: '0' })]))
  })

  it('stores only ciphertext and removes the note from search and backups', async () => {
    const locked = await store.lockNote(NOTE, { payload: 'sealed-payload', assetIds: [ASSET], baseRev: 1 }, env)
    expect(locked.note).toMatchObject({ encrypted: true, title: 'Locked note', sealed: { payload: 'sealed-payload' } })
    expect(locked.pages[0]).toMatchObject({ encrypted: true, content: emptyPageContent() })
    expect((await searchInknote(env.DB, USER, { q: 'secret' })).total).toBe(0)
    expect(await readBackupInknote(env, USER)).toBeNull()
    expect(await inknoteAssetIsReferenced(env, USER, ASSET)).toBe(true)
    await expect(store.savePageContent(NOTE, PAGE, serializePageContent(emptyPageContent()), 2)).rejects.toThrow('Unlock the note')
    await expect(createInknoteShare(env.DB, USER, NOTE, 'view')).rejects.toThrow('Unlock the note')
    expect(await readBackupInknote(env, USER)).toBeNull()
  })

  it('restores plaintext and search only after a valid unlock', async () => {
    await store.lockNote(NOTE, { payload: 'sealed-payload', assetIds: [ASSET], baseRev: 1 }, env)
    const content = {
      ...emptyPageContent(),
      texts: [{
        id: 'text', x: 0, y: 0, w: 0.5, h: 0.1, text: 'restored searchable body', fontSize: 26,
        color: '#1e293b', align: 'left' as const, bold: false, italic: false, underline: false, hl: null, lh: 1.3, list: null,
      }],
    }
    const unlocked = await store.unlockNote(NOTE, { title: 'Restored title', pages: [{ id: PAGE, content: serializePageContent(content) }], baseRev: 2 })
    expect(unlocked.note).toMatchObject({ encrypted: false, title: 'Restored title', rev: 3 })
    expect(unlocked.pages[0]?.content.texts[0]?.text).toBe('restored searchable body')
    expect((await searchInknote(env.DB, USER, { q: 'restored' })).total).toBe(1)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM inknote_note_locks').get()).toEqual({ n: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM inknote_note_lock_assets').get()).toEqual({ n: 0 })
  })

  it('rejects stale lock revisions and mismatched unlock pages', async () => {
    await expect(store.lockNote(NOTE, { payload: 'sealed-payload', assetIds: [ASSET], baseRev: 0 }, env)).rejects.toThrow('changed elsewhere')
    await store.lockNote(NOTE, { payload: 'sealed-payload', assetIds: [ASSET], baseRev: 1 }, env)
    await expect(store.unlockNote(NOTE, { title: 'Restored', pages: [{ id: '00000000000000000000000009', content: serializePageContent(emptyPageContent()) }], baseRev: 2 })).rejects.toThrow('match the locked note')
  })
})
