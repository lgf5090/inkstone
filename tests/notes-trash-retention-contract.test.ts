// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  NOTES_TRASH_RETENTION_DAYS_DEFAULT,
  NOTES_TRASH_RETENTION_DAYS_MAX,
  NOTES_TRASH_RETENTION_DAYS_MIN,
} from '../src/shared/constants-notes'
import { mergeSettings } from '../src/shared/settings-merge'
import { DEFAULT_SETTINGS } from '../src/shared/settings-defaults'

const root = resolve(__dirname, '..')
const source = (path: string) => readFileSync(resolve(root, path), 'utf8')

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

  it('the shipped copy names the automatic deletion window instead of promising indefinite recovery', () => {
    const zh = source('src/shared/locales/zh-CN.ts')
    const en = source('src/shared/locales/en-US.ts')
    const zhRemain = zh.match(/"notes\.deleted_notes_remain_until_you_restore_or_clear_them": "([^"]+)"/)?.[1] ?? ''
    const zhRestore = zh.match(/"notes\.restore_it_from_trash_at_any_time": "([^"]+)"/)?.[1] ?? ''
    const enRemain = en.match(/"notes\.deleted_notes_remain_until_you_restore_or_clear_them": "([^"]+)"/)?.[1] ?? ''
    const enRestore = en.match(/"notes\.restore_it_from_trash_at_any_time": "([^"]+)"/)?.[1] ?? ''
    for (const value of [zhRemain, zhRestore]) {
      expect(value).toContain('30 天')
      expect(value).toContain('自动永久删除')
    }
    for (const value of [enRemain, enRestore]) {
      expect(value).toContain('30 days')
      expect(value.toLowerCase()).toContain('automatically')
    }
    expect(zhRestore).not.toBe('可以随时从回收站恢复。')
    expect(enRestore).not.toBe('Restore it from trash at any time.')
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

  it('the server sweep resolves each account retention from stored settings', () => {
    const purge = source('src/worker/notes/notes-purge.ts')
    expect(purge).toContain('chat_settings')
    expect(purge).toContain('trashRetentionDays')
    expect(purge).not.toContain('NOTES_TRASH_RETENTION_DAYS = 30')
  })
})