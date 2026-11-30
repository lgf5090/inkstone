import type { Env } from '../env'
import { verifyUnlockToken } from './unlock'

export async function canReadBlogAsset(
  env: Env,
  db: D1Database,
  userId: string,
  assetId: string,
  postToken: string | undefined,
  albumToken: string | undefined,
  now = Date.now(),
): Promise<boolean> {
  const { results: posts } = await db.prepare(
    `SELECT DISTINCT p.id, p.encrypted, p.password_hash, p.status, p.deleted_at, p.published_at
     FROM blog_posts p
     WHERE p.user_id = ?1 AND (p.cover_asset_id = ?2 OR EXISTS (
       SELECT 1 FROM blog_post_assets pa WHERE pa.user_id = p.user_id AND pa.post_id = p.id AND pa.asset_id = ?2
     ))`,
  ).bind(userId, assetId).all<{
    id: string; encrypted: number; password_hash: string | null; status: string; deleted_at: number | null; published_at: number | null
  }>()
  for (const post of posts) {
    if (post.deleted_at !== null || post.published_at === null || post.published_at > now) continue
    if (post.status !== 'published' && post.status !== 'scheduled') continue
    if (post.encrypted === 0) return true
    if (await verifyUnlockToken(env, post.id, postToken, post.password_hash, now)) return true
  }

  const { results: albums } = await db.prepare(
    `SELECT DISTINCT a.id, a.password_hash, a.published_at
     FROM blog_albums a
     WHERE a.user_id = ?1 AND (a.cover_asset_id = ?2 OR EXISTS (
       SELECT 1 FROM blog_photos ph WHERE ph.user_id = a.user_id AND ph.album_id = a.id AND ph.asset_id = ?2
     ))`,
  ).bind(userId, assetId).all<{ id: string; password_hash: string | null; published_at: number | null }>()
  for (const album of albums) {
    if (album.published_at === null || album.published_at > now) continue
    if (!album.password_hash) return true
    if (await verifyUnlockToken(env, `album:${album.id}`, albumToken, album.password_hash, now)) return true
  }

  const other = await db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM blog_friends WHERE user_id = ?1 AND avatar_asset_id = ?2) +
       (SELECT COUNT(*) FROM blog_series WHERE user_id = ?1 AND cover_asset_id = ?2) +
       (SELECT COUNT(*) FROM blog_projects WHERE user_id = ?1 AND cover_asset_id = ?2) +
       (SELECT COUNT(*) FROM blog_games WHERE user_id = ?1 AND cover_asset_id = ?2) +
       (SELECT COUNT(*) FROM blog_anime WHERE user_id = ?1 AND cover_asset_id = ?2) +
       (SELECT COUNT(*) FROM nav_links WHERE user_id = ?1 AND icon = ?2) AS total`,
  ).bind(userId, assetId).first<{ total: number }>()
  return (other?.total ?? 0) > 0
}
