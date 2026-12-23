import { describe, expect, it } from 'vitest'
import { isSqlFileName, MAX_SQL_DROP_BYTES, readSqlFile } from './use-sql-file-drop'

describe('sql file drop helpers', () => {
  it('accepts sql files case-insensitively', () => {
    expect(isSqlFileName('dump.sql')).toBe(true)
    expect(isSqlFileName('BACKUP.SQL')).toBe(true)
    expect(isSqlFileName('dump.sqlite')).toBe(false)
    expect(MAX_SQL_DROP_BYTES).toBe(5 * 1024 * 1024)
  })

  it('reads sql files with size and extension guards', async () => {
    const file = { name: 'query.sql', size: 5, text: async () => 'SELECT 1;' }
    expect(await readSqlFile(file)).toEqual({ ok: true, text: 'SELECT 1;', fileName: 'query.sql' })
    expect(await readSqlFile({ ...file, name: 'notes.txt' })).toEqual({ ok: false, reason: 'type' })
    expect(await readSqlFile({ ...file, size: MAX_SQL_DROP_BYTES + 1 })).toEqual({ ok: false, reason: 'too_large' })
    expect(await readSqlFile({ ...file, text: async () => { throw new Error('denied') } })).toEqual({ ok: false, reason: 'unreadable' })
  })
})