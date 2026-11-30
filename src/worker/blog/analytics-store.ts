import { sha256Hex } from '../lib/encoding'

export async function recordBlogView(
  db: D1Database,
  userId: string,
  postId: string,
  day: string,
  visitorId: string | null,
  now = Date.now(),
): Promise<void> {
  let newVisitor = false
  if (visitorId) {
    const visitorHash = await sha256Hex(`${userId}|${visitorId}|blog-visitor`)
    const inserted = await db.prepare(
      `INSERT OR IGNORE INTO blog_visit_visitors (user_id, day, visitor_hash, created_at)
       VALUES (?1, ?2, ?3, ?4) RETURNING visitor_hash`,
    ).bind(userId, day, visitorHash, now).first<{ visitor_hash: string }>()
    newVisitor = Boolean(inserted)
  }
  await db.batch([
    db.prepare('UPDATE blog_posts SET view_count = view_count + 1 WHERE id = ?1 AND user_id = ?2').bind(postId, userId),
    db.prepare(
      `INSERT INTO blog_visit_daily (user_id, day, views, visitors) VALUES (?1, ?2, 1, ?3)
       ON CONFLICT(user_id, day) DO UPDATE SET views = views + 1, visitors = visitors + ?3`,
    ).bind(userId, day, newVisitor ? 1 : 0),
  ])
}

