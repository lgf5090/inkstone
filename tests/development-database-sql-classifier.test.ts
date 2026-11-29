import { describe, expect, it } from 'vitest'
import { isWriteSql } from '../src/shared/cloudflare/sql-utils'

describe('database SQL write classification', () => {
  it('treats ANALYZE and PRAGMA setters as writes, including schema-qualified forms', () => {
    expect(isWriteSql('ANALYZE')).toBe(true)
    expect(isWriteSql('ANALYZE users')).toBe(true)
    for (const sql of [
      'PRAGMA page_size = 65536',
      'PRAGMA page_size(65536)',
      "PRAGMA encoding = 'UTF-16'",
      'PRAGMA main.page_size = 65536',
      'PRAGMA main.page_size(65536)',
      "PRAGMA main.encoding = 'UTF-16'",
      'PRAGMA page_size.unknown_setting',
    ]) {
      expect(isWriteSql(sql), sql).toBe(true)
    }
  })

  it('keeps read-only PRAGMA forms readable', () => {
    for (const sql of [
      'PRAGMA page_size',
      'PRAGMA encoding',
      'PRAGMA main.page_size',
      'PRAGMA main.encoding',
      'PRAGMA main.table_info(users)',
      'PRAGMA page_size /* = 1 */',
    ]) {
      expect(isWriteSql(sql), sql).toBe(false)
    }
  })
})
