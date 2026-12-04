import type {
  AddressCountryCode,
  AddressDisplayMode,
  AddressFieldKey,
  AddressHistoryEntry,
  AddressRecord,
  AddressSettings,
  GeneratedAddress,
} from '@shared/tools/address/types'
import { ADDRESS_LIMITS, DEFAULT_ADDRESS_SETTINGS } from '@shared/tools/address/constants'
import { resolveFieldKeys } from '@shared/tools/address/fields'

interface RecordRow {
  user_id: string
  id: string
  label: string
  note: string
  country: string
  region_code: string
  display_mode: string
  data_json: string
  search_text: string
  is_pinned: number
  pinned_at: number
  created_at: number
  updated_at: number
}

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

interface SettingsRow {
  user_id: string
  default_country: string
  default_region: string
  display_mode: string
  field_keys_json: string
  auto_save_history: number
  history_retention_days: number
  share_expiry_days: number
  default_export_format: string
  updated_at: number
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

function searchTextOf(address: GeneratedAddress, label: string): string {
  return [
    label,
    address.firstName,
    address.lastName,
    address.email,
    address.phone,
    address.city,
    address.regionName,
    address.zip,
    address.countryName,
  ]
    .join(' ')
    .toLowerCase()
}

function toRecord(row: RecordRow): AddressRecord {
  return {
    id: row.id,
    label: row.label,
    note: row.note,
    isPinned: Boolean(row.is_pinned),
    country: row.country as AddressCountryCode,
    regionCode: row.region_code,
    displayMode: row.display_mode as AddressDisplayMode,
    data: JSON.parse(row.data_json) as GeneratedAddress,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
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

function toSettings(row: SettingsRow): AddressSettings {
  return {
    defaultCountry: row.default_country as AddressCountryCode,
    defaultRegion: row.default_region,
    displayMode: row.display_mode as AddressDisplayMode,
    fieldKeys: JSON.parse(row.field_keys_json) as AddressFieldKey[],
    autoSaveHistory: Boolean(row.auto_save_history),
    historyRetentionDays: row.history_retention_days,
    shareExpiryDays: row.share_expiry_days,
    defaultExportFormat: row.default_export_format as AddressSettings['defaultExportFormat'],
    updatedAt: row.updated_at,
  }
}

export class AddressStore {
  constructor(
    private readonly db: D1Database,
    private readonly userId: string,
  ) {}

  async listRecords(options: {
    query?: string
    country?: AddressCountryCode
    pinned?: boolean
    sort?: 'recent' | 'oldest' | 'pinned'
    limit?: number
    offset?: number
  } = {}): Promise<{ items: AddressRecord[]; total: number }> {
    const limit = options.limit ?? 30
    const offset = options.offset ?? 0
    const conditions: string[] = ['user_id = ?1']
    const params: unknown[] = [this.userId]
    let index = 2

    if (options.country) {
      conditions.push(`country = ?${index++}`)
      params.push(options.country)
    }
    if (options.pinned) {
      conditions.push('is_pinned = 1')
    }
    if (options.query) {
      conditions.push(`search_text LIKE ?${index++} ESCAPE '\\'`)
      params.push(`%${escapeLike(options.query.toLowerCase())}%`)
    }

    const where = conditions.join(' AND ')
    const order =
      options.sort === 'oldest'
        ? 'created_at ASC'
        : options.sort === 'recent'
          ? 'created_at DESC'
          : 'is_pinned DESC, pinned_at DESC, created_at DESC'
    const countRow = await this.db
      .prepare(`SELECT COUNT(*) AS total FROM tools_address_t_records WHERE ${where}`)
      .bind(...params)
      .first<{ total: number }>()

    const rows = await this.db
      .prepare(
        `SELECT * FROM tools_address_t_records
         WHERE ${where}
         ORDER BY ${order}
         LIMIT ?${index++} OFFSET ?${index++}`,
      )
      .bind(...params, limit, offset)
      .all<RecordRow>()

    return {
      items: (rows.results ?? []).map(toRecord),
      total: countRow?.total ?? 0,
    }
  }

  async getRecord(id: string): Promise<AddressRecord | null> {
    const row = await this.db
      .prepare('SELECT * FROM tools_address_t_records WHERE user_id = ?1 AND id = ?2')
      .bind(this.userId, id)
      .first<RecordRow>()
    return row ? toRecord(row) : null
  }

  async createRecord(input: {
    label?: string
    note?: string
    displayMode: AddressDisplayMode
    data: GeneratedAddress
  }): Promise<AddressRecord> {
    const id = crypto.randomUUID()
    const now = Date.now()
    const label = input.label?.trim() || `${input.data.firstName} ${input.data.lastName}`.trim()
    const note = input.note?.trim() ?? ''
    await this.db
      .prepare(
        `INSERT INTO tools_address_t_records (
           user_id, id, label, note, country, region_code, display_mode,
           data_json, search_text, is_pinned, pinned_at, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, 0, ?10, ?10)`,
      )
      .bind(
        this.userId,
        id,
        label,
        note,
        input.data.country,
        input.data.regionCode,
        input.displayMode,
        JSON.stringify(input.data),
        searchTextOf(input.data, label),
        now,
      )
      .run()

    await this.pruneRecords()
    return (await this.getRecord(id)) as AddressRecord
  }

  async updateRecord(
    id: string,
    patch: { label?: string; note?: string; isPinned?: boolean },
  ): Promise<AddressRecord | null> {
    const current = await this.getRecord(id)
    if (!current) return null
    const now = Date.now()
    const label = patch.label?.trim() ?? current.label
    const note = patch.note?.trim() ?? current.note
    const isPinned = patch.isPinned ?? current.isPinned
    await this.db
      .prepare(
        `UPDATE tools_address_t_records
         SET label = ?3, note = ?4, search_text = ?5, is_pinned = ?6,
             pinned_at = CASE
               WHEN ?6 = 1 THEN CASE WHEN is_pinned = 1 THEN pinned_at ELSE ?7 END
               ELSE 0
             END,
             updated_at = ?8
         WHERE user_id = ?1 AND id = ?2`,
      )
      .bind(
        this.userId,
        id,
        label,
        note,
        searchTextOf(current.data, label),
        isPinned ? 1 : 0,
        now,
        now,
      )
      .run()
    return this.getRecord(id)
  }

  async deleteRecord(id: string): Promise<AddressRecord | null> {
    const record = await this.getRecord(id)
    if (!record) return null
    await this.db
      .prepare('DELETE FROM tools_address_t_records WHERE user_id = ?1 AND id = ?2')
      .bind(this.userId, id)
      .run()
    await this.db
      .prepare('DELETE FROM tools_address_t_shares WHERE user_id = ?1 AND record_id = ?2')
      .bind(this.userId, id)
      .run()
    return record
  }

  async deleteAllRecords(): Promise<void> {
    await this.db
      .prepare('DELETE FROM tools_address_t_shares WHERE user_id = ?1')
      .bind(this.userId)
      .run()
    await this.db
      .prepare('DELETE FROM tools_address_t_records WHERE user_id = ?1')
      .bind(this.userId)
      .run()
  }

  private async pruneRecords(): Promise<void> {
    await this.db
      .prepare(
        `DELETE FROM tools_address_t_records
         WHERE user_id = ?1 AND is_pinned = 0 AND id NOT IN (
           SELECT id FROM tools_address_t_records
           WHERE user_id = ?1
           ORDER BY created_at DESC
           LIMIT ?2
         )`,
      )
      .bind(this.userId, ADDRESS_LIMITS.maxRecords)
      .run()
  }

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

  async appendHistory(items: readonly GeneratedAddress[]): Promise<number> {
    const now = Date.now()
    const statements = items.map((item) =>
      this.db
        .prepare(
          `INSERT INTO tools_address_t_history (
             user_id, id, country, region_code, display_mode, data_json, search_text, created_at
           ) VALUES (?1, ?2, ?3, ?4, 'ui', ?5, ?6, ?7)`,
        )
        .bind(
          this.userId,
          crypto.randomUUID(),
          item.country,
          item.regionCode,
          JSON.stringify(item),
          searchTextOf(item, ''),
          now,
        ),
    )
    if (statements.length > 0) await this.db.batch(statements)
    await this.pruneHistory()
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

  private async pruneHistory(): Promise<void> {
    const settings = await this.getSettings()
    const cutoff = Date.now() - Math.max(1, settings.historyRetentionDays) * 86_400_000
    await this.db
      .prepare('DELETE FROM tools_address_t_history WHERE user_id = ?1 AND created_at < ?2')
      .bind(this.userId, cutoff)
      .run()
    await this.db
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
      .run()
  }

  async getSettings(): Promise<AddressSettings> {
    const row = await this.db
      .prepare('SELECT * FROM tools_address_t_settings WHERE user_id = ?1')
      .bind(this.userId)
      .first<SettingsRow>()
    if (!row) return { ...DEFAULT_ADDRESS_SETTINGS }
    const settings = toSettings(row)
    return { ...settings, fieldKeys: resolveFieldKeys(settings.fieldKeys) }
  }

  async saveSettings(input: Omit<AddressSettings, 'updatedAt'>): Promise<AddressSettings> {
    const now = Date.now()
    await this.db
      .prepare(
        `INSERT INTO tools_address_t_settings (
           user_id, default_country, default_region, display_mode, field_keys_json,
           auto_save_history, history_retention_days, share_expiry_days,
           default_export_format, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(user_id) DO UPDATE SET
           default_country = excluded.default_country,
           default_region = excluded.default_region,
           display_mode = excluded.display_mode,
           field_keys_json = excluded.field_keys_json,
           auto_save_history = excluded.auto_save_history,
           history_retention_days = excluded.history_retention_days,
           share_expiry_days = excluded.share_expiry_days,
           default_export_format = excluded.default_export_format,
           updated_at = excluded.updated_at`,
      )
      .bind(
        this.userId,
        input.defaultCountry,
        input.defaultRegion,
        input.displayMode,
        JSON.stringify(input.fieldKeys),
        input.autoSaveHistory ? 1 : 0,
        input.historyRetentionDays,
        input.shareExpiryDays,
        input.defaultExportFormat,
        now,
      )
      .run()
    return this.getSettings()
  }
}
