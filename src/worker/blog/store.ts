import { countText, deriveExcerpt, readingMinutes } from '@shared/markdown-utils'
import { blogMetaFromNote, readBlogFrontMatter, slugifyBlogTitle } from '@shared/blog/frontmatter'
import { parseFrontMatter } from '@shared/markdown-utils'
import type {
  BlogPostRow,
  BlogRenderSnapshot,
} from '@shared/blog/model'
import { sha256Hex } from '../lib/encoding'
import { newId } from '../lib/id'
import { syncedBlogPostStatus } from '@shared/blog/state'
import { blogBatches } from '@shared/blog/limits'
import { BlogError } from './errors'
import { writeRenderSnapshot } from './render-snapshot'
import { findPostByNoteId, findPostById, parseBlogDate } from './post-read-store'

function slugifyValue(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}

async function resolveCategory(
  db: D1Database,
  userId: string,
  name: string,
  now: number,
): Promise<string | null> {
  const trimmed = name.trim()
  if (!trimmed) return null
  const slug = slugifyValue(trimmed) || 'category'
  const id = newId()
  const inserted = await db
    .prepare(
      `INSERT INTO blog_categories (id, user_id, name, slug, description, position, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, '', 0, ?5, ?5)
       ON CONFLICT(user_id, slug) DO NOTHING RETURNING id`,
    )
    .bind(id, userId, trimmed, slug, now)
    .first<{ id: string }>()
  if (inserted) return inserted.id
  const existing = await db.prepare(`SELECT id FROM blog_categories WHERE user_id = ?1 AND slug = ?2`).bind(userId, slug).first<{ id: string }>()
  return existing?.id ?? null
}

async function resolveSeries(
  db: D1Database,
  userId: string,
  title: string,
  now: number,
): Promise<string | null> {
  const trimmed = title.trim()
  if (!trimmed) return null
  const slug = slugifyValue(trimmed) || 'series'
  const id = newId()
  const inserted = await db
    .prepare(
      `INSERT INTO blog_series (id, user_id, slug, title, description, overview, status, position, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, '', '', 'ongoing', 0, ?5, ?5)
       ON CONFLICT(user_id, slug) DO NOTHING RETURNING id`,
    )
    .bind(id, userId, slug, trimmed, now)
    .first<{ id: string }>()
  if (inserted) return inserted.id
  const existing = await db.prepare(`SELECT id FROM blog_series WHERE user_id = ?1 AND slug = ?2`).bind(userId, slug).first<{ id: string }>()
  return existing?.id ?? null
}

export interface BlogNoteInput {
  id: string
  title: string
  content: string
  deleted_at: number | null
}

export async function uniqueBlogSlug(
  db: D1Database,
  userId: string,
  requested: string,
  currentPostId: string | null,
): Promise<string> {
  const base = slugifyValue(requested) || slugifyBlogTitle(requested)
  for (let index = 1; index <= 100; index++) {
    const candidate = index === 1 ? base : `${base}-${index}`
    const row = await db
      .prepare(`SELECT id FROM blog_posts WHERE user_id = ?1 AND slug = ?2`)
      .bind(userId, candidate)
      .first<{ id: string }>()
    if (!row || row.id === currentPostId) return candidate
  }
  return `${base}-${Date.now()}`
}

async function syncPostTags(
  db: D1Database,
  userId: string,
  postId: string,
  noteId: string,
  now: number,
): Promise<void> {
  const { results } = await db
    .prepare(
      `SELECT t.name, t.color FROM note_tags nt
       JOIN tags t ON t.id = nt.tag_id AND t.user_id = ?2
       WHERE nt.note_id = ?1
       ORDER BY t.name`,
    )
    .bind(noteId, userId)
    .all<{ name: string; color: string | null }>()
  const tagResults = results.length === 0 ? [] : await db.batch(results.map((tag, position) => {
    const slug = slugifyValue(tag.name) || tag.name.toLowerCase()
    return db.prepare(
      `INSERT INTO blog_tags (id, user_id, name, slug, color, position, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT(user_id, slug) DO UPDATE SET
         name = excluded.name,
         color = COALESCE(excluded.color, blog_tags.color)
       RETURNING id`,
    ).bind(newId(), userId, tag.name, slug, tag.color, position, now)
  }))
  const links = tagResults.flatMap((result, position) => {
    const saved = result.results[0] as { id: string } | undefined
    return saved ? [db.prepare(
      `INSERT OR IGNORE INTO blog_post_tags (user_id, post_id, tag_id, position)
       VALUES (?1, ?2, ?3, ?4)`,
    ).bind(userId, postId, saved.id, position)] : []
  })
  await db.batch([
    db.prepare('DELETE FROM blog_post_tags WHERE user_id = ?1 AND post_id = ?2').bind(userId, postId),
    ...links,
  ])
}

export async function syncBlogPostFromNote(
  db: D1Database,
  userId: string,
  note: BlogNoteInput,
  now = Date.now(),
): Promise<BlogPostRow | null> {
  const existing = await db
    .prepare(`SELECT * FROM blog_posts WHERE user_id = ?1 AND note_id = ?2`)
    .bind(userId, note.id)
    .first<BlogPostRow>()
  if (existing && existing.deleted_at !== null && note.deleted_at === null) return existing
  if (note.deleted_at !== null) {
    if (!existing) return null
    await db
      .prepare(`UPDATE blog_posts SET status = 'withdrawn', updated_at = ?3 WHERE user_id = ?1 AND id = ?2`)
      .bind(userId, existing.id, now)
      .run()
    return { ...existing, status: 'withdrawn', updated_at: now }
  }

  const meta = blogMetaFromNote(note.title, note.content)
  const scheduledAt = parseBlogDate(meta.publishedAt)
  if (!meta.isPublished && !existing && !meta.type) return null

  const contentHash = await sha256Hex(note.content)
  const { words } = countText(note.content)
  const minutes = readingMinutes(words)
  const categoryId = existing?.category_id ?? await resolveCategory(db, userId, meta.category, now)
  const seriesId = existing?.series_id ?? await resolveSeries(db, userId, meta.series, now)
  const postId = existing?.id ?? newId()
  const slug = existing?.slug ?? await uniqueBlogSlug(db, userId, meta.slug || slugifyBlogTitle(note.title), postId)
  const renderMatches = Boolean(existing?.render_key && existing.content_hash === contentHash)
  const status = syncedBlogPostStatus(existing?.status, meta.isPublished, scheduledAt, now, renderMatches)
  const renderStatus = existing?.render_key
    ? renderMatches
      ? existing.render_status
      : 'stale'
    : 'missing'
  const derivedExcerpt = meta.excerpt || deriveExcerpt(note.content)
  const excerpt = existing?.excerpt || derivedExcerpt
  const publishedAt = meta.isPublished
    ? (scheduledAt ?? existing?.published_at ?? now)
    : (existing?.published_at ?? null)
  // A fresh frontmatter alias must not steal another article's path. The admin update rejects the
  // collision outright; note sync is automatic, so it keeps the article but leaves the alias empty
  // and says so instead of failing the whole sync.
  let alias = (existing?.alias || meta.alias || '').trim().replace(/^\/+|\/+$/g, '').slice(0, 200)
  if (!existing?.alias && alias) {
    const conflict = await db
      .prepare(`SELECT id FROM blog_posts WHERE user_id = ?1 AND id <> ?2 AND deleted_at IS NULL AND trim(alias, '/') = ?3 LIMIT 1`)
      .bind(userId, postId, alias)
      .first<{ id: string }>()
    if (conflict) {
      console.warn('[inkstone] blog alias is already used by another post; leaving it empty', alias)
      alias = ''
    }
  }

  const postBinds: unknown[] = [
    postId, userId, note.id, slug, note.title, excerpt, meta.description || excerpt,
    existing?.cover_asset_id ?? (meta.cover || null), categoryId, seriesId,
    existing?.series_order ?? meta.seriesOrder, status,
    existing?.pinned ?? (meta.pinned ? 1 : 0),
    existing?.comments_enabled ?? (meta.comments ? 1 : 0),
    existing?.language || meta.language, existing?.license || meta.license || '{}',
    existing?.encrypted === 1 || meta.protected ? 1 : 0, existing?.password_hint || meta.passwordHint,
    existing?.hide_home_content ?? (meta.hideHomeContent ? 1 : 0),
    alias, existing?.permalink || meta.permalink,
    words, minutes, contentHash, renderStatus, publishedAt, now,
  ]
  const insertPost = () => db
    .prepare(`INSERT INTO blog_posts (
         id, user_id, note_id, slug, title, excerpt, description, cover_asset_id, category_id,
         series_id, series_order, status, pinned, comments_enabled, language, license, encrypted,
         password_hint, hide_home_content, alias, permalink, word_count, reading_minutes,
         content_hash, render_status, published_at, created_at, updated_at, deleted_at
       ) VALUES (
         ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19,
         ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?27, NULL
       )
       ON CONFLICT(user_id, note_id) DO UPDATE SET
         title = excluded.title,
         excerpt = CASE WHEN blog_posts.excerpt = '' THEN excluded.excerpt ELSE blog_posts.excerpt END,
         description = CASE WHEN blog_posts.description = '' THEN excluded.description ELSE blog_posts.description END,
         word_count = excluded.word_count,
         reading_minutes = excluded.reading_minutes,
         content_hash = excluded.content_hash,
         render_status = excluded.render_status,
         status = excluded.status,
         published_at = excluded.published_at,
         updated_at = excluded.updated_at`)
    .bind(...postBinds)
    .run()
  try {
    await insertPost()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!message.includes('UNIQUE constraint failed: blog_posts.user_id, blog_posts.slug')) throw error
    postBinds[3] = `${slug}-${Date.now().toString(36).slice(-4)}`
    await insertPost()
  }
  await syncPostTags(db, userId, postId, note.id, now)
  return db
    .prepare(`SELECT * FROM blog_posts WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, postId)
    .first<BlogPostRow>()
}

async function replacePostSearch(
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

export async function publishPostSnapshot(
  db: D1Database,
  bucket: R2Bucket | undefined,
  userId: string,
  noteId: string,
  snapshot: BlogRenderSnapshot,
  now = Date.now(),
): Promise<BlogPostRow> {
  if (!bucket) throw new BlogError('blog_r2_unavailable')
  const post = await findPostByNoteId(db, userId, noteId)
  if (!post || post.deleted_at !== null) throw new BlogError('blog_post_missing')
  if (post.note_deleted_at !== null) throw new BlogError('blog_note_deleted')
  if (post.content === null) throw new BlogError('blog_note_missing')
  if (snapshot.noteId !== noteId) throw new BlogError('blog_snapshot_note_mismatch')
  const meta = readBlogFrontMatter(post.content)
  if (!meta.isPublished) throw new BlogError('blog_not_published')
  const noteHash = await sha256Hex(post.content)
  if (noteHash !== snapshot.contentHash) throw new BlogError('blog_content_changed')
  for (const embed of snapshot.embeds ?? []) {
    const embedded = await findPostByNoteId(db, userId, embed.id)
    if (!embedded || embedded.deleted_at !== null || embedded.note_deleted_at !== null || embedded.content === null) {
      throw new BlogError('blog_embed_missing')
    }
    if (embedded.encrypted === 1 || embedded.status === 'withdrawn' || embedded.status === 'draft' || embedded.status === 'pending_snapshot') {
      throw new BlogError('blog_embed_protected')
    }
    if (embedded.published_at === null || embedded.published_at > now) throw new BlogError('blog_embed_protected')
    if (parseFrontMatter(embedded.content).body !== embed.content) throw new BlogError('blog_embed_changed')
  }
  const renderKey = await writeRenderSnapshot(bucket, noteId, snapshot)
  const renderHash = await sha256Hex(snapshot.html)
  const scheduledAt = meta.publishedAt ? Date.parse(meta.publishedAt) : NaN
  const publishedAt = post.published_at ?? (Number.isFinite(scheduledAt) ? scheduledAt : now)
  const status = publishedAt > now ? 'scheduled' : 'published'
  await db
    .prepare(
      `UPDATE blog_posts SET
         render_key = ?3, render_hash = ?4, renderer_version = ?5, render_status = 'ready',
         render_generated_at = ?6, content_hash = ?7, status = ?8,
         published_at = ?9, updated_at = ?6
       WHERE user_id = ?1 AND id = ?2 AND content_hash = ?10`,
    )
    .bind(userId, post.id, renderKey, renderHash, snapshot.rendererVersion, now, snapshot.contentHash, status, publishedAt, noteHash)
    .run()
  const updated = await findPostById(db, userId, post.id)
  if (!updated || updated.content_hash !== noteHash) throw new BlogError('blog_content_changed')
  await linkPostAssets(db, userId, post.id, snapshot.assets, now)
  await replacePostSearch(db, userId, post.id, post.title, snapshot.markdown)
  return updated
}

/**
 * Replaces the media library's view of what one published article uses.
 *
 * The ids arrive from the owner's snapshot, but the table is still the trust boundary: every id is
 * checked against the owner's assets so a snapshot cannot make a post claim (and thereby pin) someone
 * else's file. An id that no longer exists is dropped; the body already carries a placeholder.
 */
async function linkPostAssets(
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

export async function unpublishPost(
  db: D1Database,
  userId: string,
  postId: string,
  now = Date.now(),
): Promise<BlogPostRow | null> {
  await db
    .prepare(`UPDATE blog_posts SET status = 'withdrawn', updated_at = ?3 WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, postId, now)
    .run()
  await replacePostSearch(db, userId, postId, '', undefined)
  return findPostById(db, userId, postId)
}

async function markDueScheduledPublished(db: D1Database, userId: string, now: number): Promise<void> {
  await db
    .prepare(
      `UPDATE blog_posts SET status = 'published', updated_at = ?3
       WHERE user_id = ?1 AND status = 'scheduled' AND render_status = 'ready'
         AND deleted_at IS NULL AND published_at IS NOT NULL AND published_at <= ?2`,
    )
    .bind(userId, now, now)
    .run()
}

export async function sweepDueScheduledBlogPosts(db: D1Database, now = Date.now()): Promise<number> {
  const { results } = await db.prepare(
    `SELECT DISTINCT user_id FROM blog_posts
     WHERE status = 'scheduled' AND render_status = 'ready' AND deleted_at IS NULL
       AND published_at IS NOT NULL AND published_at <= ?1 LIMIT 100`,
  ).bind(now).all<{ user_id: string }>()
  for (const row of results) await markDueScheduledPublished(db, row.user_id, now)
  return results.length
}
