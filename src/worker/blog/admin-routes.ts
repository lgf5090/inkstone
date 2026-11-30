import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { requireAuth, requireOwner } from '../middleware/auth'
import { BlogPublishSchema, BlogSettingPatchSchema } from '@shared/blog/validation'
import { BLOG_RENDERER_VERSION } from '@shared/blog/renderer'
import { blogBatches } from '@shared/blog/limits'
import {
  type BlogPostAdminItem,
  type BlogPostAdminDetail,
} from '@shared/blog/model'
import { sanitizeBlogHtml } from './sanitize'
import { blogMediaSigningReady, resolveBlogMusicLibrary } from './music-library'
import { likeCounts } from './engagement'
import { friendAdminConfig } from './friends'
import { createBlogPreviewToken, listBlogPreviewTokens, revokeBlogPreviewToken } from './preview'
import {
  blogAdminOverview,
  blogDashboard,
  blogHealth,
  blogOwnerUserId,
  bulkAdminPosts,
  findPostById,
  findPostByNoteId,
  listAdminPosts,
  listCalendarPosts,
  listPostTags,
  loadBlogSettings,
  publishPostSnapshot,
  purgeAdminPosts,
  recordBlogAudit,
  saveBlogSetting,
  syncBlogPostFromNote,
  toBlogSummary,
  unpublishPost,
  updateAdminPostMeta,
  type AdminPostMetaPatch,
} from './store'
import { blogAdminContentRoutes } from './admin-content-routes'
import { blogAdminEngagementRoutes } from './admin-engagement-routes'
import { blogAdminSystemRoutes } from './admin-system-routes'
import { mapContentError, pageQuery, userId } from './admin-route-utils'

export const blogAdminRoutes = new Hono<AppBindings>()

blogAdminRoutes.use('*', requireAuth, requireOwner)

const SNAPSHOT_BODY_LIMIT = 8 * 1024 * 1024

/** An article path is a site-relative address or a bare slug, never a URL or a traversal. */
function safeArticlePath(value: string, field: string): string {
  const raw = value.trim().replace(/^\/+|\/+$/g, '')
  if (!raw) return ''
  if (raw.length > 300) throw ApiError.badRequest(`${field} is too long`)
  if (raw.includes('\\') || raw.includes('..') || /[?#\u0000-\u001f]/.test(raw)) {
    throw ApiError.badRequest(`${field} must be a site-relative path`)
  }
  return raw
}

function mapBlogError(error: unknown): never {
  const message = error instanceof Error ? error.message : ''
  switch (message) {
    case 'blog_content_changed':
      throw ApiError.conflict('The note changed after the snapshot was rendered')
    case 'blog_not_published':
      throw ApiError.badRequest('Set isPublished in the note before publishing')
    case 'blog_post_missing':
    case 'blog_note_missing':
      throw ApiError.notFound('Post or note not found')
    case 'blog_note_deleted':
      throw ApiError.conflict('The note is in the trash')
    case 'blog_snapshot_note_mismatch':
      throw ApiError.badRequest('The snapshot belongs to another note')
    case 'blog_embed_missing':
      throw ApiError.conflict('An embedded note is no longer published')
    case 'blog_embed_protected':
      throw ApiError.conflict('An embedded note is protected or scheduled')
    case 'blog_embed_changed':
      throw ApiError.conflict('An embedded note changed after the snapshot was rendered')
    case 'blog_r2_unavailable':
      throw new ApiError(503, 'storage_unavailable', 'Blog storage is not configured')
    case 'blog_alias_conflict':
      throw ApiError.conflict('Another post already uses this alias')
    case 'blog_published_at_required':
      throw ApiError.badRequest('A published or scheduled post requires a publication date')
    default:
      throw error
  }
}

async function noteFor(c: Context<AppBindings>, noteId: string) {
  const note = await c.env.DB
    .prepare(`SELECT id, title, content, deleted_at FROM notes WHERE id = ?1 AND user_id = ?2`)
    .bind(noteId, userId(c))
    .first<{ id: string; title: string; content: string; deleted_at: number | null }>()
  if (!note) throw ApiError.notFound('Note not found')
  return note
}

async function commentCounts(db: D1Database, userId: string, postIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  for (const batch of blogBatches(postIds)) {
    const placeholders = batch.map((_, index) => `?${index + 2}`).join(', ')
    const { results } = await db.prepare(
      `SELECT post_id, COUNT(*) AS total FROM blog_comments
       WHERE user_id = ?1 AND status = 'approved' AND deleted_at IS NULL AND post_id IN (${placeholders})
       GROUP BY post_id`,
    ).bind(userId, ...batch).all<{ post_id: string; total: number }>()
    for (const row of results) counts.set(row.post_id, row.total)
  }
  return counts
}

function toAdminItem(
  row: Parameters<typeof toBlogSummary>[0] & {
    note_id: string
    status: BlogPostAdminItem['status']
    render_status: BlogPostAdminItem['renderStatus']
    render_hash: string
    created_at: number
    view_count: number
  },
  tags: string[],
  comments: number,
  likes: number,
): BlogPostAdminItem {
  return {
    ...toBlogSummary(row, tags, likes),
    noteId: row.note_id,
    status: row.status,
    renderStatus: row.render_status,
    renderHash: row.render_hash,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    viewCount: row.view_count,
    commentCount: comments,
  }
}

function toAdminDetail(
  row: NonNullable<Awaited<ReturnType<typeof findPostById>>>,
  tags: string[],
  comments: number,
  likes: number,
): BlogPostAdminDetail {
  return {
    ...toAdminItem(row, tags, comments, likes),
    noteTitle: row.title,
    noteUpdatedAt: row.updated_at,
    contentHash: row.content_hash,
    renderGeneratedAt: row.render_generated_at,
    rendererVersion: row.renderer_version,
    description: row.description,
    coverAssetId: row.cover_asset_id,
    categoryId: row.category_id,
    seriesId: row.series_id,
    seriesOrder: row.series_order,
    commentsEnabled: row.comments_enabled === 1,
    language: row.language,
    license: row.license,
    alias: row.alias,
    permalink: row.permalink,
    encrypted: row.encrypted === 1,
    passwordHint: row.password_hint,
    hideHomeContent: row.hide_home_content === 1,
  }
}

blogAdminRoutes.get('/friends/config', async (c) => {
  return c.json(await friendAdminConfig(c.env.DB, userId(c)))
})

blogAdminRoutes.get('/overview', async (c) => {
  return c.json(await blogAdminOverview(c.env.DB, userId(c)))
})

blogAdminRoutes.get('/dashboard', async (c) => {
  return c.json(await blogDashboard(c.env.DB, userId(c)))
})

blogAdminRoutes.get('/health', async (c) => {
  return c.json(await blogHealth(c.env.DB, c.env.FILES, userId(c)))
})

blogAdminRoutes.get('/posts', async (c) => {
  const id = userId(c)
  const { page, limit } = pageQuery(c)
  const { rows, total } = await listAdminPosts(c.env.DB, id, {
    page,
    limit,
    status: c.req.query('status') ?? 'all',
    q: c.req.query('q') ?? '',
    categoryId: c.req.query('category') ?? undefined,
    tagId: c.req.query('tag') ?? undefined,
    seriesId: c.req.query('series') ?? undefined,
    sort: c.req.query('sort') ?? undefined,
  })
  const [tags, comments, likes] = await Promise.all([
    listPostTags(c.env.DB, id, rows.map((row) => row.id)),
    commentCounts(c.env.DB, id, rows.map((row) => row.id)),
    likeCounts(c.env.DB, id, rows.map((row) => row.id)),
  ])
  return c.json({
    items: rows.map((row) => toAdminItem(
      row,
      tags.get(row.id) ?? [],
      comments.get(row.id) ?? 0,
      likes.get(row.id) ?? 0,
    )),
    page,
    limit,
    total,
  })
})

blogAdminRoutes.get('/posts/:id', async (c) => {
  const id = userId(c)
  const row = await findPostById(c.env.DB, id, c.req.param('id'))
  if (!row) throw ApiError.notFound('Post not found')
  const [tags, comments, likes] = await Promise.all([
    listPostTags(c.env.DB, id, [row.id]),
    commentCounts(c.env.DB, id, [row.id]),
    likeCounts(c.env.DB, id, [row.id]),
  ])
  return c.json(toAdminDetail(row, tags.get(row.id) ?? [], comments.get(row.id) ?? 0, likes.get(row.id) ?? 0))
})

blogAdminRoutes.patch('/posts/:id', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 64 * 1024)
  const patch: AdminPostMetaPatch = {}
  const string = (key: keyof AdminPostMetaPatch, max: number) => {
    if (typeof payload[key] === 'string') (patch as Record<string, unknown>)[key] = (payload[key] as string).slice(0, max)
  }
  string('slug', 200)
  string('excerpt', 2_000)
  string('description', 2_000)
  string('language', 20)
  string('license', 500)
  if (typeof payload.alias === 'string') patch.alias = safeArticlePath(payload.alias, 'alias')
  if (typeof payload.permalink === 'string') patch.permalink = safeArticlePath(payload.permalink, 'permalink')
  string('password', 200)
  string('passwordHint', 200)
  if ('coverAssetId' in payload) patch.coverAssetId = typeof payload.coverAssetId === 'string' ? payload.coverAssetId : null
  if ('categoryId' in payload) patch.categoryId = typeof payload.categoryId === 'string' ? payload.categoryId : null
  if ('seriesId' in payload) patch.seriesId = typeof payload.seriesId === 'string' ? payload.seriesId : null
  if ('seriesOrder' in payload) patch.seriesOrder = typeof payload.seriesOrder === 'number' && Number.isFinite(payload.seriesOrder) ? Math.trunc(payload.seriesOrder) : null
  if (typeof payload.pinned === 'boolean') patch.pinned = payload.pinned
  if (typeof payload.commentsEnabled === 'boolean') patch.commentsEnabled = payload.commentsEnabled
  if (typeof payload.hideHomeContent === 'boolean') patch.hideHomeContent = payload.hideHomeContent
  if (payload.clearPassword === true) patch.clearPassword = true
  if ('publishedAt' in payload) {
    patch.publishedAt = typeof payload.publishedAt === 'number' && Number.isFinite(payload.publishedAt) ? Math.trunc(payload.publishedAt) : null
  }
  try {
    const row = await updateAdminPostMeta(c.env.DB, id, c.req.param('id'), patch)
    await recordBlogAudit(c.env.DB, id, 'post.update', 'post', row.id, { slug: row.slug })
    const [tags, comments, likes] = await Promise.all([
      listPostTags(c.env.DB, id, [row.id]),
      commentCounts(c.env.DB, id, [row.id]),
      likeCounts(c.env.DB, id, [row.id]),
    ])
    return c.json(toAdminDetail(row, tags.get(row.id) ?? [], comments.get(row.id) ?? 0, likes.get(row.id) ?? 0))
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminRoutes.delete('/posts/:id', async (c) => {
  const id = userId(c)
  const row = await findPostById(c.env.DB, id, c.req.param('id'))
  if (!row) throw ApiError.notFound('Post not found')
  const updated = await bulkAdminPosts(c.env.DB, id, [row.note_id], 'trash')
  await recordBlogAudit(c.env.DB, id, 'post.trash', 'post', row.id, {})
  return c.json({ ok: true, updated })
})

blogAdminRoutes.post('/posts/:id/restore', async (c) => {
  const id = userId(c)
  const row = await findPostById(c.env.DB, id, c.req.param('id'))
  if (!row) throw ApiError.notFound('Post not found')
  if (row.deleted_at === null) throw ApiError.badRequest('The post is not in the trash')
  const updated = await bulkAdminPosts(c.env.DB, id, [row.note_id], 'restore')
  await recordBlogAudit(c.env.DB, id, 'post.restore', 'post', row.id, {})
  return c.json({ ok: true, updated })
})

blogAdminRoutes.delete('/posts/:id/permanent', async (c) => {
  const id = userId(c)
  const row = await findPostById(c.env.DB, id, c.req.param('id'))
  if (!row) throw ApiError.notFound('Post not found')
  if (row.deleted_at === null) throw ApiError.badRequest('Move the post to the trash first')
  const updated = await purgeAdminPosts(c.env.DB, c.env.FILES, id, [row.note_id])
  await recordBlogAudit(c.env.DB, id, 'post.delete', 'post', row.id, {})
  return c.json({ ok: true, updated })
})

blogAdminRoutes.post('/posts/bulk', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 32 * 1024)
  const action = payload.action
  if (action !== 'unpublish' && action !== 'trash' && action !== 'restore' && action !== 'pin' && action !== 'unpin') {
    throw ApiError.badRequest('Invalid bulk action')
  }
  const noteIds = Array.isArray(payload.noteIds)
    ? payload.noteIds.filter((value): value is string => typeof value === 'string' && value.length > 0).slice(0, 100)
    : []
  const updated = await bulkAdminPosts(c.env.DB, id, noteIds, action)
  await recordBlogAudit(c.env.DB, id, `post.bulk_${action}`, 'post', action, { noteIds, updated })
  return c.json({ ok: true, updated })
})

blogAdminRoutes.get('/calendar', async (c) => {
  const from = Number(c.req.query('from'))
  const to = Number(c.req.query('to'))
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    throw ApiError.badRequest('Invalid calendar range')
  }
  const span = to - from
  if (span > 366 * 24 * 60 * 60 * 1000) throw ApiError.badRequest('Calendar range is too wide')
  const rows = await listCalendarPosts(c.env.DB, userId(c), from, to)
  return c.json({
    items: rows.map((row) => ({
      id: row.id,
      noteId: row.note_id,
      title: row.title,
      slug: row.slug,
      status: row.status,
      publishedAt: row.published_at,
      updatedAt: row.updated_at,
      category: row.category_name,
    })),
  })
})

blogAdminRoutes.get('/posts/by-note/:noteId', async (c) => {
  const id = userId(c)
  const row = await findPostByNoteId(c.env.DB, id, c.req.param('noteId'))
  if (!row) throw ApiError.notFound('Post not found')
  const [tags, comments, likes] = await Promise.all([
    listPostTags(c.env.DB, id, [row.id]),
    commentCounts(c.env.DB, id, [row.id]),
    likeCounts(c.env.DB, id, [row.id]),
  ])
  return c.json(toAdminDetail(row, tags.get(row.id) ?? [], comments.get(row.id) ?? 0, likes.get(row.id) ?? 0))
})

blogAdminRoutes.post('/posts/:noteId/sync', async (c) => {
  const id = userId(c)
  const note = await noteFor(c, c.req.param('noteId'))
  const row = await syncBlogPostFromNote(c.env.DB, id, note)
  await recordBlogAudit(c.env.DB, id, 'post.sync', 'post', note.id, { status: row?.status ?? null })
  return c.json(row)
})

blogAdminRoutes.post('/posts/:noteId/publish', async (c) => {
  const id = userId(c)
  const noteId = c.req.param('noteId')
  const payload = await readJson<unknown>(c, SNAPSHOT_BODY_LIMIT)
  const parsed = BlogPublishSchema.safeParse(payload)
  if (!parsed.success) {
    throw ApiError.badRequest('Invalid blog snapshot', parsed.error.flatten())
  }
  const snapshot = parsed.data.snapshot
  if (snapshot.noteId !== noteId) throw ApiError.badRequest('The snapshot belongs to another note')
  if (snapshot.rendererVersion !== BLOG_RENDERER_VERSION) throw ApiError.badRequest('The snapshot renderer version is not supported')
  const sanitized = sanitizeBlogHtml(snapshot.html)
  if (!sanitized.trim()) throw ApiError.badRequest('The snapshot contains no renderable HTML')
  const note = await noteFor(c, noteId)
  try {
    await syncBlogPostFromNote(c.env.DB, id, note)
    const row = await publishPostSnapshot(c.env.DB, c.env.FILES, id, noteId, {
      ...snapshot,
      html: sanitized,
      headings: snapshot.headings.map((heading) => ({
        ...heading,
        ...(heading.html ? { html: sanitizeBlogHtml(heading.html) } : {}),
      })),
    })
    await recordBlogAudit(c.env.DB, id, 'post.publish', 'post', row.id, {
      slug: row.slug,
      rendererVersion: snapshot.rendererVersion,
    })
    return c.json(row)
  } catch (error) {
    mapBlogError(error)
  }
})

blogAdminRoutes.get('/posts/:id/preview-tokens', async (c) => {
  const id = userId(c)
  const post = await findPostById(c.env.DB, id, c.req.param('id'))
  if (!post) throw ApiError.notFound('Post not found')
  return c.json({ items: await listBlogPreviewTokens(c.env.DB, id, post.id) })
})

blogAdminRoutes.post('/posts/:id/preview-token', async (c) => {
  const id = userId(c)
  const post = await findPostById(c.env.DB, id, c.req.param('id'))
  if (!post) throw ApiError.notFound('Post not found')
  const created = await createBlogPreviewToken(c.env.DB, id, post.id)
  await recordBlogAudit(c.env.DB, id, 'post.preview_link', 'post', post.id, { expiresAt: created.expiresAt })
  return c.json(created, 201)
})

blogAdminRoutes.delete('/posts/:id/preview-tokens/:hash', async (c) => {
  const id = userId(c)
  const hash = c.req.param('hash')
  if (!/^[a-f0-9]{64}$/.test(hash)) throw ApiError.badRequest('Invalid preview token')
  const post = await findPostById(c.env.DB, id, c.req.param('id'))
  if (!post) throw ApiError.notFound('Post not found')
  if (!(await revokeBlogPreviewToken(c.env.DB, id, post.id, hash))) throw ApiError.notFound('Preview link not found')
  await recordBlogAudit(c.env.DB, id, 'post.preview_revoke', 'post', post.id, { hash })
  return c.json({ ok: true })
})

blogAdminRoutes.post('/posts/:postId/unpublish', async (c) => {
  const id = userId(c)
  const postId = c.req.param('postId')
  const existing = await findPostById(c.env.DB, id, postId)
  if (!existing) throw ApiError.notFound('Post not found')
  const row = await unpublishPost(c.env.DB, id, postId)
  await recordBlogAudit(c.env.DB, id, 'post.unpublish', 'post', postId, {})
  return c.json(row)
})

blogAdminRoutes.get('/settings', async (c) => {
  return c.json(await loadBlogSettings(c.env.DB, userId(c)))
})

blogAdminRoutes.get('/music/library', async (c) => {
  return c.json(await resolveBlogMusicLibrary(
    c.env.DB,
    userId(c),
    await blogOwnerUserId(c.env.DB),
    blogMediaSigningReady(c.env),
  ))
})

blogAdminRoutes.patch('/settings', async (c) => {
  const id = userId(c)
  const payload = await readJson<unknown>(c, 2 * 1024 * 1024)
  const parsed = BlogSettingPatchSchema.safeParse(payload)
  if (!parsed.success) throw ApiError.badRequest('Invalid blog setting', parsed.error.flatten())
  await saveBlogSetting(c.env.DB, id, parsed.data.key, parsed.data.value)
  await recordBlogAudit(c.env.DB, id, 'settings.update', 'setting', parsed.data.key, {})
  return c.json(await loadBlogSettings(c.env.DB, id))
})

blogAdminRoutes.route('/', blogAdminEngagementRoutes)
blogAdminRoutes.route('/', blogAdminContentRoutes)
blogAdminRoutes.route('/', blogAdminSystemRoutes)
