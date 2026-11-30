import type { BlogPostRevision, BlogRenderSnapshot } from '@shared/blog/model'
import type { BlogPostWithNote } from './public-store'
import { BLOG_REVISION_RETENTION, blogBatches } from '@shared/blog/limits'
import { sha256Hex } from '../lib/encoding'
import { errorLogContext } from '../lib/errors'
import { BlogError } from './errors'
import { findPostById } from './post-read-store'
import { linkPostAssets, replacePostSearch } from './post-projection'
import { readRenderSnapshot } from './render-snapshot'

interface RevisionRow {
  content_hash: string
  renderer_version: string
  created_at: number
}

function revision(row: RevisionRow, currentHash: string): BlogPostRevision {
  return {
    contentHash: row.content_hash,
    rendererVersion: row.renderer_version,
    createdAt: row.created_at,
    current: row.content_hash === currentHash,
  }
}

export async function recordPostRevision(
  db: D1Database,
  userId: string,
  postId: string,
  snapshot: BlogRenderSnapshot,
  renderKey: string,
  now: number,
): Promise<void> {
  await db.prepare(
    `INSERT INTO blog_post_revisions
       (user_id, post_id, content_hash, render_key, renderer_version, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(user_id, post_id, content_hash) DO UPDATE SET
       render_key = excluded.render_key,
       renderer_version = excluded.renderer_version,
       created_at = excluded.created_at`,
  ).bind(userId, postId, snapshot.contentHash, renderKey, snapshot.rendererVersion, now).run()
}

export async function prunePostRevisions(
  bucket: R2Bucket | undefined,
  db: D1Database,
  userId: string,
  postId: string,
): Promise<void> {
  const { results } = await db.prepare(
    `SELECT content_hash, render_key FROM blog_post_revisions
      WHERE user_id = ?1 AND post_id = ?2
      ORDER BY created_at DESC, content_hash DESC LIMIT -1 OFFSET ?3`,
  ).bind(userId, postId, BLOG_REVISION_RETENTION).all<{ content_hash: string; render_key: string }>()
  if (results.length === 0) return
  if (bucket) {
    const settled = await Promise.allSettled(results.map((row) => bucket.delete(row.render_key)))
    for (const failure of settled) {
      if (failure.status === 'rejected') console.warn('[inkstone] blog revision cleanup failed', errorLogContext(failure.reason))
    }
  }
  for (const batch of blogBatches(results.map((row) => row.content_hash))) {
    const placeholders = batch.map((_, index) => `?${index + 3}`).join(', ')
    await db.prepare(
      `DELETE FROM blog_post_revisions WHERE user_id = ?1 AND post_id = ?2 AND content_hash IN (${placeholders})`,
    ).bind(userId, postId, ...batch).run()
  }
}

export async function listPostRevisions(
  db: D1Database,
  userId: string,
  postId: string,
): Promise<BlogPostRevision[]> {
  const post = await findPostById(db, userId, postId)
  if (!post) throw new BlogError('blog_post_missing')
  const { results } = await db.prepare(
    `SELECT content_hash, renderer_version, created_at FROM blog_post_revisions
      WHERE user_id = ?1 AND post_id = ?2
      ORDER BY created_at DESC, content_hash DESC LIMIT ?3`,
  ).bind(userId, postId, BLOG_REVISION_RETENTION).all<RevisionRow>()
  const items = results.map((row) => revision(row, post.content_hash))
  if (post.render_key && post.content_hash && !items.some((item) => item.contentHash === post.content_hash)) {
    items.unshift(revision({
      content_hash: post.content_hash,
      renderer_version: post.renderer_version,
      created_at: post.render_generated_at ?? post.updated_at,
    }, post.content_hash))
  }
  return items
}

export async function restorePostRevision(
  bucket: R2Bucket | undefined,
  db: D1Database,
  userId: string,
  postId: string,
  contentHash: string,
  now = Date.now(),
): Promise<BlogPostWithNote | null> {
  if (!bucket) throw new BlogError('blog_r2_unavailable')
  const post = await findPostById(db, userId, postId)
  if (!post || post.deleted_at !== null) throw new BlogError('blog_post_missing')
  if (post.status !== 'published' && post.status !== 'scheduled') throw new BlogError('blog_revision_not_publishable')
  const row = await db.prepare(
    `SELECT render_key, renderer_version FROM blog_post_revisions
      WHERE user_id = ?1 AND post_id = ?2 AND content_hash = ?3`,
  ).bind(userId, postId, contentHash).first<{ render_key: string; renderer_version: string }>()
  if (!row) throw new BlogError('blog_revision_missing')
  const snapshot = await readRenderSnapshot(bucket, { render_key: row.render_key })
  if (!snapshot || snapshot.noteId !== post.note_id || snapshot.contentHash !== contentHash) {
    throw new BlogError('blog_revision_missing')
  }
  const renderHash = await sha256Hex(snapshot.html)
  await db.prepare(
    `UPDATE blog_posts SET render_key = ?3, render_hash = ?4, renderer_version = ?5,
       render_status = 'ready', render_generated_at = ?6, content_hash = ?7, updated_at = ?6
     WHERE user_id = ?1 AND id = ?2`,
  ).bind(userId, postId, row.render_key, renderHash, row.renderer_version, now, contentHash).run()
  await linkPostAssets(db, userId, postId, snapshot.assets, now)
  await replacePostSearch(db, userId, postId, post.title, snapshot.markdown)
  await recordPostRevision(db, userId, postId, snapshot, row.render_key, now)
  try {
    await prunePostRevisions(bucket, db, userId, postId)
  } catch (error) {
    console.warn('[inkstone] blog revision retention cleanup failed', errorLogContext(error))
  }
  return findPostById(db, userId, postId)
}
