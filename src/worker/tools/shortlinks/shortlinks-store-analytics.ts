/** Redirect lookup, click recording, rollups and analytics queries. */
import type { AnalyticsBounds, BreakdownPage, ClickData, ClickStats, DashboardStats, RealtimeClick, RealtimeFeed, ShortlinksSettings, TimelineData, TimelineRange } from '@shared/tools/shortlinks/types'
import { computeDelta, fillMissingOptions, formatAvgPerDay, heatmapCells, rangeToSinceTs, timelineBuckets, timeZoneOffsetSeconds } from './analytics'
import { CLICK_DEDUPE_WINDOW_SECONDS, clip, escapeLikePattern } from './shortlinks-store-support'
import { ShortlinksStoreLinks } from './shortlinks-store-links'
import { ApiError } from '../../lib/errors'

const RAW_ANALYTICS_ROW_LIMIT = 200_000
const TIME_SLOT_SECONDS = 900

/** Offset shared across the window when the zone is stable (no DST change inside it), else null. */
function stableOffsetSeconds(timeZone: string | undefined, from: number, to: number): number | null {
  if (to <= from) return null
  const start = timeZoneOffsetSeconds(timeZone, from)
  const mid = timeZoneOffsetSeconds(timeZone, Math.floor((from + to) / 2))
  const end = timeZoneOffsetSeconds(timeZone, to)
  if (start !== mid || mid !== end || start % TIME_SLOT_SECONDS !== 0) return null
  return start
}
export abstract class ShortlinksStoreAnalytics extends ShortlinksStoreLinks {

  // -------------------------------------------------------------------------
  // Click Ingestion & Public Resolution
  // -------------------------------------------------------------------------

  async findSlugForRedirect(slug: string): Promise<{
    slug: string
    link_id: number
    user_id: string
    url: string
    disabled_at: number | null
    expires_at: number | null
    password_hash: string | null
    is_password_protected: boolean
    edge_flags: number
    routing_rules: string | null
    og_preview: string | null
    label: string | null
  } | null> {
    const row = await this.db
      .prepare(
        `SELECT s.slug, s.link_id, s.user_id, s.disabled_at, l.url, l.label, l.expires_at, l.password_hash, l.is_password_protected, l.edge_flags, l.routing_rules, l.og_preview
         FROM tools_shortlinks_slugs s
         JOIN tools_shortlinks_links l ON s.link_id = l.id
         WHERE s.slug = ? AND l.lifecycle_state = 'active'`,
      )
      .bind(slug)
      .first<{
        slug: string
        link_id: number
        user_id: string
        disabled_at: number | null
        url: string
        expires_at: number | null
        password_hash: string | null
        is_password_protected: number
        edge_flags: number
        routing_rules: string | null
        og_preview: string | null
        label: string | null
      }>()

    if (!row) return null

    return {
      slug: row.slug,
      link_id: row.link_id,
      user_id: row.user_id,
      url: row.url,
      disabled_at: row.disabled_at,
      expires_at: row.expires_at,
      password_hash: row.password_hash,
      is_password_protected: Boolean(row.password_hash),
      edge_flags: row.edge_flags,
      routing_rules: row.routing_rules,
      og_preview: row.og_preview,
      label: row.label,
    }
  }

  async recordClick(slug: string, linkId: number, targetUserId: string, click: ClickData): Promise<void> {
    const now = Math.floor(Date.now() / 1000)

    // A public redirect is an unauthenticated write. A crawler that ignores the 302, a page that
    // refreshes itself, or one reader holding down a shortcut would otherwise turn `/l/:slug` into an
    // unbounded D1 writer and inflate the owner's statistics. The fingerprint counts once per slug
    // inside the window; the dedupe key carries the slug so a reader who opens two aliases of the same
    // link still produces a click for each alias. Bots are stored with `is_bot = 1` so the settings
    // switch can decide later whether analytics include them.
    if (click.visitorFp) {
      const recent = await this.db
        .prepare(
          `SELECT 1 AS seen FROM tools_shortlinks_clicks
            WHERE user_id = ? AND link_id = ? AND slug = ? AND visitor_fp = ? AND clicked_at >= ?
            LIMIT 1`,
        )
        .bind(targetUserId, linkId, slug, click.visitorFp, now - CLICK_DEDUPE_WINDOW_SECONDS)
        .first<{ seen: number }>()
      if (recent) return
    }

    const insertStatement = this.db
      .prepare(
        `INSERT INTO tools_shortlinks_clicks (
           user_id, link_id, slug, clicked_at, referrer, referrer_host, country, region, city,
           device_type, os, browser, language, link_mode, channel,
           utm_source, utm_medium, utm_campaign, utm_term, utm_content,
           user_agent, is_bot, visitor_fp, is_self_referrer
         ) VALUES (
           ?, ?, ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?,
           ?, ?, ?, ?
         )`,
      )
      .bind(
        targetUserId,
        linkId,
        slug,
        now,
        clip(click.referrer, 512),
        clip(click.referrerHost, 255),
        clip(click.country, 8),
        clip(click.region, 128),
        clip(click.city, 128),
        click.deviceType || 'desktop',
        click.os || 'other',
        click.browser || 'Other',
        click.language || null,
        click.linkMode || 'link',
        click.channel || null,
        clip(click.utmSource, 64),
        clip(click.utmMedium, 64),
        clip(click.utmCampaign, 128),
        clip(click.utmTerm, 64),
        clip(click.utmContent, 64),
        clip(click.userAgent, 256),
        click.isBot || 0,
        click.visitorFp || null,
        click.isSelfReferrer || 0,
      )

    await this.db.batch([
      insertStatement,
      this.db
        .prepare('UPDATE tools_shortlinks_links SET total_clicks = total_clicks + 1, last_clicked_at = ? WHERE id = ? AND user_id = ?')
        .bind(now, linkId, targetUserId),
    ])
  }

  // -------------------------------------------------------------------------
  // Analytics
  // -------------------------------------------------------------------------

  clickScope(settings: ShortlinksSettings): string {
    let scope = ''
    if (settings.filter_bots) scope += ' AND is_bot = 0'
    if (settings.filter_self_referrers) scope += ' AND is_self_referrer = 0'
    return scope
  }

  private async assertScopeExists(linkId?: number, bundleId?: number): Promise<void> {
    if (linkId) {
      const link = await this.db
        .prepare('SELECT id FROM tools_shortlinks_links WHERE id = ? AND user_id = ?')
        .bind(linkId, this.userId)
        .first<{ id: number }>()
      if (!link) throw ApiError.notFound('Link not found')
    } else if (bundleId) {
      const bundle = await this.db
        .prepare('SELECT id FROM tools_shortlinks_bundles WHERE id = ? AND user_id = ?')
        .bind(bundleId, this.userId)
        .first<{ id: number }>()
      if (!bundle) throw ApiError.notFound('Bundle not found')
    }
  }

  /** SQL pre-aggregates clicks into aligned slots when the zone offset is stable; raw rows otherwise. */
  private async loadClickTimes(
    where: string,
    binds: (string | number)[],
    timeZone: string | undefined,
    from: number,
    to: number,
  ): Promise<{ clicked_at: number; count?: number }[]> {
    const offset = stableOffsetSeconds(timeZone, from, to)
    if (offset !== null) {
      const rows = await this.db
        .prepare(
          `SELECT CAST((clicked_at + ?) / ${TIME_SLOT_SECONDS} AS INTEGER) * ${TIME_SLOT_SECONDS} - ? AS clicked_at,
                  COUNT(*) AS count
           FROM tools_shortlinks_clicks
           WHERE ${where}
           GROUP BY 1
           ORDER BY 1 ASC`,
        )
        .bind(offset, offset, ...binds)
        .all<{ clicked_at: number; count: number }>()
      return rows.results ?? []
    }
    const rows = await this.db
      .prepare(
        `SELECT clicked_at FROM tools_shortlinks_clicks
         WHERE ${where}
         ORDER BY clicked_at ASC
         LIMIT ?`,
      )
      .bind(...binds, RAW_ANALYTICS_ROW_LIMIT)
      .all<{ clicked_at: number }>()
    if ((rows.results?.length ?? 0) >= RAW_ANALYTICS_ROW_LIMIT) {
      console.warn('[shortlinks] analytics raw row limit reached; result may be truncated')
    }
    return rows.results ?? []
  }

  async getLinkAnalytics(linkId: number, range: TimelineRange = '30d', bounds?: AnalyticsBounds): Promise<ClickStats> {
    const settings = await this.getSettings()
    const link = await this.db
      .prepare('SELECT created_at FROM tools_shortlinks_links WHERE id = ? AND user_id = ?')
      .bind(linkId, this.userId)
      .first<{ created_at: number }>()
    if (!link) throw ApiError.notFound('Link not found')
    let scope = `user_id = ? AND link_id = ?`
    const binds: (string | number)[] = [this.userId, linkId]

    const sinceTs = bounds?.from ?? rangeToSinceTs(range)
    if (sinceTs !== undefined) {
      scope += ' AND clicked_at >= ?'
      binds.push(sinceTs)
    }
    if (bounds?.to !== undefined) {
      scope += ' AND clicked_at < ?'
      binds.push(bounds.to)
    }
    const where = `${scope}${this.clickScope(settings)}`

    const [
      totalRow,
      uniqueVisitorsRow,
      countries,
      referrers,
      referrerHosts,
      devices,
      osList,
      browsers,
      linkModes,
      channels,
      slugClicks,
      numCountriesRow,
      numReferrersRow,
      numHostsRow,
      numOsRow,
      numBrowsersRow,
      botClicksRow,
      allClicksRow,
    ] = await Promise.all([
      this.db.prepare(`SELECT COUNT(*) as cnt FROM tools_shortlinks_clicks WHERE ${where}`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT COUNT(DISTINCT visitor_fp) as cnt FROM tools_shortlinks_clicks WHERE ${where} AND visitor_fp IS NOT NULL`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT country as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND country IS NOT NULL GROUP BY country ORDER BY count DESC LIMIT 10`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT referrer as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND referrer IS NOT NULL AND referrer NOT LIKE 'android-app://%' GROUP BY referrer ORDER BY count DESC LIMIT 10`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT referrer_host as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND referrer_host IS NOT NULL GROUP BY referrer_host ORDER BY count DESC LIMIT 10`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT device_type as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND device_type IS NOT NULL GROUP BY device_type ORDER BY count DESC`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT os as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND os IS NOT NULL GROUP BY os ORDER BY count DESC LIMIT 10`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT browser as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND browser IS NOT NULL GROUP BY browser ORDER BY count DESC LIMIT 10`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT link_mode as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} GROUP BY link_mode ORDER BY count DESC`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT channel as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND channel IS NOT NULL GROUP BY channel ORDER BY count DESC LIMIT 10`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT slug, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} GROUP BY slug ORDER BY count DESC`).bind(...binds).all<{ slug: string; count: number }>(),
      this.db.prepare(`SELECT COUNT(DISTINCT country) as cnt FROM tools_shortlinks_clicks WHERE ${where} AND country IS NOT NULL`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT COUNT(DISTINCT referrer) as cnt FROM tools_shortlinks_clicks WHERE ${where} AND referrer IS NOT NULL AND referrer NOT LIKE 'android-app://%'`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT COUNT(DISTINCT referrer_host) as cnt FROM tools_shortlinks_clicks WHERE ${where} AND referrer_host IS NOT NULL`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT COUNT(DISTINCT os) as cnt FROM tools_shortlinks_clicks WHERE ${where} AND os IS NOT NULL`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT COUNT(DISTINCT browser) as cnt FROM tools_shortlinks_clicks WHERE ${where} AND browser IS NOT NULL`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT COUNT(*) as cnt FROM tools_shortlinks_clicks WHERE ${scope} AND is_bot = 1`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT COUNT(*) as cnt FROM tools_shortlinks_clicks WHERE ${scope}`).bind(...binds).first<{ cnt: number }>(),
    ])

    return {
      total_clicks: totalRow?.cnt || 0,
      unique_visitors: uniqueVisitorsRow?.cnt || 0,
      avg_clicks_per_day: formatAvgPerDay(totalRow?.cnt || 0, range, link?.created_at),
      countries: countries.results ?? [],
      referrers: referrers.results ?? [],
      referrer_hosts: referrerHosts.results ?? [],
      devices: devices.results ?? [],
      operating_systems: osList.results ?? [],
      browsers: browsers.results ?? [],
      link_modes: fillMissingOptions(linkModes.results ?? [], ['link', 'qr']),
      channels: channels.results ?? [],
      slug_clicks: slugClicks.results ?? [],
      num_countries: numCountriesRow?.cnt || 0,
      num_referrers: numReferrersRow?.cnt || 0,
      num_referrer_hosts: numHostsRow?.cnt || 0,
      num_os: numOsRow?.cnt || 0,
      num_browsers: numBrowsersRow?.cnt || 0,
      bot_clicks: botClicksRow?.cnt || 0,
      bot_ratio: allClicksRow?.cnt ? (botClicksRow?.cnt || 0) / allClicksRow.cnt : 0,
    }
  }

  async getTimeline(
    linkId?: number,
    bundleId?: number,
    range: TimelineRange = '30d',
    timeZone?: string,
    bounds?: AnalyticsBounds,
  ): Promise<TimelineData> {
    await this.assertScopeExists(linkId, bundleId)
    const settings = await this.getSettings()
    const now = Math.floor(Date.now() / 1000)
    let where = `user_id = ?${this.clickScope(settings)}`
    const binds: (string | number)[] = [this.userId]

    if (linkId) {
      where += ' AND link_id = ?'
      binds.push(linkId)
    } else if (bundleId) {
      where += ' AND link_id IN (SELECT link_id FROM tools_shortlinks_bundle_links WHERE bundle_id = ? AND user_id = ?)'
      binds.push(bundleId, this.userId)
    }

    const sinceTs = bounds?.from ?? rangeToSinceTs(range, now)
    if (sinceTs !== undefined) {
      where += ' AND clicked_at >= ?'
      binds.push(sinceTs)
    }
    if (bounds?.to !== undefined) {
      where += ' AND clicked_at < ?'
      binds.push(bounds.to)
    }

    // Bucketing happens in the reader's calendar, so timestamps are pre-grouped in aligned slots
    // (or fetched raw for DST-crossing windows) and then bucketed locally.
    const rows = await this.loadClickTimes(where, binds, timeZone, sinceTs ?? 0, bounds?.to ?? now)

    const buckets = timelineBuckets(
      rows,
      bounds?.from !== undefined || bounds?.to !== undefined ? 'all' : range,
      bounds?.to ?? now,
      timeZone,
    )
    return { range, buckets }
  }

  async getBreakdownPage(params: {
    linkId?: number
    bundleId?: number
    dimension: string
    range?: TimelineRange
    bounds?: AnalyticsBounds
    offset?: number
    limit?: number
    search?: string
  }): Promise<BreakdownPage> {
    await this.assertScopeExists(params.linkId, params.bundleId)
    const dimension = params.dimension
    const offset = Math.min(1_000_000, Math.max(0, Math.floor(params.offset || 0)))
    const limit = Math.min(100, Math.max(1, Math.floor(params.limit || 10)))
    const range = params.range || '30d'

    let col = 'country'
    if (dimension === 'referrer' || dimension === 'referrers') col = 'referrer'
    else if (dimension === 'referrer_host' || dimension === 'referrer_hosts' || dimension === 'domain') col = 'referrer_host'
    else if (dimension === 'device_type' || dimension === 'devices') col = 'device_type'
    else if (dimension === 'os' || dimension === 'operating_systems' || dimension === 'operating_system') col = 'os'
    else if (dimension === 'browser' || dimension === 'browsers') col = 'browser'
    else if (dimension === 'channel' || dimension === 'channels') col = 'channel'
    else if (dimension === 'link_mode' || dimension === 'link_modes') col = 'link_mode'
    else if (dimension === 'country' || dimension === 'countries') col = 'country'

    const settings = await this.getSettings()
    let where = `user_id = ?${this.clickScope(settings)}`
    const binds: (string | number)[] = [this.userId]

    if (params.linkId) {
      where += ' AND link_id = ?'
      binds.push(params.linkId)
    } else if (params.bundleId) {
      where += ' AND link_id IN (SELECT link_id FROM tools_shortlinks_bundle_links WHERE bundle_id = ? AND user_id = ?)'
      binds.push(params.bundleId, this.userId)
    }

    const sinceTs = params.bounds?.from ?? rangeToSinceTs(range)
    if (sinceTs !== undefined) {
      where += ' AND clicked_at >= ?'
      binds.push(sinceTs)
    }
    if (params.bounds?.to !== undefined) {
      where += ' AND clicked_at < ?'
      binds.push(params.bounds.to)
    }

    where += ` AND ${col} IS NOT NULL`

    const search = params.search?.trim()
    if (search) {
      const escaped = escapeLikePattern(search)
      where += ` AND ${col} LIKE ? ESCAPE '\\'`
      binds.push(`%${escaped}%`)
    }

    const countRow = await this.db
      .prepare(`SELECT COUNT(DISTINCT ${col}) as total FROM tools_shortlinks_clicks WHERE ${where}`)
      .bind(...binds)
      .first<{ total: number }>()
    const total = countRow?.total || 0

    const rows = await this.db
      .prepare(
        `SELECT ${col} as name, COUNT(*) as count
         FROM tools_shortlinks_clicks
         WHERE ${where}
         GROUP BY ${col}
         ORDER BY count DESC, name ASC
         LIMIT ${limit} OFFSET ${offset}`,
      )
      .bind(...binds)
      .all<{ name: string; count: number }>()

    const items = rows.results ?? []
    return {
      dimension,
      items,
      total,
      offset,
      limit,
      has_more: offset + items.length < total,
    }
  }

  async getHeatmap(
    linkId?: number,
    bundleId?: number,
    range: TimelineRange = '30d',
    timeZone?: string,
    bounds?: AnalyticsBounds,
  ): Promise<{ cells: { weekday: number; hour: number; count: number }[]; max: number }> {
    await this.assertScopeExists(linkId, bundleId)
    const settings = await this.getSettings()
    const now = Math.floor(Date.now() / 1000)
    let where = `user_id = ?${this.clickScope(settings)}`
    const binds: (string | number)[] = [this.userId]

    if (linkId) {
      where += ' AND link_id = ?'
      binds.push(linkId)
    } else if (bundleId) {
      where += ' AND link_id IN (SELECT link_id FROM tools_shortlinks_bundle_links WHERE bundle_id = ? AND user_id = ?)'
      binds.push(bundleId, this.userId)
    }

    const sinceTs = bounds?.from ?? rangeToSinceTs(range, now)
    if (sinceTs !== undefined) {
      where += ' AND clicked_at >= ?'
      binds.push(sinceTs)
    }
    if (bounds?.to !== undefined) {
      where += ' AND clicked_at < ?'
      binds.push(bounds.to)
    }

    const rows = await this.loadClickTimes(where, binds, timeZone, sinceTs ?? 0, bounds?.to ?? now)
    const cells = heatmapCells(rows, timeZone)
    const max = cells.reduce((peak, cell) => Math.max(peak, cell.count), 0)
    return { cells, max }
  }

  /**
   * The newest clicks of this account after the cursor the reader already saw, oldest first so the
   * feed can append without re-sorting. A first read (no cursor) asks for the latest page instead.
   */
  async listRealtimeClicks(afterId?: number, limit = 30): Promise<RealtimeFeed> {
    const size = Math.min(100, Math.max(1, Math.floor(limit)))
    const rows = afterId === undefined
      ? await this.db
        .prepare(
          `SELECT c.id, c.slug, c.link_id, l.label, c.clicked_at, c.country, c.device_type, c.browser, c.is_bot
           FROM tools_shortlinks_clicks c
           LEFT JOIN tools_shortlinks_links l ON l.id = c.link_id
           WHERE c.user_id = ?
           ORDER BY c.id DESC
           LIMIT ?`,
        )
        .bind(this.userId, size)
        .all<{
          id: number
          slug: string
          link_id: number
          label: string | null
          clicked_at: number
          country: string | null
          device_type: string | null
          browser: string | null
          is_bot: number
        }>()
      : await this.db
        .prepare(
          `SELECT c.id, c.slug, c.link_id, l.label, c.clicked_at, c.country, c.device_type, c.browser, c.is_bot
           FROM tools_shortlinks_clicks c
           LEFT JOIN tools_shortlinks_links l ON l.id = c.link_id
           WHERE c.user_id = ? AND c.id > ?
           ORDER BY c.id ASC
           LIMIT ?`,
        )
        .bind(this.userId, afterId, size)
        .all<{
          id: number
          slug: string
          link_id: number
          label: string | null
          clicked_at: number
          country: string | null
          device_type: string | null
          browser: string | null
          is_bot: number
        }>()

    const items: RealtimeClick[] = (rows.results ?? []).map((row) => ({
      id: row.id,
      slug: row.slug,
      link_id: row.link_id,
      label: row.label,
      clicked_at: row.clicked_at,
      country: row.country,
      device_type: row.device_type,
      browser: row.browser,
      is_bot: Boolean(row.is_bot),
    }))
    if (afterId === undefined) items.reverse()
    return {
      items,
      latest_id: items.length > 0 ? items[items.length - 1].id : afterId ?? 0,
    }
  }

  async getDashboardStats(range: TimelineRange = '30d', timeZone?: string, bounds?: AnalyticsBounds): Promise<DashboardStats> {
    const settings = await this.getSettings()
    const now = Math.floor(Date.now() / 1000)
    const sinceTs = bounds?.from ?? rangeToSinceTs(range, now)
    const prevSinceTs = sinceTs !== undefined ? sinceTs - (now - sinceTs) : undefined

    const scope = 'user_id = ?'
    const where = `${scope}${this.clickScope(settings)}`
    const binds: (string | number)[] = [this.userId]

    let timeFilter = ''
    if (sinceTs !== undefined) {
      timeFilter += ' AND clicked_at >= ?'
      binds.push(sinceTs)
    }
    if (bounds?.to !== undefined) {
      timeFilter += ' AND clicked_at < ?'
      binds.push(bounds.to)
    }

    const totalLinksRow = await this.db
      .prepare(
        `SELECT
           COUNT(*) as total,
           SUM(CASE WHEN lifecycle_state = 'active'
             AND (expires_at IS NULL OR expires_at > ?)
             AND EXISTS (SELECT 1 FROM tools_shortlinks_slugs s WHERE s.link_id = tools_shortlinks_links.id AND s.disabled_at IS NULL)
             THEN 1 ELSE 0 END) as active
         FROM tools_shortlinks_links WHERE user_id = ? AND lifecycle_state != 'archived'`,
      )
      .bind(now, this.userId)
      .first<{ total: number; active: number | null }>()

    const totalClicksRow = await this.db
      .prepare(`SELECT COUNT(*) as cnt FROM tools_shortlinks_clicks WHERE ${where}${timeFilter}`)
      .bind(...binds)
      .first<{ cnt: number }>()
    const uniqueVisitorsRow = await this.db
      .prepare(`SELECT COUNT(DISTINCT visitor_fp) as cnt FROM tools_shortlinks_clicks WHERE ${where}${timeFilter} AND visitor_fp IS NOT NULL`)
      .bind(...binds)
      .first<{ cnt: number }>()
    // Bot counts and their ratio are computed over every click in the window (including clicks the
    // bot/self filters exclude elsewhere), so the ratio always has a matching denominator.
    const botClicksRow = await this.db
      .prepare(`SELECT COUNT(*) as cnt FROM tools_shortlinks_clicks WHERE ${scope}${timeFilter} AND is_bot = 1`)
      .bind(...binds)
      .first<{ cnt: number }>()
    const allClicksRow = await this.db
      .prepare(`SELECT COUNT(*) as cnt FROM tools_shortlinks_clicks WHERE ${scope}${timeFilter}`)
      .bind(...binds)
      .first<{ cnt: number }>()

    let totalClicksPrevious = 0
    if (sinceTs !== undefined && prevSinceTs !== undefined) {
      const prevClicksRow = await this.db
        .prepare(`SELECT COUNT(*) as cnt FROM tools_shortlinks_clicks WHERE user_id = ?${this.clickScope(settings)} AND clicked_at >= ? AND clicked_at < ?`)
        .bind(this.userId, prevSinceTs, sinceTs)
        .first<{ cnt: number }>()
      totalClicksPrevious = prevClicksRow?.cnt || 0
    }

    const totalClicks = totalClicksRow?.cnt || 0
    const deltaClicks = computeDelta(totalClicks, totalClicksPrevious)

    const [timelineData, recent, topCountries, topReferrers] = await Promise.all([
      this.getTimeline(undefined, undefined, range, timeZone, bounds),
      this.listLinks({ limit: 5, sort_by: 'created_at' }),
      this.db.prepare(`SELECT country as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where}${timeFilter} AND country IS NOT NULL GROUP BY country ORDER BY count DESC LIMIT 5`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT referrer_host as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where}${timeFilter} AND referrer_host IS NOT NULL GROUP BY referrer_host ORDER BY count DESC LIMIT 5`).bind(...binds).all<{ name: string; count: number }>(),
    ])

    return {
      range,
      total_links: totalLinksRow?.total || 0,
      active_links: totalLinksRow?.active || 0,
      total_clicks: totalClicks,
      unique_visitors: uniqueVisitorsRow?.cnt || 0,
      bot_clicks: botClicksRow?.cnt || 0,
      bot_ratio: allClicksRow?.cnt ? (botClicksRow?.cnt || 0) / allClicksRow.cnt : 0,
      delta_clicks: deltaClicks,
      avg_clicks_per_day: formatAvgPerDay(totalClicks, range),
      timeline: {
        labels: timelineData.buckets.map((b) => b.label),
        values: timelineData.buckets.map((b) => b.count),
      },
      recent_links: recent.items,
      top_countries: topCountries.results ?? [],
      top_referrers: topReferrers.results ?? [],
    }
  }
}
