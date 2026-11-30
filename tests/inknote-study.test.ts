// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { emptyPageContent, serializePageContent } from '../src/shared/inknote/parse'
import { createInknoteStudyCard, deleteInknoteStudyCard, listInknoteStudyCards, rateInknoteStudyCard } from '../src/worker/inknote/study'
import { readBackupInknote } from '../src/worker/inknote/backup'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'
import type { Env } from '../src/worker/env'

const USER = '0123456789abcdefghjkmnpqrs'
const OTHER = '0123456789abcdefghjkmnpqrt'
const NOTE = '00000000000000000000000001'
const PAGE = '00000000000000000000000002'

let sqlite: DatabaseSync
let env: Env
let bucket: TestR2Bucket

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA journal_mode = OFF')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  bucket = testR2Bucket()
  env = testBindings(makeD1(sqlite), { FILES: bucket })
  sqlite.prepare(
    `INSERT INTO inknote_notes (
      user_id, id, notebook_id, title, title_key, paper_style, paper_color, paper_spacing,
      page_width, page_height, content_width, content_height, color_tag, pinned, page_count,
      content_bytes, cover_asset_id, rev, created_at, updated_at, deleted_at
    ) VALUES (?, ?, 'notebook', 'Study', 'study', 'line', 'white', 'normal',
      816, 1056, 816, 1056, NULL, 0, 1, 0, NULL, 1, 1, 1, NULL)`,
  ).run(USER, NOTE)
  sqlite.prepare(
    `INSERT INTO inknote_pages (user_id, id, note_id, position, content, search_text, rev, created_at, updated_at)
     VALUES (?, ?, ?, 0, ?, '', 1, 1, 1)`,
  ).run(USER, PAGE, NOTE, serializePageContent(emptyPageContent()))
})

describe('Inknote study cards', () => {
  it('creates, lists, schedules and deletes a card', async () => {
    const card = await createInknoteStudyCard(env.DB, USER, NOTE, PAGE, ' $x^2$ ', ' $2x$ ')
    expect(card).toMatchObject({ noteId: NOTE, pageId: PAGE, front: '$x^2$', back: '$2x$', reviews: 0 })
    expect(await listInknoteStudyCards(env.DB, USER, NOTE)).toEqual([card])
    const scheduled = await rateInknoteStudyCard(env.DB, USER, card.id, 'good')
    expect(scheduled).toMatchObject({ reviews: 1, intervalDays: 1 })
    expect(await deleteInknoteStudyCard(env.DB, USER, card.id)).toBe(true)
    expect(await listInknoteStudyCards(env.DB, USER)).toEqual([])
  })

  it('rejects pages from another note and hides cards from another account', async () => {
    await expect(createInknoteStudyCard(env.DB, USER, NOTE, '0'.repeat(26), 'Q', 'A')).rejects.toThrow('Page not found')
    const card = await createInknoteStudyCard(env.DB, USER, NOTE, PAGE, 'Q', 'A')
    expect(await listInknoteStudyCards(env.DB, OTHER)).toEqual([])
    expect(await rateInknoteStudyCard(env.DB, OTHER, card.id, 'good')).toBeNull()
  })

  it('includes cards in backups', async () => {
    await createInknoteStudyCard(env.DB, USER, NOTE, PAGE, 'Q', 'A')
    const backup = JSON.parse(await readBackupInknote(env, USER) ?? '{}') as { studyCards?: Array<{ front: string }> }
    expect(backup.studyCards).toEqual([expect.objectContaining({ front: 'Q', back: 'A' })])
  })
})
