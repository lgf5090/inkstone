import type {
  AddressBatchUpdateResult,
  AddressCountryCode,
  AddressDisplayMode,
  AddressFieldKey,
  AddressHistoryEntry,
  AddressHistoryInput,
  AddressRecord,
  AddressRecordFacets,
  AddressSettings,
  GeneratedAddress,
} from '@shared/tools/address/types'
import { ADDRESS_LIMITS, DEFAULT_ADDRESS_SETTINGS } from '@shared/tools/address/constants'
import { resolveFieldKeys } from '@shared/tools/address/fields'
import {
  normalizeAddressCategory,
  normalizeAddressTag,
  normalizeAddressTags,
} from '@shared/tools/address/record-meta'

interface RecordRow {
  user_id: string
  id: string
  label: string
  note: string
  category: string
  tags_json: string
  country: string
  region_code: string
  display_mode: string
  data_json: string
  search_text: string
  is_pinned: number
  pinned_at: number
  last_used_at: number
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
  include_sensitive: number
  updated_at: number
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

function searchTextOf(
  address: GeneratedAddress,
  label: string,
  note = '',
  category = '',
  tags: readonly string[] = [],
): string {
  return [
    label,
    note,
    category,
    ...tags,
    address.firstName,
    address.lastName,
    address.email,
    address.phone,
    address.city,
    address.district,
    address.regionName,
    address.zip,
    address.countryName,
    address.fullAddress,
    address.translatedAddress,
    address.translatedAddressZh,
  ]
    .join(' ')
    .toLowerCase()
}

function parseTags(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function toRecord(row: RecordRow): AddressRecord {
  return {
    id: row.id,
    label: row.label,
    note: row.note,
    category: row.category ?? '',
    tags: parseTags(row.tags_json ?? '[]'),
    isPinned: Boolean(row.is_pinned),
    country: row.country as AddressCountryCode,
    regionCode: row.region_code,
    displayMode: row.display_mode as AddressDisplayMode,
    data: JSON.parse(row.data_json) as GeneratedAddress,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at ?? 0,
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
    includeSensitiveInExport: Boolean(row.include_sensitive),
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
    category?: string
    tag?: string
    pinned?: boolean
    sort?: 'recent' | 'oldest' | 'pinned' | 'last_used'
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
    const category = normalizeAddressCategory(options.category ?? '')
    if (category) {
      conditions.push(`category = ?${index++} COLLATE NOCASE`)
      params.push(category)
    }
    const tag = normalizeAddressTag(options.tag ?? '')
    if (tag) {
      conditions.push(`tags_json LIKE ?${index++} ESCAPE '\\'`)
      params.push(`%"${escapeLike(tag)}"%`)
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
          : options.sort === 'last_used'
            ? 'last_used_at DESC, created_at DESC'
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
    category?: string
    tags?: readonly string[]
    displayMode: AddressDisplayMode
    data: GeneratedAddress
  }): Promise<AddressRecord> {
    const id = crypto.randomUUID()
    const now = Date.now()
    const label = input.label?.trim() || `${input.data.firstName} ${input.data.lastName}`.trim()
    const note = input.note?.trim() ?? ''
    const category = normalizeAddressCategory(input.category ?? '')
    const tags = normalizeAddressTags(input.tags ?? [])
    const insert = this.db
      .prepare(
        `INSERT INTO tools_address_t_records (
           user_id, id, label, note, category, tags_json, country, region_code, display_mode,
           data_json, search_text, is_pinned, pinned_at, last_used_at, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, 0, ?12, ?12, ?12)`,
      )
      .bind(
        this.userId,
        id,
        label,
        note,
        category,
        JSON.stringify(tags),
        input.data.country,
        input.data.regionCode,
        input.displayMode,
        JSON.stringify(input.data),
        searchTextOf(input.data, label, note, category, tags),
        now,
      )
    await this.db.batch([insert, this.pruneRecordsStatement()])
    return (await this.getRecord(id)) as AddressRecord
  }

  async updateRecord(
    id: string,
    patch: {
      label?: string
      note?: string
      category?: string
      tags?: readonly string[]
      isPinned?: boolean
    },
  ): Promise<AddressRecord | null> {
    const current = await this.getRecord(id)
    if (!current) return null
    const now = Date.now()
    const trimmedLabel = patch.label?.trim()
    const label = trimmedLabel ? trimmedLabel : current.label
    const note = patch.note?.trim() ?? current.note
    const category =
      patch.category !== undefined ? normalizeAddressCategory(patch.category) : current.category
    const tags = patch.tags !== undefined ? normalizeAddressTags(patch.tags) : current.tags
    const isPinned = patch.isPinned ?? current.isPinned
    await this.db
      .prepare(
        `UPDATE tools_address_t_records
         SET label = ?3, note = ?4, category = ?5, tags_json = ?6, search_text = ?7, is_pinned = ?8,
             pinned_at = CASE
               WHEN ?8 = 1 THEN CASE WHEN is_pinned = 1 THEN pinned_at ELSE ?9 END
               ELSE 0
             END,
             updated_at = ?10
         WHERE user_id = ?1 AND id = ?2`,
      )
      .bind(
        this.userId,
        id,
        label,
        note,
        category,
        JSON.stringify(tags),
        searchTextOf(current.data, label, note, category, tags),
        isPinned ? 1 : 0,
        now,
        now,
      )
      .run()
    return this.getRecord(id)
  }

  async touchRecord(id: string): Promise<AddressRecord | null> {
    const now = Date.now()
    await this.db
      .prepare(
        `UPDATE tools_address_t_records
         SET last_used_at = ?3
         WHERE user_id = ?1 AND id = ?2`,
      )
      .bind(this.userId, id, now)
      .run()
    return this.getRecord(id)
  }

  async batchUpdateRecords(input: {
    ids: readonly string[]
    category?: string
    addTags?: readonly string[]
    removeTags?: readonly string[]
  }): Promise<AddressBatchUpdateResult> {
    const ids = [...new Set(input.ids)].slice(0, ADDRESS_LIMITS.maxBatchDelete)
    if (ids.length === 0) return { updated: 0, tagsSkipped: 0 }
    const placeholders = ids.map((_, index) => `?${index + 2}`).join(', ')
    const rows = await this.db
      .prepare(
        `SELECT * FROM tools_address_t_records
         WHERE user_id = ?1 AND id IN (${placeholders})`,
      )
      .bind(this.userId, ...ids)
      .all<RecordRow>()
    const categoryPatch =
      input.category !== undefined ? normalizeAddressCategory(input.category) : undefined
    const addTags = normalizeAddressTags(input.addTags ?? [])
    const removeKeys = new Set(
      normalizeAddressTags(input.removeTags ?? []).map((tag) => tag.toLowerCase()),
    )
    const now = Date.now()
    let tagsSkipped = 0
    const statements: D1PreparedStatement[] = []
    for (const row of rows.results ?? []) {
      const record = toRecord(row)
      let tags = record.tags.filter((tag) => !removeKeys.has(tag.toLowerCase()))
      if (addTags.length > 0) {
        const existing = new Set(tags.map((tag) => tag.toLowerCase()))
        let skipped = false
        for (const tag of addTags) {
          const key = tag.toLowerCase()
          if (existing.has(key)) continue
          if (tags.length >= ADDRESS_LIMITS.maxTags) {
            skipped = true
            continue
          }
          tags.push(tag)
          existing.add(key)
        }
        if (skipped) tagsSkipped += 1
      }
      tags = normalizeAddressTags(tags)
      const category = categoryPatch !== undefined ? categoryPatch : record.category
      statements.push(
        this.db
          .prepare(
            `UPDATE tools_address_t_records
             SET category = ?3, tags_json = ?4, search_text = ?5, updated_at = ?6
             WHERE user_id = ?1 AND id = ?2`,
          )
          .bind(
            this.userId,
            record.id,
            category,
            JSON.stringify(tags),
            searchTextOf(record.data, record.label, record.note, category, tags),
            now,
          ),
      )
    }
    if (statements.length > 0) await this.db.batch(statements)
    return { updated: statements.length, tagsSkipped }
  }

  async importRecords(
    input: readonly {
      label?: string
      note?: string
      category?: string
      tags?: readonly string[]
      displayMode: AddressDisplayMode
      data: GeneratedAddress
      lastUsedAt?: number
    }[],
  ): Promise<number> {
    const records = input.slice(0, ADDRESS_LIMITS.maxImportRecords)
    if (records.length === 0) return 0
    const now = Date.now()
    const statements: D1PreparedStatement[] = []
    for (const item of records) {
      const id = crypto.randomUUID()
      const label = item.label?.trim() || `${item.data.firstName} ${item.data.lastName}`.trim()
      const note = item.note?.trim() ?? ''
      const category = normalizeAddressCategory(item.category ?? '')
      const tags = normalizeAddressTags(item.tags ?? [])
      const lastUsedAt =
        item.lastUsedAt !== undefined && Number.isFinite(item.lastUsedAt)
          ? Math.max(0, Math.floor(item.lastUsedAt))
          : 0
      statements.push(
        this.db
          .prepare(
            `INSERT INTO tools_address_t_records (
               user_id, id, label, note, category, tags_json, country, region_code, display_mode,
               data_json, search_text, is_pinned, pinned_at, last_used_at, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, 0, ?12, ?13, ?13)`,
          )
          .bind(
            this.userId,
            id,
            label,
            note,
            category,
            JSON.stringify(tags),
            item.data.country,
            item.data.regionCode,
            item.displayMode,
            JSON.stringify(item.data),
            searchTextOf(item.data, label, note, category, tags),
            lastUsedAt,
            now,
          ),
      )
    }
    for (let index = 0; index < statements.length; index += 50) {
      await this.db.batch(statements.slice(index, index + 50))
    }
    await this.pruneRecords()
    return statements.length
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

  async deleteRecords(ids: readonly string[]): Promise<number> {
    const unique = [...new Set(ids)].slice(0, ADDRESS_LIMITS.maxBatchDelete)
    if (unique.length === 0) return 0
    const placeholders = unique.map((_, index) => `?${index + 2}`).join(', ')
    const params = [this.userId, ...unique]
    await this.db
      .prepare(
        `DELETE FROM tools_address_t_shares WHERE user_id = ?1 AND record_id IN (${placeholders})`,
      )
      .bind(...params)
      .run()
    const result = await this.db
      .prepare(
        `DELETE FROM tools_address_t_records WHERE user_id = ?1 AND id IN (${placeholders})`,
      )
      .bind(...params)
      .run()
    return Number(result.meta.changes ?? 0)
  }

  async listRecordFacets(): Promise<AddressRecordFacets> {
    const rows = await this.db
      .prepare('SELECT category, tags_json FROM tools_address_t_records WHERE user_id = ?1')
      .bind(this.userId)
      .all<{ category: string; tags_json: string }>()
    const categories = new Map<string, { name: string; count: number }>()
    const tags = new Map<string, { name: string; count: number }>()
    for (const row of rows.results ?? []) {
      const category = normalizeAddressCategory(row.category ?? '')
      if (category) {
        const key = category.toLowerCase()
        const entry = categories.get(key)
        if (entry) entry.count += 1
        else categories.set(key, { name: category, count: 1 })
      }
      for (const tag of normalizeAddressTags(parseTags(row.tags_json ?? '[]'))) {
        const key = tag.toLowerCase()
        const entry = tags.get(key)
        if (entry) entry.count += 1
        else tags.set(key, { name: tag, count: 1 })
      }
    }
    const toFacets = (map: Map<string, { name: string; count: number }>, limit: number) =>
      [...map.values()]
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
        .slice(0, limit)
    return {
      categories: toFacets(categories, 50),
      tags: toFacets(tags, 100),
    }
  }

  private pruneRecordsStatement(): D1PreparedStatement {
    return this.db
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
  }

  private async pruneRecords(): Promise<void> {
    await this.pruneRecordsStatement().run()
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
           default_export_format, include_sensitive, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(user_id) DO UPDATE SET
           default_country = excluded.default_country,
           default_region = excluded.default_region,
           display_mode = excluded.display_mode,
           field_keys_json = excluded.field_keys_json,
           auto_save_history = excluded.auto_save_history,
           history_retention_days = excluded.history_retention_days,
           share_expiry_days = excluded.share_expiry_days,
           default_export_format = excluded.default_export_format,
           include_sensitive = excluded.include_sensitive,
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
        input.includeSensitiveInExport ? 1 : 0,
        now,
      )
      .run()
    return this.getSettings()
  }
}
