// A small D1 ledger of staged SFTP transfers. The quota check used to list every staged R2 object
// for the account on each new upload; summing declared sizes here is a single indexed query.

export const WEBSSH_UPLOAD_LEDGER_TTL_MS = 24 * 60 * 60 * 1000

const ensuredDatabases = new WeakSet<object>()

export async function ensureUploadLedger(db: D1Database): Promise<void> {
  if (ensuredDatabases.has(db)) return
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS webssh_upload_transfers (
      user_id TEXT NOT NULL,
      transfer_id TEXT NOT NULL,
      size INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, transfer_id)
    )`,
  ).run()
  ensuredDatabases.add(db)
}

export async function recordStagedTransfer(
  db: D1Database,
  userId: string,
  transferId: string,
  size: number,
  createdAt: number,
): Promise<void> {
  await ensureUploadLedger(db)
  await db.prepare(
    `INSERT OR REPLACE INTO webssh_upload_transfers (user_id, transfer_id, size, created_at)
     VALUES (?1, ?2, ?3, ?4)`,
  ).bind(userId, transferId, size, createdAt).run()
}

export async function removeStagedTransfer(db: D1Database, userId: string, transferId: string): Promise<void> {
  await ensureUploadLedger(db)
  await db.prepare(
    `DELETE FROM webssh_upload_transfers WHERE user_id = ?1 AND transfer_id = ?2`,
  ).bind(userId, transferId).run()
}

export async function sumStagedBytes(db: D1Database, userId: string, now = Date.now()): Promise<number> {
  await ensureUploadLedger(db)
  const row = await db.prepare(
    `SELECT COALESCE(SUM(size), 0) AS total FROM webssh_upload_transfers
      WHERE user_id = ?1 AND created_at > ?2`,
  ).bind(userId, now - WEBSSH_UPLOAD_LEDGER_TTL_MS).first<{ total: number }>()
  return Number(row?.total ?? 0)
}

export async function purgeStagedLedger(db: D1Database, now: number): Promise<number> {
  await ensureUploadLedger(db)
  const result = await db.prepare(
    `DELETE FROM webssh_upload_transfers WHERE created_at <= ?1`,
  ).bind(now - WEBSSH_UPLOAD_LEDGER_TTL_MS).run()
  return Number(result.meta.changes ?? 0)
}