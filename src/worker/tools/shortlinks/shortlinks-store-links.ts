/** Settings, link CRUD and slug lifecycle methods. */
import type { OgPreview, RoutingRules, ShortLink, ShortLinkSlug, ShortlinksSettings, TimelineRange } from '@shared/tools/shortlinks/types'
import { DEFAULT_SLUG_LENGTH, DEFAULT_TIMELINE_RANGE, MAX_TAGS_PER_LINK, MAX_TAG_LENGTH } from '@shared/tools/shortlinks/types'
import { ApiError } from '../../lib/errors'
import { hashPassword } from '../../lib/password'
import { PASSWORD_ATTEMPT_LIMIT, PASSWORD_ATTEMPT_WINDOW_SECONDS } from './password-gate'
import { generateUniqueSlug, validateCustomSlug } from './slugs'
import { fetchPageTitle } from './title-fetch'
import { LINK_ID_CHUNK_SIZE, normalizeUrl, ogPreviewFromRow, routingRulesFromRow } from './shortlinks-store-support'
import { ShortlinksStoreBase } from './shortlinks-store-base'
export abstract class ShortlinksStoreLinks extends ShortlinksStoreBase {

  // -------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------

  async getSettings(): Promise<ShortlinksSettings> {
    const row = await this.db
      .prepare('SELECT * FROM tools_shortlinks_settings WHERE user_id = ?')
      .bind(this.userId)
      .first<{
        user_id: string
        slug_default_length: number
        default_range: string
        filter_bots: number
        filter_self_referrers: number
        stats_rollup_enabled: number
        updated_at: number
      }>()

    if (!row) {
      return {
        slug_default_length: DEFAULT_SLUG_LENGTH,
        default_range: DEFAULT_TIMELINE_RANGE,
        filter_bots: true,
        filter_self_referrers: true,
        stats_rollup_enabled: true,
        updated_at: Math.floor(Date.now() / 1000),
      }
    }

    return {
      slug_default_length: row.slug_default_length,
      default_range: (row.default_range as TimelineRange) || DEFAULT_TIMELINE_RANGE,
      filter_bots: Boolean(row.filter_bots),
      filter_self_referrers: Boolean(row.filter_self_referrers),
      stats_rollup_enabled: Boolean(row.stats_rollup_enabled ?? 1),
      updated_at: row.updated_at,
    }
  }

  async updateSettings(settings: Partial<ShortlinksSettings>): Promise<ShortlinksSettings> {
    const current = await this.getSettings()
    const updated: ShortlinksSettings = {
      ...current,
      ...settings,
      updated_at: Math.floor(Date.now() / 1000),
    }

    await this.db
      .prepare(
        `INSERT INTO tools_shortlinks_settings (user_id, slug_default_length, default_range, filter_bots, filter_self_referrers, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET
           slug_default_length = excluded.slug_default_length,
           default_range = excluded.default_range,
           filter_bots = excluded.filter_bots,
           filter_self_referrers = excluded.filter_self_referrers,
           updated_at = excluded.updated_at`,
      )
      .bind(
        this.userId,
        updated.slug_default_length,
        updated.default_range,
        updated.filter_bots ? 1 : 0,
        updated.filter_self_referrers ? 1 : 0,
        updated.updated_at,
      )
      .run()

    return updated
  }

  // -------------------------------------------------------------------------
  // Password gate throttling
  // -------------------------------------------------------------------------

  async passwordGateState(bucket: string, now: number): Promise<{ blocked: boolean; retryAfter: number }> {
    const row = await this.db
      .prepare('SELECT failures, window_start FROM tools_shortlinks_password_attempts WHERE bucket = ?')
      .bind(bucket)
      .first<{ failures: number; window_start: number }>()

    if (!row) return { blocked: false, retryAfter: 0 }
    if (row.window_start <= now - PASSWORD_ATTEMPT_WINDOW_SECONDS) return { blocked: false, retryAfter: 0 }
    if (row.failures < PASSWORD_ATTEMPT_LIMIT) return { blocked: false, retryAfter: 0 }
    return { blocked: true, retryAfter: row.window_start + PASSWORD_ATTEMPT_WINDOW_SECONDS - now }
  }

  async recordPasswordFailure(bucket: string, now: number): Promise<void> {
    const row = await this.db
      .prepare('SELECT failures, window_start FROM tools_shortlinks_password_attempts WHERE bucket = ?')
      .bind(bucket)
      .first<{ failures: number; window_start: number }>()

    if (!row || row.window_start <= now - PASSWORD_ATTEMPT_WINDOW_SECONDS) {
      await this.db
        .prepare(
          `INSERT INTO tools_shortlinks_password_attempts (bucket, failures, window_start) VALUES (?, 1, ?)
           ON CONFLICT (bucket) DO UPDATE SET failures = 1, window_start = excluded.window_start`,
        )
        .bind(bucket, now)
        .run()
      return
    }

    await this.db
      .prepare('UPDATE tools_shortlinks_password_attempts SET failures = failures + 1 WHERE bucket = ?')
      .bind(bucket)
      .run()
  }

  async consumeRateLimit(
    bucket: string,
    limit: number,
    windowSeconds: number,
    now: number,
  ): Promise<{ allowed: boolean; retryAfter: number }> {
    const row = await this.db
      .prepare('SELECT count, window_start FROM tools_shortlinks_rate_limits WHERE bucket = ?')
      .bind(bucket)
      .first<{ count: number; window_start: number }>()

    if (!row || row.window_start <= now - windowSeconds) {
      await this.db
        .prepare(
          `INSERT INTO tools_shortlinks_rate_limits (bucket, count, window_start) VALUES (?, 1, ?)
           ON CONFLICT (bucket) DO UPDATE SET count = 1, window_start = excluded.window_start`,
        )
        .bind(bucket, now)
        .run()
      return { allowed: true, retryAfter: 0 }
    }

    if (row.count >= limit) {
      return { allowed: false, retryAfter: row.window_start + windowSeconds - now }
    }

    await this.db
      .prepare('UPDATE tools_shortlinks_rate_limits SET count = count + 1 WHERE bucket = ?')
      .bind(bucket)
      .run()
    return { allowed: true, retryAfter: 0 }
  }

  async clearPasswordFailures(bucket: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM tools_shortlinks_password_attempts WHERE bucket = ?')
      .bind(bucket)
      .run()
  }

  async upgradePasswordHash(linkId: number, password: string): Promise<string> {
    const hash = await hashPassword(password)
    await this.db
      .prepare('UPDATE tools_shortlinks_links SET password_hash = ? WHERE id = ? AND user_id = ?')
      .bind(hash, linkId, this.userId)
      .run()

    return hash
  }

  // -------------------------------------------------------------------------
  // Links CRUD
  // -------------------------------------------------------------------------

  async createLink(params: {
    url: string
    label?: string | null
    password?: string | null
    slug_length?: number
    expires_at?: number | null
    allow_duplicate?: boolean
    custom_slug?: string | null
    created_via?: string
    unsafe?: boolean
    redirect_with_query?: boolean
    tags?: string[]
    routing_rules?: RoutingRules | null
    og_preview?: OgPreview | null
  }): Promise<ShortLink> {
    const url = normalizeUrl(params.url)
    const normalizedUrl = params.allow_duplicate ? null : url.toLowerCase()

    // Duplicate check
    if (!params.allow_duplicate) {
      const existing = await this.db
        .prepare('SELECT id FROM tools_shortlinks_links WHERE user_id = ? AND normalized_url = ? LIMIT 1')
        .bind(this.userId, normalizedUrl)
        .first<{ id: number }>()

      if (existing) {
        throw ApiError.conflict('This URL has already been shortened. Allow duplicates to create anyway.')
      }
    }

    // Determine slug
    let slug: string
    let isCustom = 0
    if (params.custom_slug) {
      const custom = params.custom_slug.trim().toLowerCase()
      const validationErr = validateCustomSlug(custom)
      if (validationErr) {
        throw ApiError.badRequest(validationErr)
      }
      const existingSlug = await this.db
        .prepare('SELECT slug FROM tools_shortlinks_slugs WHERE slug = ? LIMIT 1')
        .bind(custom)
        .first()
      if (existingSlug) {
        throw ApiError.conflict('This slug is not available')
      }
      slug = custom
      isCustom = 1
    } else {
      const settings = await this.getSettings()
      const len = params.slug_length || settings.slug_default_length || DEFAULT_SLUG_LENGTH
      slug = await generateUniqueSlug(this.db, len, async (db, s) => {
        const row = await db.prepare('SELECT slug FROM tools_shortlinks_slugs WHERE slug = ? LIMIT 1').bind(s).first()
        return Boolean(row)
      })
    }

    // Password hashing
    let passwordHash: string | null = null
    let isProtected = 0
    if (params.password && params.password.trim().length > 0) {
      passwordHash = await hashPassword(params.password.trim())
      isProtected = 1
    }

    const now = Math.floor(Date.now() / 1000)
    const edgeFlags = (params.unsafe ? 1 : 0) | (params.redirect_with_query ? 2 : 0)
    const routingRules =
      params.routing_rules && Object.keys(params.routing_rules).length > 0
        ? JSON.stringify(params.routing_rules)
        : null
    const ogPreview =
      params.og_preview && Object.keys(params.og_preview).length > 0
        ? JSON.stringify(params.og_preview)
        : null
    // The link row and its first slug commit together: a generated slug lost to a concurrent create
    // must not leave a link that no short code can ever resolve.
    let linkId = 0
    for (let attempt = 0; ; attempt++) {
      try {
        await this.db.batch([
          this.db
            .prepare(
              `INSERT INTO tools_shortlinks_links (user_id, url, normalized_url, label, password_hash, is_password_protected, created_at, expires_at, created_via, created_by, edge_flags, routing_rules, og_preview)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              this.userId,
              url,
              normalizedUrl,
              params.label?.trim() || null,
              passwordHash,
              isProtected,
              now,
              params.expires_at ?? null,
              params.created_via || 'app',
              'user',
              edgeFlags,
              routingRules,
              ogPreview,
            ),
          this.db
            .prepare(
              `INSERT INTO tools_shortlinks_slugs (slug, user_id, link_id, is_custom, is_primary, created_at, disabled_at)
               VALUES (?, ?, last_insert_rowid(), ?, 1, ?, NULL)`,
            )
            .bind(slug, this.userId, isCustom, now),
        ])
        break
      } catch (err) {
        if (err instanceof Error && /normalized_url/.test(err.message)) {
          throw ApiError.conflict('This URL has already been shortened. Allow duplicates to create anyway.')
        }
        const retryable = !isCustom && attempt < 2 && err instanceof Error && /UNIQUE constraint failed/i.test(err.message)
        if (!retryable) throw err
        const settings = await this.getSettings()
        const len = params.slug_length || settings.slug_default_length || DEFAULT_SLUG_LENGTH
        slug = await generateUniqueSlug(this.db, len, async (db, candidate) => {
          const row = await db.prepare('SELECT slug FROM tools_shortlinks_slugs WHERE slug = ? LIMIT 1').bind(candidate).first()
          return Boolean(row)
        })
      }
    }

    const inserted = await this.db
      .prepare('SELECT link_id FROM tools_shortlinks_slugs WHERE slug = ? AND user_id = ?')
      .bind(slug, this.userId)
      .first<{ link_id: number }>()
    if (!inserted) {
      throw new ApiError(500, 'internal', 'Link was not persisted')
    }
    linkId = inserted.link_id

    if (params.tags !== undefined) await this.setLinkTags(linkId, params.tags)

    return (await this.getLinkById(linkId))!
  }

  /** Best-effort title backfill, run after the response so creating a link never waits on the target. */
  async fillMissingLabel(linkId: number): Promise<void> {
    const row = await this.db
      .prepare('SELECT url, label FROM tools_shortlinks_links WHERE id = ? AND user_id = ?')
      .bind(linkId, this.userId)
      .first<{ url: string; label: string | null }>()
    if (!row || row.label) return

    const sniffed = await fetchPageTitle(row.url, 3000)
    if (!sniffed) return
    await this.db
      .prepare('UPDATE tools_shortlinks_links SET label = ? WHERE id = ? AND user_id = ? AND label IS NULL')
      .bind(sniffed, linkId, this.userId)
      .run()
  }

  async findLinkIdBySlug(slug: string): Promise<number | null> {
    const row = await this.db.prepare(
      'SELECT link_id FROM tools_shortlinks_slugs WHERE slug = ? AND user_id = ? LIMIT 1',
    ).bind(slug, this.userId).first<{ link_id: number }>()
    return row?.link_id ?? null
  }

  async getLinkById(id: number): Promise<ShortLink | null> {
    const linkRow = await this.db
      .prepare('SELECT * FROM tools_shortlinks_links WHERE id = ? AND user_id = ?')
      .bind(id, this.userId)
      .first<{
        id: number
        user_id: string
        url: string
        label: string | null
        password_hash: string | null
        is_password_protected: number
        created_at: number
        expires_at: number | null
        created_via: string | null
        created_by: string
        total_clicks: number
        lifecycle_state: 'active' | 'disabled' | 'archived'
        edge_flags: number
        routing_rules: string | null
        og_preview: string | null
      }>()

    if (!linkRow) return null

    const slugRows = await this.db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM tools_shortlinks_clicks c WHERE c.slug = s.slug AND c.user_id = ?) as click_count
         FROM tools_shortlinks_slugs s
         WHERE s.link_id = ? AND s.user_id = ?
         ORDER BY s.is_primary DESC, s.created_at ASC`,
      )
      .bind(this.userId, id, this.userId)
      .all<{
        slug: string
        link_id: number
        is_custom: number
        is_primary: number
        click_count: number
        created_at: number
        disabled_at: number | null
      }>()

    const slugs: ShortLinkSlug[] = (slugRows.results ?? []).map((s) => ({
      slug: s.slug,
      link_id: s.link_id,
      is_custom: Boolean(s.is_custom),
      is_primary: Boolean(s.is_primary),
      click_count: s.click_count || 0,
      created_at: s.created_at,
      disabled_at: s.disabled_at,
    }))

    const tagMap = await this.tagsForLinks([linkRow.id])

    return {
      id: linkRow.id,
      user_id: linkRow.user_id,
      url: linkRow.url,
      label: linkRow.label,
      password_protected: Boolean(linkRow.password_hash),
      created_at: linkRow.created_at,
      expires_at: linkRow.expires_at,
      created_via: linkRow.created_via,
      created_by: linkRow.created_by,
      slugs,
      total_clicks: linkRow.total_clicks || 0,
      lifecycle_state: linkRow.lifecycle_state,
      unsafe: Boolean(linkRow.edge_flags & 1),
      redirect_with_query: Boolean(linkRow.edge_flags & 2),
      routing_rules: routingRulesFromRow(linkRow.routing_rules),
      og_preview: ogPreviewFromRow(linkRow.og_preview),
      tags: tagMap.get(linkRow.id) || [],
    }
  }

  /**
   * Loads slugs for a set of links in slices, so a page or a whole bundle never builds an `IN` list
   * wider than D1's bound-parameter ceiling.
   */
  async slugsForLinks(linkIds: number[]): Promise<Map<number, ShortLinkSlug[]>> {
    const slugMap = new Map<number, ShortLinkSlug[]>()
    for (let offset = 0; offset < linkIds.length; offset += LINK_ID_CHUNK_SIZE) {
      const chunk = linkIds.slice(offset, offset + LINK_ID_CHUNK_SIZE)
      const placeholders = chunk.map(() => '?').join(',')
      const slugRows = await this.db
        .prepare(
          `SELECT s.*, (SELECT COUNT(*) FROM tools_shortlinks_clicks c WHERE c.slug = s.slug AND c.user_id = ?) as click_count
           FROM tools_shortlinks_slugs s
           WHERE s.link_id IN (${placeholders}) AND s.user_id = ?
           ORDER BY s.is_primary DESC, s.created_at ASC`,
        )
        .bind(this.userId, ...chunk, this.userId)
        .all<{
          slug: string
          link_id: number
          is_custom: number
          is_primary: number
          click_count: number
          created_at: number
          disabled_at: number | null
        }>()

      for (const s of slugRows.results ?? []) {
        const list = slugMap.get(s.link_id) || []
        list.push({
          slug: s.slug,
          link_id: s.link_id,
          is_custom: Boolean(s.is_custom),
          is_primary: Boolean(s.is_primary),
          click_count: s.click_count || 0,
          created_at: s.created_at,
          disabled_at: s.disabled_at,
        })
        slugMap.set(s.link_id, list)
      }
    }
    return slugMap
  }

  /** Loads the tag names of a set of links in the same slices as the slug loader. */
  async tagsForLinks(linkIds: number[]): Promise<Map<number, string[]>> {
    const tagMap = new Map<number, string[]>()
    for (let offset = 0; offset < linkIds.length; offset += LINK_ID_CHUNK_SIZE) {
      const chunk = linkIds.slice(offset, offset + LINK_ID_CHUNK_SIZE)
      const placeholders = chunk.map(() => '?').join(',')
      const rows = await this.db
        .prepare(
          `SELECT lt.link_id, lt.tag_name AS name
           FROM tools_shortlinks_link_tags lt
           WHERE lt.user_id = ? AND lt.link_id IN (${placeholders})
           ORDER BY lt.tag_name ASC`,
        )
        .bind(this.userId, ...chunk)
        .all<{ link_id: number; name: string }>()
      for (const row of rows.results ?? []) {
        const list = tagMap.get(row.link_id) || []
        list.push(row.name)
        tagMap.set(row.link_id, list)
      }
    }
    return tagMap
  }

  /** Replaces every tag of one link, keeping the user's tag names canonical in one table. */
  async setLinkTags(linkId: number, tags: string[]): Promise<void> {
    const names = [...new Set(
      tags
        .map((tag) => tag.trim().toLowerCase())
        .filter((tag) => tag.length > 0 && tag.length <= MAX_TAG_LENGTH),
    )].slice(0, MAX_TAGS_PER_LINK)
    const now = Math.floor(Date.now() / 1000)
    await this.db
      .prepare('DELETE FROM tools_shortlinks_link_tags WHERE link_id = ? AND user_id = ?')
      .bind(linkId, this.userId)
      .run()
    if (names.length === 0) return

    const statements = []
    for (const name of names) {
      statements.push(
        this.db
          .prepare('INSERT OR IGNORE INTO tools_shortlinks_tags (user_id, name, created_at) VALUES (?, ?, ?)')
          .bind(this.userId, name, now),
        this.db
          .prepare('INSERT OR IGNORE INTO tools_shortlinks_link_tags (user_id, link_id, tag_name) VALUES (?, ?, ?)')
          .bind(this.userId, linkId, name),
      )
    }
    await this.db.batch(statements)
  }

  async listLinks(params: {
    filter?: 'all' | 'active' | 'disabled'
    status?: 'all' | 'active' | 'disabled'
    sort?: 'created_at' | 'clicks'
    sort_by?: string
    sort_order?: 'asc' | 'desc'
    bundle_id?: number
    search?: string
    tag?: string
    offset?: number
    limit?: number
  }): Promise<{ items: ShortLink[]; links: ShortLink[]; total: number }> {
    const filter = params.status || params.filter || 'all'
    const sort = params.sort_by === 'clicks' || params.sort === 'clicks' ? 'clicks' : 'created_at'
    const sortOrder = params.sort_order?.toLowerCase() === 'asc' ? 'ASC' : 'DESC'
    const offset = Math.min(1_000_000, Math.max(0, Math.floor(params.offset || 0)))
    const limit = Math.min(100, Math.max(1, Math.floor(params.limit || 20)))
    const now = Math.floor(Date.now() / 1000)

    let whereClause = "WHERE l.user_id = ? AND l.lifecycle_state != 'archived'"
    const binds: (string | number)[] = [this.userId]

    if (filter === 'active') {
      whereClause += " AND l.lifecycle_state = 'active' AND (l.expires_at IS NULL OR l.expires_at > ?) AND EXISTS (SELECT 1 FROM tools_shortlinks_slugs s WHERE s.link_id = l.id AND s.disabled_at IS NULL)"
      binds.push(now)
    } else if (filter === 'disabled') {
      whereClause += " AND (l.lifecycle_state != 'active' OR (l.expires_at IS NOT NULL AND l.expires_at <= ?) OR NOT EXISTS (SELECT 1 FROM tools_shortlinks_slugs s WHERE s.link_id = l.id AND s.disabled_at IS NULL))"
      binds.push(now)
    }

    if (params.bundle_id) {
      whereClause += ' AND l.id IN (SELECT link_id FROM tools_shortlinks_bundle_links WHERE bundle_id = ? AND user_id = ?)'
      binds.push(params.bundle_id, this.userId)
    }

    if (params.search && params.search.trim().length > 0) {
      const q = `%${params.search.trim()}%`
      whereClause += ' AND (l.url LIKE ? OR l.label LIKE ? OR EXISTS (SELECT 1 FROM tools_shortlinks_slugs s WHERE s.link_id = l.id AND s.slug LIKE ?))'
      binds.push(q, q, q)
    }

    if (params.tag && params.tag.trim().length > 0) {
      whereClause += ` AND l.id IN (SELECT lt.link_id FROM tools_shortlinks_link_tags lt
        WHERE lt.user_id = ? AND lt.tag_name = ?)`
      binds.push(this.userId, params.tag.trim().toLowerCase())
    }

    // Count total
    const countQuery = `SELECT COUNT(*) as cnt FROM tools_shortlinks_links l ${whereClause}`
    const countRow = await this.db.prepare(countQuery).bind(...binds).first<{ cnt: number }>()
    const total = countRow?.cnt || 0

    // Fetch link IDs and rows
    let orderSql = `ORDER BY l.created_at ${sortOrder}`
    if (sort === 'clicks') {
      orderSql = `ORDER BY l.total_clicks ${sortOrder}, l.created_at ${sortOrder}`
    }

    const query = `
      SELECT l.*
      FROM tools_shortlinks_links l
      ${whereClause}
      ${orderSql}
      LIMIT ${limit} OFFSET ${offset}
    `
    const rows = await this.db.prepare(query).bind(...binds).all<{
      id: number
      user_id: string
      url: string
      label: string | null
      password_hash: string | null
      is_password_protected: number
      created_at: number
      expires_at: number | null
      created_via: string | null
      created_by: string
      total_clicks: number
      lifecycle_state: 'active' | 'disabled' | 'archived'
      edge_flags: number
      routing_rules: string | null
      og_preview: string | null
    }>()

    const linkIds = (rows.results ?? []).map((r) => r.id)
    if (linkIds.length === 0) {
      return { items: [], links: [], total }
    }

    // Batch load slugs in slices so a full page stays inside D1's bound-parameter limit.
    const slugMap = await this.slugsForLinks(linkIds)
    const tagMap = await this.tagsForLinks(linkIds)

    const items: ShortLink[] = (rows.results ?? []).map((r) => ({
      id: r.id,
      user_id: r.user_id,
      url: r.url,
      label: r.label,
      password_protected: Boolean(r.password_hash),
      created_at: r.created_at,
      expires_at: r.expires_at,
      created_via: r.created_via,
      created_by: r.created_by,
      slugs: slugMap.get(r.id) || [],
      total_clicks: r.total_clicks || 0,
      lifecycle_state: r.lifecycle_state,
      unsafe: Boolean(r.edge_flags & 1),
      redirect_with_query: Boolean(r.edge_flags & 2),
      routing_rules: routingRulesFromRow(r.routing_rules),
      og_preview: ogPreviewFromRow(r.og_preview),
      tags: tagMap.get(r.id) || [],
    }))

    return { items, links: items, total }
  }

  async updateLink(
    id: number,
    data: {
      url?: string
      label?: string | null
      password?: string | null
      expires_at?: number | null
      unsafe?: boolean
      redirect_with_query?: boolean
      tags?: string[]
      routing_rules?: RoutingRules | null
      og_preview?: OgPreview | null
    },
  ): Promise<ShortLink> {
    const existing = await this.getLinkById(id)
    if (!existing) {
      throw ApiError.notFound('Link not found')
    }

    const updates: string[] = []
    const binds: (string | number | null)[] = []

    if (data.url !== undefined) {
      const url = normalizeUrl(data.url)
      const normalized = url.toLowerCase()
      const conflict = await this.db
        .prepare('SELECT id FROM tools_shortlinks_links WHERE user_id = ? AND normalized_url = ? AND id != ? LIMIT 1')
        .bind(this.userId, normalized, id)
        .first<{ id: number }>()
      if (conflict) throw ApiError.conflict('Another short link already points at this URL')
      updates.push('url = ?, normalized_url = ?')
      binds.push(url, normalized)
    }
    if (data.label !== undefined) {
      updates.push('label = ?')
      binds.push(data.label ? data.label.trim() : null)
    }
    if (data.expires_at !== undefined) {
      updates.push('expires_at = ?')
      binds.push(data.expires_at)
    }
    if (data.password !== undefined) {
      if (data.password && data.password.trim().length > 0) {
        const hash = await hashPassword(data.password.trim())
        updates.push('password_hash = ?, is_password_protected = 1')
        binds.push(hash)
      } else {
        updates.push('password_hash = NULL, is_password_protected = 0')
      }
    }
    if (data.unsafe !== undefined || data.redirect_with_query !== undefined) {
      let flags = (existing.unsafe ? 1 : 0) | (existing.redirect_with_query ? 2 : 0)
      if (data.unsafe !== undefined) flags = data.unsafe ? flags | 1 : flags & ~1
      if (data.redirect_with_query !== undefined) {
        flags = data.redirect_with_query ? flags | 2 : flags & ~2
      }
      updates.push('edge_flags = ?')
      binds.push(flags)
    }
    if (data.routing_rules !== undefined) {
      updates.push('routing_rules = ?')
      const rules = data.routing_rules && Object.keys(data.routing_rules).length > 0 ? JSON.stringify(data.routing_rules) : null
      binds.push(rules)
    }
    if (data.og_preview !== undefined) {
      updates.push('og_preview = ?')
      const preview = data.og_preview && Object.keys(data.og_preview).length > 0 ? JSON.stringify(data.og_preview) : null
      binds.push(preview)
    }

    if (updates.length > 0) {
      binds.push(id, this.userId)
      const sql = `UPDATE tools_shortlinks_links SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`
      await this.db.prepare(sql).bind(...binds).run()
    }

    if (data.tags !== undefined) await this.setLinkTags(id, data.tags)

    return (await this.getLinkById(id))!
  }

  async deleteLink(id: number): Promise<void> {
    const link = await this.getLinkById(id)
    if (!link) {
      throw ApiError.notFound('Link not found')
    }

    if (link.total_clicks > 0) {
      throw ApiError.conflict('This link has click history and can only be archived, so its analytics stay readable')
    }

    await this.db.batch([
      this.db
        .prepare('DELETE FROM tools_shortlinks_link_tags WHERE link_id = ? AND user_id = ?')
        .bind(id, this.userId),
      this.db
        .prepare('DELETE FROM tools_shortlinks_links WHERE id = ? AND user_id = ?')
        .bind(id, this.userId),
    ])
  }

  /**
   * Link-level lifecycle: disabling or archiving takes every alias down together, because a reader
   * who saved a secondary slug must see the same 404 as the primary. Reactivating restores them.
   */
  async setLinkLifecycle(id: number, state: 'active' | 'disabled' | 'archived'): Promise<void> {
    const link = await this.getLinkById(id)
    if (!link) throw ApiError.notFound('Link not found')
    const now = Math.floor(Date.now() / 1000)

    await this.db.batch([
      this.db
        .prepare('UPDATE tools_shortlinks_links SET lifecycle_state = ? WHERE id = ? AND user_id = ?')
        .bind(state, id, this.userId),
      state === 'active'
        ? this.db
            .prepare('UPDATE tools_shortlinks_slugs SET disabled_at = NULL WHERE link_id = ? AND user_id = ?')
            .bind(id, this.userId)
        : this.db
            .prepare('UPDATE tools_shortlinks_slugs SET disabled_at = COALESCE(disabled_at, ?) WHERE link_id = ? AND user_id = ?')
            .bind(now, id, this.userId),
    ])
  }

  async archiveLink(id: number): Promise<void> {
    await this.setLinkLifecycle(id, 'archived')
  }

  // -------------------------------------------------------------------------
  // Slugs Management
  // -------------------------------------------------------------------------

  async addSlug(linkId: number, rawSlug: string): Promise<ShortLinkSlug> {
    const owned = await this.db
      .prepare('SELECT id FROM tools_shortlinks_links WHERE id = ? AND user_id = ?')
      .bind(linkId, this.userId)
      .first<{ id: number }>()
    if (!owned) {
      throw ApiError.notFound('Link not found')
    }

    const slug = rawSlug.trim().toLowerCase()
    const validationErr = validateCustomSlug(slug)
    if (validationErr) {
      throw ApiError.badRequest(validationErr)
    }

    const existingSlug = await this.db
      .prepare('SELECT slug FROM tools_shortlinks_slugs WHERE slug = ? LIMIT 1')
      .bind(slug)
      .first()
    if (existingSlug) {
      throw ApiError.conflict('This slug is not available')
    }

    const now = Math.floor(Date.now() / 1000)
    await this.db
      .prepare(
        `INSERT INTO tools_shortlinks_slugs (slug, user_id, link_id, is_custom, is_primary, created_at, disabled_at)
         VALUES (?, ?, ?, 1, 0, ?, NULL)`,
      )
      .bind(slug, this.userId, linkId, now)
      .run()

    return {
      slug,
      link_id: linkId,
      is_custom: true,
      is_primary: false,
      click_count: 0,
      created_at: now,
      disabled_at: null,
    }
  }

  async setPrimarySlug(linkId: number, slug: string): Promise<void> {
    const row = await this.db
      .prepare('SELECT slug FROM tools_shortlinks_slugs WHERE link_id = ? AND slug = ? AND user_id = ?')
      .bind(linkId, slug, this.userId)
      .first()

    if (!row) {
      throw ApiError.notFound('Slug not found for this link')
    }

    await this.db.batch([
      this.db
        .prepare('UPDATE tools_shortlinks_slugs SET is_primary = 0 WHERE link_id = ? AND user_id = ?')
        .bind(linkId, this.userId),
      this.db
        .prepare('UPDATE tools_shortlinks_slugs SET is_primary = 1 WHERE slug = ? AND link_id = ? AND user_id = ?')
        .bind(slug, linkId, this.userId),
    ])
  }

  async disableSlug(linkId: number, slug: string): Promise<void> {
    const now = Math.floor(Date.now() / 1000)
    const res = await this.db
      .prepare('UPDATE tools_shortlinks_slugs SET disabled_at = ? WHERE link_id = ? AND slug = ? AND user_id = ?')
      .bind(now, linkId, slug, this.userId)
      .run()
    if ((res.meta.changes ?? 0) === 0) throw ApiError.notFound('Slug not found for this link')
  }

  async enableSlug(linkId: number, slug: string): Promise<void> {
    const res = await this.db
      .prepare('UPDATE tools_shortlinks_slugs SET disabled_at = NULL WHERE link_id = ? AND slug = ? AND user_id = ?')
      .bind(linkId, slug, this.userId)
      .run()
    if ((res.meta.changes ?? 0) === 0) throw ApiError.notFound('Slug not found for this link')
  }

  async deleteSlug(linkId: number, slug: string): Promise<void> {
    const slugRow = await this.db
      .prepare('SELECT * FROM tools_shortlinks_slugs WHERE slug = ? AND link_id = ? AND user_id = ?')
      .bind(slug, linkId, this.userId)
      .first<{ slug: string; link_id: number; is_primary: number }>()

    if (!slugRow) {
      throw ApiError.notFound('Slug not found')
    }

    const clickRow = await this.db
      .prepare('SELECT COUNT(*) as cnt FROM tools_shortlinks_clicks WHERE slug = ? AND user_id = ?')
      .bind(slug, this.userId)
      .first<{ cnt: number }>()

    if ((clickRow?.cnt || 0) > 0) {
      throw ApiError.badRequest('Cannot delete slug with click history. Please disable it instead.')
    }

    // Check count of remaining slugs
    const countRow = await this.db
      .prepare('SELECT COUNT(*) as cnt FROM tools_shortlinks_slugs WHERE link_id = ? AND user_id = ?')
      .bind(slugRow.link_id, this.userId)
      .first<{ cnt: number }>()

    if ((countRow?.cnt || 0) <= 1) {
      throw ApiError.badRequest('Cannot delete the only slug attached to a short link')
    }

    const statements = [
      this.db
        .prepare('DELETE FROM tools_shortlinks_slugs WHERE slug = ? AND user_id = ?')
        .bind(slug, this.userId),
    ]
    if (slugRow.is_primary) {
      const nextSlug = await this.db
        .prepare('SELECT slug FROM tools_shortlinks_slugs WHERE link_id = ? AND slug != ? AND user_id = ? LIMIT 1')
        .bind(slugRow.link_id, slug, this.userId)
        .first<{ slug: string }>()
      if (nextSlug) {
        // After the delete, so the one-primary index never sees two rows at once.
        statements.push(
          this.db
            .prepare('UPDATE tools_shortlinks_slugs SET is_primary = 1 WHERE slug = ? AND link_id = ? AND user_id = ?')
            .bind(nextSlug.slug, slugRow.link_id, this.userId),
        )
      }
    }
    await this.db.batch(statements)
  }
}
