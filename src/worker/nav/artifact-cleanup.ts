import { queueNavObjectDeletions } from './icon-store'
import { inChunks } from './nav-store-support'

const ARTIFACT_CHUNK = 90

export async function deleteNavLinkArtifacts(db: D1Database, userId: string, linkIds: readonly string[]): Promise<void> {
  const ids = [...new Set(linkIds)]
  if (!ids.length) return
  const objectKeys: string[] = []
  for (const chunk of inChunks(ids, ARTIFACT_CHUNK)) {
    const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
    const { results } = await db
      .prepare(`SELECT object_key FROM nav_archives WHERE user_id = ?1 AND link_id IN (${placeholders})`)
      .bind(userId, ...chunk)
      .all<{ object_key: string }>()
    for (const row of results) objectKeys.push(row.object_key)
    await db.batch([
      db.prepare(`DELETE FROM nav_archives WHERE user_id = ?1 AND link_id IN (${placeholders})`).bind(userId, ...chunk),
      db.prepare(`DELETE FROM nav_archive_fts WHERE user_id = ?1 AND link_id IN (${placeholders})`).bind(userId, ...chunk),
      db.prepare(`DELETE FROM nav_highlights WHERE user_id = ?1 AND link_id IN (${placeholders})`).bind(userId, ...chunk),
    ])
  }
  await queueNavObjectDeletions(db, userId, objectKeys)
}

export async function deleteAllNavArtifacts(db: D1Database, userId: string): Promise<void> {
  const { results } = await db
    .prepare('SELECT object_key FROM nav_archives WHERE user_id = ?1')
    .bind(userId)
    .all<{ object_key: string }>()
  await db.batch([
    db.prepare('DELETE FROM nav_archives WHERE user_id = ?1').bind(userId),
    db.prepare('DELETE FROM nav_archive_fts WHERE user_id = ?1').bind(userId),
    db.prepare('DELETE FROM nav_highlights WHERE user_id = ?1').bind(userId),
  ])
  await queueNavObjectDeletions(db, userId, results.map((row) => row.object_key))
}