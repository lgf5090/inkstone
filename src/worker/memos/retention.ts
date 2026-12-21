export const MEMO_CHANGE_RETENTION_SECONDS = 30 * 24 * 60 * 60
export const MEMO_LINK_METADATA_RETENTION_SECONDS = 7 * 24 * 60 * 60

export interface MemoOperationalPruneResult {
  changes: number
  linkMetadata: number
}

export async function pruneExpiredMemoOperationalData(
  db: D1Database,
  now: number,
): Promise<MemoOperationalPruneResult> {
  const changes = await db
    .prepare('DELETE FROM memos_changes WHERE at < ?1')
    .bind(now - MEMO_CHANGE_RETENTION_SECONDS)
    .run()
  const linkMetadata = await db
    .prepare('DELETE FROM memos_link_metadata WHERE fetched_at < ?1')
    .bind(now - MEMO_LINK_METADATA_RETENTION_SECONDS)
    .run()
  return {
    changes: Number(changes.meta?.changes ?? 0),
    linkMetadata: Number(linkMetadata.meta?.changes ?? 0),
  }
}