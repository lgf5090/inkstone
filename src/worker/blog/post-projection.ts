import type { BlogRenderSnapshot } from '@shared/blog/model'
import { blogBatches } from '@shared/blog/limits'

export async function replacePostSearch(
  db: D1Database,
  userId: string,
  postId: string,
  title: string,
  markdown: string | undefined,
): Promise<void> {
  const remove = db.prepare('DELETE FROM blog_post_search WHERE user_id = ?1 AND post_id = ?2').bind(userId, postId)
  if (!markdown) {
    await remove.run()
    return
  }
  await db.batch([
    remove,
    db.prepare('INSERT INTO blog_post_search (post_id, user_id, title, body) VALUES (?1, ?2, ?3, ?4)')
      .bind(postId, userId, title, markdown),
  ])
}

/**
 * Replaces the media library's view of what one published article uses.
 *
 * The ids arrive from the owner's snapshot, but the table is still the trust boundary: every id is
 * checked against the owner's assets so a snapshot cannot make a post claim (and thereby pin) someone
 * else's file. An id that no longer exists is dropped; the body already carries a placeholder.
 */
export async function linkPostAssets(
  db: D1Database,
  userId: string,
  postId: string,
  assets: BlogRenderSnapshot['assets'],
  now: number,
): Promise<void> {
  const firstSource = new Map<string, string>()
  for (const asset of assets) {
    if (!asset.blogAssetId) continue
    if (!firstSource.has(asset.blogAssetId)) firstSource.set(asset.blogAssetId, asset.attachmentId ?? '')
  }
  const owned: string[] = []
  for (const batch of blogBatches([...firstSource.keys()])) {
    const placeholders = batch.map((_, index) => `?${index + 2}`).join(', ')
    const { results } = await db
      .prepare(`SELECT id FROM blog_assets WHERE user_id = ?1 AND id IN (${placeholders})`)
      .bind(userId, ...batch)
      .all<{ id: string }>()
    owned.push(...results.map((row) => row.id))
  }
  await db.batch([
    db.prepare('DELETE FROM blog_post_assets WHERE user_id = ?1 AND post_id = ?2').bind(userId, postId),
    ...owned.map((assetId) => db.prepare(
      `INSERT OR REPLACE INTO blog_post_assets (user_id, post_id, asset_id, source_ref, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5)`,
    ).bind(userId, postId, assetId, firstSource.get(assetId) ?? '', now)),
  ])
}
