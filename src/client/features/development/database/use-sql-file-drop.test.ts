import { describe, expect, it } from 'vitest'
import { isSqlFileName, MAX_SQL_DROP_BYTES } from './use-sql-file-drop'

describe('sql file drop helpers', () => {
  it('accepts sql files case-insensitively', () => {
    expect(isSqlFileName('dump.sql')).toBe(true)
    expect(isSqlFileName('BACKUP.SQL')).toBe(true)
    expect(isSqlFileName('dump.sqlite')).toBe(false)
    expect(MAX_SQL_DROP_BYTES).toBe(5 * 1024 * 1024)
  })
})