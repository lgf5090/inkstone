// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { createSchema } from '../src/worker/db/schema-required'
import { backfillNoteProperties } from '../src/worker/db/note-properties'
import { backfillNoteTaskReminders } from '../src/worker/db/note-task-reminders'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'backfill-owner'
const CONTENT = '---\nStatus: Active\n---\n- [ ] 提交周报 [due:: 2026-11-25]'

let sqlite: DatabaseSync
let db: D1Database

function addNote(id: string, encrypted: number, deletedAt: number | null): void {
  sqlite.prepare(
    `INSERT INTO notes (id, user_id, title, title_key, content, excerpt, rev, word_count, char_count,
       is_pinned, is_starred, is_archived, is_encrypted, position, content_hash, created_at, updated_at, deleted_at)
     VALUES (?, ?, 'Note', 'note', ?, '', 1, 1, 4, 0, 0, 0, ?, 0, 'hash', 1, 1, ?)`,
  ).run(id, USER, CONTENT, encrypted, deletedAt)
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  db = makeD1(sqlite)
  await createSchema(db)
  sqlite.prepare(`DELETE FROM app_meta WHERE key IN ('note-properties-index-v2', 'note-task-reminders-v1')`).run()
  addNote('plain-note', 0, null)
  addNote('locked-note', 1, null)
  addNote('trashed-note', 0, 10)
})

describe('note backfills skip encrypted and trashed bodies', () => {
  it('backfills properties only for live plaintext notes', async () => {
    await backfillNoteProperties(db)
    const rows = sqlite.prepare(
      'SELECT note_id, key, value_text FROM note_properties ORDER BY note_id, key',
    ).all() as Array<{ note_id: string; key: string; value_text: string }>
    expect(rows).toEqual([{ note_id: 'plain-note', key: 'Status', value_text: 'Active' }])
  })

  it('backfills task reminders only for live plaintext notes', async () => {
    await backfillNoteTaskReminders(db)
    const rows = sqlite.prepare(
      'SELECT note_id, title, due_day FROM note_task_reminders ORDER BY note_id',
    ).all() as Array<{ note_id: string; title: string; due_day: string }>
    expect(rows).toEqual([{ note_id: 'plain-note', title: '提交周报', due_day: '2026-11-25' }])
  })
})