import type {
  AddressCountryCode,
  AddressDisplayMode,
  AddressHistoryEntry,
  AddressHistoryInput,
  GeneratedAddress,
} from '@shared/tools/address/types'
import { ADDRESS_LIMITS, DEFAULT_ADDRESS_SETTINGS } from '@shared/tools/address/constants'
import { escapeLike, searchTextOf } from './record-store'

interface HistoryRow {
  user_id: string
  id: string
  country: string
  region_code: string
  display_mode: string
  data_json: string
  search_text: string
  created_at: number
}

function toHistory(row: HistoryRow): AddressHistoryEntry {
  return {
    id: row.id,
    country: row.country as AddressCountryCode,
    regionCode: row.region_code,
    displayMode: row.display_mode as AddressDisplayMode,
    data: JSON.parse(row.data_json) as GeneratedAddress,
    createdAt: row.created_at,
  }
}

export class AddressHistoryStore {
  constructor(
    private readonly db: D1Database,
    private readonly userId: string,
  ) {}

  async listHistory(options: {
    query?: string
    country?: AddressCountryCode
    limit?: number
    offset?: number
  } = {}): Promise<{ items: AddressHistoryEntry[]; total: number }> {
    const limit = options.limit ?? 30
    const offset = options.offset ?? 0
    const conditions: string[] = ['user_id = ?1']
    const params: unknown[] = [this.userId]
    let index = 2

    if (options.country) {
      conditions.push(`country = ?${index++}`)
      params.push(options.country)
    }
    if (options.query) {
      conditions.push(`search_text LIKE ?${index++} ESCAPE '\\'`)
      params.push(`%${escapeLike(options.query.toLowerCase())}%`)
    }

    const where = conditions.join(' AND ')
    const countRow = await this.db
      .prepare(`SELECT COUNT(*) AS total FROM tools_address_t_history WHERE ${where}`)
      .bind(...params)
      .first<{ total: number }>()

    const rows = await this.db
      .prepare(
        `SELECT * FROM tools_address_t_history
         WHERE ${where}
         ORDER BY created_at DESC
         LIMIT ?${index++} OFFSET ?${index++}`,
      )
      .bind(...params, limit, offset)
      .all<HistoryRow>()

    return {
      items: (rows.results ?? []).map(toHistory),
      total: countRow?.total ?? 0,
    }
  }

  async appendHistory(items: readonly AddressHistoryInput[]): Promise<number> {
    const now = Date.now()
    const statements = items.map((item) =>
      this.db
        .prepare(
          `INSERT INTO tools_address_t_history (
             user_id, id, country, region_code, display_mode, data_json, search_text, created_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
        )
        .bind(
          this.userId,
          crypto.randomUUID(),
          item.address.country,
          item.address.regionCode,
          item.displayMode,
          JSON.stringify(item.address),
          searchTextOf(item.address, ''),
          now,
        ),
    )
    if (statements.length === 0) return 0
    const settingsRow = await this.db
      .prepare('SELECT history_retention_days FROM tools_address_t_settings WHERE user_id = ?1')
      .bind(this.userId)
      .first<{ history_retention_days: number }>()
    const retentionDays = Math.max(
      1,
      settingsRow?.history_retention_days ?? DEFAULT_ADDRESS_SETTINGS.historyRetentionDays,
    )
    const cutoff = now - retentionDays * 86_400_000
    const pruneExpired = this.db
      .prepare('DELETE FROM tools_address_t_history WHERE user_id = ?1 AND created_at < ?2')
      .bind(this.userId, cutoff)
    const pruneExcess = this.db
      .prepare(
        `DELETE FROM tools_address_t_history
         WHERE user_id = ?1 AND id NOT IN (
           SELECT id FROM tools_address_t_history
           WHERE user_id = ?1
           ORDER BY created_at DESC
           LIMIT ?2
         )`,
      )
      .bind(this.userId, ADDRESS_LIMITS.maxHistory)
    await this.db.batch([...statements, pruneExpired, pruneExcess])
    return items.length
  }

  async clearHistory(): Promise<void> {
    await this.db
      .prepare('DELETE FROM tools_address_t_history WHERE user_id = ?1')
      .bind(this.userId)
      .run()
  }

  async deleteHistory(id: string): Promise<boolean> {
    const result = await this.db
      .prepare('DELETE FROM tools_address_t_history WHERE user_id = ?1 AND id = ?2')
      .bind(this.userId, id)
      .run()
    return Boolean(result.meta?.changes)
  }
}
