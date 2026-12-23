import type {
  AddressCountryCode,
  AddressDisplayMode,
  AddressExportFormat,
  AddressExportJob,
  AddressFieldKey,
} from '@shared/tools/address/types'
import { ADDRESS_LIMITS } from '@shared/tools/address/constants'
import { generateAddress } from '@shared/tools/address/engine/generate'
import { deriveAddressSeed, randomSeed } from '@shared/tools/address/engine/random'
import { serializeAddresses } from '@shared/tools/address/engine/export'
import { isKnownAddressDistrict, isKnownAddressRegion } from '@shared/tools/address/engine/validation'
import { ApiError } from '../../lib/errors'
import {
  deleteAddressExport,
  uploadAddressExport,
} from './r2'

export interface AddressExportRow {
  user_id: string
  id: string
  country: string
  region_code: string
  format: string
  count: number
  field_keys_json: string
  r2_key: string
  file_size: number
  created_at: number
}

function toJob(row: AddressExportRow): AddressExportJob {
  return {
    id: row.id,
    country: row.country as AddressCountryCode,
    regionCode: row.region_code,
    format: row.format as AddressExportFormat,
    count: row.count,
    fieldKeys: JSON.parse(row.field_keys_json) as AddressFieldKey[],
    fileSize: row.file_size,
    createdAt: row.created_at,
    downloadUrl: `/api/tools/address/exports/${row.id}/file`,
  }
}

export class AddressExportStore {
  constructor(
    private readonly db: D1Database,
    private readonly userId: string,
  ) {}

  async listExports(limit = 30, offset = 0): Promise<{ items: AddressExportJob[]; total: number }> {
    const countRow = await this.db
      .prepare('SELECT COUNT(*) AS total FROM tools_address_t_exports WHERE user_id = ?1')
      .bind(this.userId)
      .first<{ total: number }>()
    const rows = await this.db
      .prepare(
        `SELECT * FROM tools_address_t_exports
         WHERE user_id = ?1
         ORDER BY created_at DESC
         LIMIT ?2 OFFSET ?3`,
      )
      .bind(this.userId, limit, offset)
      .all<AddressExportRow>()
    return {
      items: (rows.results ?? []).map(toJob),
      total: countRow?.total ?? 0,
    }
  }

  async getExport(id: string): Promise<AddressExportJob | null> {
    const row = await this.db
      .prepare('SELECT * FROM tools_address_t_exports WHERE user_id = ?1 AND id = ?2')
      .bind(this.userId, id)
      .first<AddressExportRow>()
    return row ? toJob(row) : null
  }

  async getExportRow(id: string): Promise<AddressExportRow | null> {
    return this.db
      .prepare('SELECT * FROM tools_address_t_exports WHERE user_id = ?1 AND id = ?2')
      .bind(this.userId, id)
      .first<AddressExportRow>()
  }

  async createExport(
    r2: R2Bucket | undefined,
    input: {
      country: AddressCountryCode
      regionCode?: string | null
      districtCode?: string | null
      displayMode: AddressDisplayMode
      locale: 'zh-CN' | 'en-US'
      count: number
      format: AddressExportFormat
      fieldKeys: readonly AddressFieldKey[]
      seed?: string
      includeSensitive?: boolean
    },
  ): Promise<AddressExportJob> {
    if (!isKnownAddressRegion(input.country, input.regionCode)) {
      throw ApiError.badRequest('Unknown region for the selected country')
    }
    if (!isKnownAddressDistrict(input.country, input.districtCode, input.regionCode)) {
      throw ApiError.badRequest('Unknown district for the selected region')
    }
    const seed = input.seed?.trim() || randomSeed()
    const addresses = Array.from({ length: input.count }, (_, index) =>
      generateAddress({
        country: input.country,
        regionCode: input.regionCode || null,
        districtCode: input.districtCode || null,
        displayMode: input.displayMode,
        seed: deriveAddressSeed(seed, index),
        locale: input.locale,
      }),
    )
    const serialized = serializeAddresses(input.format, addresses, input.fieldKeys, {
      excludeSensitive: !input.includeSensitive,
    })
    if (serialized.bytes.byteLength > ADDRESS_LIMITS.maxExportBytes) {
      throw ApiError.tooLarge('The generated export is too large')
    }

    const id = crypto.randomUUID()
    const uploaded = await uploadAddressExport(r2, this.userId, id, input.format, serialized.bytes)
    const now = Date.now()
    await this.db
      .prepare(
        `INSERT INTO tools_address_t_exports (
           user_id, id, country, region_code, format, count,
           field_keys_json, r2_key, file_size, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
      )
      .bind(
        this.userId,
        id,
        input.country,
        input.regionCode || '',
        input.format,
        input.count,
        JSON.stringify(input.fieldKeys),
        uploaded.key,
        uploaded.size,
        now,
      )
      .run()

    await this.pruneExports(r2)
    return (await this.getExport(id)) as AddressExportJob
  }

  private async pruneExports(r2: R2Bucket | undefined): Promise<void> {
    const rows = await this.db
      .prepare(
        `SELECT * FROM tools_address_t_exports
         WHERE user_id = ?1
         ORDER BY created_at DESC
         LIMIT -1 OFFSET ?2`,
      )
      .bind(this.userId, ADDRESS_LIMITS.maxExports)
      .all<AddressExportRow>()
    const excess = rows.results ?? []
    for (const row of excess) {
      try {
        await deleteAddressExport(r2, row.r2_key)
      } catch (error) {
        // Best effort: an orphaned old object is preferable to failing the export the reader just asked for.
        console.warn(
          '[inkstone] address export cleanup failed:',
          error instanceof Error ? error.message : String(error),
        )
      }
      await this.db
        .prepare('DELETE FROM tools_address_t_exports WHERE user_id = ?1 AND id = ?2')
        .bind(this.userId, row.id)
        .run()
    }
  }

  async deleteExport(r2: R2Bucket | undefined, id: string): Promise<boolean> {
    const row = await this.getExportRow(id)
    if (!row) return false
    await deleteAddressExport(r2, row.r2_key)
    await this.db
      .prepare('DELETE FROM tools_address_t_exports WHERE user_id = ?1 AND id = ?2')
      .bind(this.userId, id)
      .run()
    return true
  }

  async deleteAllExports(r2: R2Bucket | undefined): Promise<void> {
    const rows = await this.db
      .prepare('SELECT * FROM tools_address_t_exports WHERE user_id = ?1')
      .bind(this.userId)
      .all<AddressExportRow>()
    for (const row of rows.results ?? []) {
      try {
        await deleteAddressExport(r2, row.r2_key)
      } catch (error) {
        // Best effort: keep deleting the rest of the reader's files even when one object is gone.
        console.warn(
          '[inkstone] address export deletion failed:',
          error instanceof Error ? error.message : String(error),
        )
      }
    }
    await this.db
      .prepare('DELETE FROM tools_address_t_exports WHERE user_id = ?1')
      .bind(this.userId)
      .run()
  }
}
