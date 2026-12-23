// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'

vi.mock('sql.js/dist/sql-wasm.wasm?url', () => ({ default: 'sql-wasm.wasm' }))
import { initI18nForReading, setLocale } from '../src/client/lib/i18n'
import { getDatabaseCapabilities } from '../src/client/features/development/database/drivers'
import { databaseCapabilityReason, databaseCapabilitySummary } from '../src/client/features/development/database/capability-text'
import { queryLimitReason } from '../src/client/features/development/database/query-tab-support'
import { RowMutationConflictError } from '../src/client/features/development/database/row-ops'
import { DataTransferCancelledError } from '../src/client/features/development/database/transfer-insert'
import { assertLocalSqliteHeader } from '../src/client/features/development/database/sqlite-memory'

describe('database Studio zh-CN error localization', () => {
  it('renders query limits, capabilities and errors in Chinese without English source sentences', async () => {
    await initI18nForReading('zh-CN')
    try {
      const sqlLimit = queryLimitReason(getDatabaseCapabilities('d1'), 'D1', 200 * 1024, 1)
      expect(sqlLimit).toContain('单条语句')
      expect(sqlLimit).not.toContain('exceeds')
      const parameterLimit = queryLimitReason(getDatabaseCapabilities('d1'), 'D1', 1, 200)
      expect(parameterLimit).toContain('参数')
      expect(parameterLimit).not.toContain('exceeds')
      expect(databaseCapabilityReason('d1', 'canCancelQuery')).toContain('无法取消')
      expect(databaseCapabilitySummary('sqlite')).toContain('本地 SQLite')
      expect(new RowMutationConflictError().message).toContain('该行在加载后已被修改')
      expect(new DataTransferCancelledError().message).toBe('数据操作已取消。')
      expect(() => assertLocalSqliteHeader(new Uint8Array([1, 2, 3]))).toThrow('不是有效的 SQLite 文件头')
    } finally {
      await setLocale('en-US', false)
    }
  })
})