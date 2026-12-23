import type {
  AddressCountryCode,
  AddressDisplayMode,
  AddressFieldKey,
  AddressSettings,
} from '@shared/tools/address/types'
import { DEFAULT_ADDRESS_SETTINGS } from '@shared/tools/address/constants'
import { resolveFieldKeys } from '@shared/tools/address/fields'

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

export class AddressSettingsStore {
  constructor(
    private readonly db: D1Database,
    private readonly userId: string,
  ) {}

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
