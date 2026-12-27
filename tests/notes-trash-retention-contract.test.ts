// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSchema } from '../src/worker/db/schema-required'
import { purgeExpiredNotesTrash } from '../src/worker/notes/notes-purge'
import { trashRetentionCopy } from '../src/client/features/list/trash-retention-copy'
import { EN_US_MESSAGES } from '../src/shared/locales/en-US'
import { ZH_CN_MESSAGES } from '../src/shared/locales/zh-CN'
import {
  NOTES_TRASH_RETENTION_DAYS_DEFAULT,
  NOTES_TRASH_RETENTION_DAYS_MAX,
  NOTES_TRASH_RETENTION_DAYS_MIN,
} from '../src/shared/constants-notes'
import { mergeSettings } from '../src/shared/settings-merge'
import { DEFAULT_SETTINGS } from '../src/shared/settings-defaults'
import { makeD1 } from './doubles/d1-sqlite'

const root = resolve(__dirname, '..')
const source = (path: string) => readFileSync(resolve(root, path), 'utf8')
const DAY_MS = 86_400_000

function message(catalog: Record<string, string>, key: string, params?: { days: number }): string {
  const template = catalog[key] ?? ''
  if (!params)
    return template
  return template.replace(/\{days\}/g, String(params.days))
}

async function freshDb(): Promise<D1Database> {
  const db = makeD1(new DatabaseSync(':memory:'))
  await createSchema(db)
  return db
}

async function seedUser(db: D1Database, id: string, settings: Record<string, unknown>): Promise<void> {
  await db.prepare(
    `INSERT INTO users (id, username, password_hash, login, settings, created_at, last_seen_at)
     VALUES (?1, ?1, 'hash', ?1, ?2, 1, 1)`,
  ).bind(id, JSON.stringify(settings)).run()
}

async function seedTrashedNote(db: D1Database, id: string, userId: string, deletedAt: number): Promise<void> {
  await db.prepare(
    `INSERT INTO notes (id, user_id, title, content, created_at, updated_at, deleted_at)
     VALUES (?1, ?2, 'Trashed', 'old', ?3, ?3, ?4)`,
  ).bind(id, userId, deletedAt, deletedAt).run()
}

describe('notes trash retention contract', () => {
  it('defaults to 30 days and clamps stored values to 0 or the supported window', () => {
    expect(DEFAULT_SETTINGS.notes.trashRetentionDays).toBe(30)
    expect(NOTES_TRASH_RETENTION_DAYS_DEFAULT).toBe(30)
    expect(mergeSettings({}).notes.trashRetentionDays).toBe(30)
    expect(mergeSettings({ notes: { trashRetentionDays: 0 } }).notes.trashRetentionDays).toBe(0)
    expect(mergeSettings({ notes: { trashRetentionDays: NOTES_TRASH_RETENTION_DAYS_MIN } }).notes.trashRetentionDays).toBe(NOTES_TRASH_RETENTION_DAYS_MIN)
    expect(mergeSettings({ notes: { trashRetentionDays: 60 } }).notes.trashRetentionDays).toBe(60)
    expect(mergeSettings({ notes: { trashRetentionDays: NOTES_TRASH_RETENTION_DAYS_MAX } }).notes.trashRetentionDays).toBe(NOTES_TRASH_RETENTION_DAYS_MAX)
    expect(mergeSettings({ notes: { trashRetentionDays: 3 } }).notes.trashRetentionDays).toBe(7)
    expect(mergeSettings({ notes: { trashRetentionDays: 9999 } }).notes.trashRetentionDays).toBe(365)
    expect(mergeSettings({ notes: { trashRetentionDays: '14' } }).notes.trashRetentionDays).toBe(30)
  })

  it('names the account retention window in both languages and has an indefinite-retention variant', () => {
    const zh = ZH_CN_MESSAGES as Record<string, string>
    const en = EN_US_MESSAGES as Record<string, string>
    for (const kind of ['confirm', 'empty'] as const) {
      const daysCopy = trashRetentionCopy(kind, 90)
      const zhDays = message(zh, daysCopy.key, daysCopy.params)
      const enDays = message(en, daysCopy.key, daysCopy.params)
      expect(zhDays).toContain('90 天')
      expect(zhDays).not.toContain('30 天')
      expect(enDays).toContain('90 days')
      expect(enDays).not.toContain('30 days')

      const neverCopy = trashRetentionCopy(kind, 0)
      expect(neverCopy.params).toBeUndefined()
      const zhNever = message(zh, neverCopy.key)
      const enNever = message(en, neverCopy.key)
      expect(zhNever).toContain('一直')
      expect(zhNever).not.toContain('30 天')
      expect(enNever.toLowerCase()).toContain('indefinitely')
      expect(enNever).not.toContain('30 days')
    }
    expect(trashRetentionCopy('confirm', -1).params).toEqual({ days: NOTES_TRASH_RETENTION_DAYS_DEFAULT })
  })

  it('exposes the setting in the notes settings panel and shows the countdown in trash rows', () => {
    const panel = source('src/client/features/settings/NotesSettings.tsx')
    expect(panel).toContain('trashRetentionDays')
    expect(panel).toContain('settings.trash_retention')
    expect(panel).toContain('settings.trash_retention_never')
    const rows = source('src/client/features/list/NoteListRows.tsx')
    expect(rows).toContain('notes.trash_retention_days_left')
    expect(rows).toContain('notes.trash_retention_never')
    expect(rows).toContain('data-trash-retention')
  })

  it('purges per-account trash using the retained settings in users.settings', async () => {
    const db = await freshDb()
    const now = 1_700_000_000_000
    await seedUser(db, 'forever', { notes: { trashRetentionDays: 0 } })
    await seedUser(db, 'short', { notes: { trashRetentionDays: 7 } })
    await seedUser(db, 'long', { notes: { trashRetentionDays: 90 } })

    await seedTrashedNote(db, 'forever-note', 'forever', now - 400 * DAY_MS)
    await seedTrashedNote(db, 'short-purged', 'short', now - 8 * DAY_MS)
    await seedTrashedNote(db, 'short-kept', 'short', now - 6 * DAY_MS)
    await seedTrashedNote(db, 'long-purged', 'long', now - 100 * DAY_MS)
    await seedTrashedNote(db, 'long-kept', 'long', now - 45 * DAY_MS)

    expect(await purgeExpiredNotesTrash(db, now, false)).toBe(2)
    const remaining = await db.prepare('SELECT id FROM notes ORDER BY id').all<{ id: string }>()
    expect((remaining.results ?? []).map((row) => row.id)).toEqual(['forever-note', 'long-kept', 'short-kept'])
  })

  it('prunes auto-created tags orphaned by permanent trash purge while keeping manual tags', async () => {
    const db = await freshDb()
    const now = 1_700_000_000_000
    await seedUser(db, 'sweeper', { notes: { trashRetentionDays: 7 } })
    await seedTrashedNote(db, 'trashed-note', 'sweeper', now - 8 * DAY_MS)
    await db.batch([
      db.prepare(`INSERT INTO tags (id, user_id, name, is_manual, created_at) VALUES ('t-auto', 'sweeper', 'auto', 0, 1)`),
      db.prepare(`INSERT INTO tags (id, user_id, name, is_manual, created_at) VALUES ('t-manual', 'sweeper', 'manual', 1, 1)`),
      db.prepare(`INSERT INTO note_tags (note_id, tag_id) VALUES ('trashed-note', 't-auto')`),
      db.prepare(`INSERT INTO note_tags (note_id, tag_id) VALUES ('trashed-note', 't-manual')`),
    ])

    expect(await purgeExpiredNotesTrash(db, now, false)).toBe(1)
    const tags = await db.prepare('SELECT id FROM tags ORDER BY id').all<{ id: string }>()
    expect((tags.results ?? []).map((row) => row.id)).toEqual(['t-manual'])
  })
})