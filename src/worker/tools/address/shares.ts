import type {
  AddressRecord,
  AddressShare,
  AddressShareSnapshot,
} from '@shared/tools/address/types'
import { ADDRESS_LIMITS, ADDRESS_SHARE_EXCLUDED_FIELDS } from '@shared/tools/address/constants'
import { ApiError } from '../../lib/errors'

interface ShareRow {
  user_id: string
  token: string
  record_id: string
  snapshot_json: string
  expires_at: number
  revoked_at: number
  created_at: number
}

function toShare(row: ShareRow): AddressShare {
  return {
    token: row.token,
    recordId: row.record_id,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  }
}

export function createShareSnapshot(record: AddressRecord): AddressShareSnapshot {
  const snapshot = { ...record.data } as Record<string, unknown>
  for (const key of ADDRESS_SHARE_EXCLUDED_FIELDS) delete snapshot[key]
  return snapshot as unknown as AddressShareSnapshot
}

export class AddressShareStore {
  constructor(
    private readonly db: D1Database,
    private readonly userId: string,
  ) {}

  async listShares(recordId?: string): Promise<AddressShare[]> {
    const rows = recordId
      ? await this.db
          .prepare(
            `SELECT * FROM tools_address_t_shares
             WHERE user_id = ?1 AND record_id = ?2
             ORDER BY created_at DESC`,
          )
          .bind(this.userId, recordId)
          .all<ShareRow>()
      : await this.db
          .prepare(
            `SELECT * FROM tools_address_t_shares
             WHERE user_id = ?1
             ORDER BY created_at DESC`,
          )
          .bind(this.userId)
          .all<ShareRow>()
    return (rows.results ?? []).map(toShare)
  }

  async createShare(
    record: AddressRecord,
    expiresInDays: number,
  ): Promise<{ share: AddressShare; url: string }> {
    const active = await this.db
      .prepare(
        `SELECT COUNT(*) AS total FROM tools_address_t_shares
         WHERE user_id = ?1 AND record_id = ?2 AND revoked_at = 0 AND expires_at > ?3`,
      )
      .bind(this.userId, record.id, Date.now())
      .first<{ total: number }>()
    if ((active?.total ?? 0) >= ADDRESS_LIMITS.maxSharesPerRecord) {
      throw ApiError.conflict('This address already has the maximum number of active share links')
    }

    const token = crypto.randomUUID().replace(/-/g, '')
    const now = Date.now()
    const expiresAt = now + expiresInDays * 86_400_000
    await this.db
      .prepare(
        `INSERT INTO tools_address_t_shares (
           user_id, token, record_id, snapshot_json, expires_at, revoked_at, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)`,
      )
      .bind(this.userId, token, record.id, JSON.stringify(createShareSnapshot(record)), expiresAt, now)
      .run()

    return {
      share: { token, recordId: record.id, expiresAt, revokedAt: 0, createdAt: now },
      url: `/tools/address/s/${token}`,
    }
  }

  async revokeShare(token: string): Promise<boolean> {
    const row = await this.db
      .prepare('SELECT * FROM tools_address_t_shares WHERE user_id = ?1 AND token = ?2')
      .bind(this.userId, token)
      .first<ShareRow>()
    if (!row) return false
    if (!row.revoked_at) {
      await this.db
        .prepare(
          'UPDATE tools_address_t_shares SET revoked_at = ?3 WHERE user_id = ?1 AND token = ?2',
        )
        .bind(this.userId, token, Date.now())
        .run()
    }
    return true
  }
}

export async function findPublicShare(
  db: D1Database,
  token: string,
): Promise<{ snapshot: AddressShareSnapshot; expiresAt: number } | null> {
  const row = await db
    .prepare(
      `SELECT * FROM tools_address_t_shares
       WHERE token = ?1 AND revoked_at = 0 AND expires_at > ?2`,
    )
    .bind(token, Date.now())
    .first<ShareRow>()
  if (!row) return null
  return {
    snapshot: JSON.parse(row.snapshot_json) as AddressShareSnapshot,
    expiresAt: row.expires_at,
  }
}
