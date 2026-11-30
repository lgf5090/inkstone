import { BLOG_POST_COLUMNS, type BlogPostWithNote } from './public-store'

export function parseBlogDate(value: string): number | null {
  if (!value) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

export async function findPostByNoteId(
  db: D1Database,
  userId: string,
  noteId: string,
): Promise<BlogPostWithNote | null> {
  const row = await db
    .prepare(
      `SELECT ${BLOG_POST_COLUMNS}, n.content, n.deleted_at AS note_deleted_at
       FROM blog_posts p
       LEFT JOIN notes n ON n.id = p.note_id AND n.user_id = p.user_id
       LEFT JOIN blog_categories c ON c.id = p.category_id AND c.user_id = p.user_id
       LEFT JOIN blog_series s ON s.id = p.series_id AND s.user_id = p.user_id
       WHERE p.user_id = ?1 AND p.note_id = ?2`,
    )
    .bind(userId, noteId)
    .first<BlogPostWithNote>()
  return row ?? null
}

export async function findPostById(
  db: D1Database,
  userId: string,
  postId: string,
): Promise<BlogPostWithNote | null> {
  const row = await db
    .prepare(
      `SELECT ${BLOG_POST_COLUMNS}, n.content, n.deleted_at AS note_deleted_at
       FROM blog_posts p
       LEFT JOIN notes n ON n.id = p.note_id AND n.user_id = p.user_id
       LEFT JOIN blog_categories c ON c.id = p.category_id AND c.user_id = p.user_id
       LEFT JOIN blog_series s ON s.id = p.series_id AND s.user_id = p.user_id
       WHERE p.user_id = ?1 AND p.id = ?2`,
    )
    .bind(userId, postId)
    .first<BlogPostWithNote>()
  return row ?? null
}

