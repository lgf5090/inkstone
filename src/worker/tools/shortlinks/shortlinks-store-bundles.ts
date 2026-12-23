/** Bundle CRUD, membership and bundle analytics methods. */
import type { BundleAccent, BundleStats, BundleStatsPerLink, ShortLink, ShortLinkBundle, TimelineRange } from '@shared/tools/shortlinks/types'
import { ApiError } from '../../lib/errors'
import { fillBuckets, fillMissingOptions, rangeToSinceTs } from './analytics'
import { LINK_ID_CHUNK_SIZE, ogPreviewFromRow, routingRulesFromRow } from './shortlinks-store-support'
import { ShortlinksStoreAnalytics } from './shortlinks-store-analytics'
export abstract class ShortlinksStoreBundles extends ShortlinksStoreAnalytics {

  // -------------------------------------------------------------------------
  // Bundles Management
  // -------------------------------------------------------------------------

  async listBundles(): Promise<ShortLinkBundle[]> {
    const now = Math.floor(Date.now() / 1000)
    const t7d = now - 7 * 86400

    const [rows, sparkRows] = await Promise.all([
      this.db
        .prepare(
          `SELECT b.*,
             (SELECT COUNT(*) FROM tools_shortlinks_bundle_links bl WHERE bl.bundle_id = b.id AND bl.user_id = ?) as link_count,
             (SELECT COALESCE(SUM(l.total_clicks), 0) FROM tools_shortlinks_bundle_links bl
                JOIN tools_shortlinks_links l ON l.id = bl.link_id AND l.user_id = bl.user_id
                WHERE bl.bundle_id = b.id AND bl.user_id = ?) as total_clicks
           FROM tools_shortlinks_bundles b
           WHERE b.user_id = ?
           ORDER BY b.created_at DESC`,
        )
        .bind(this.userId, this.userId, this.userId)
        .all<{
          id: number
          user_id: string
          name: string
          description: string | null
          icon: string | null
          accent: BundleAccent
          created_via: string | null
          created_by: string
          created_at: number
          updated_at: number
          link_count: number
          total_clicks: number
        }>(),
      this.db
        .prepare(
          `SELECT bl.bundle_id as bundle_id, date(c.clicked_at, 'unixepoch') as label, COUNT(*) as count
           FROM tools_shortlinks_clicks c
           JOIN tools_shortlinks_bundle_links bl ON bl.link_id = c.link_id AND bl.user_id = c.user_id
           WHERE c.user_id = ? AND c.clicked_at >= ?
           GROUP BY bl.bundle_id, label`,
        )
        .bind(this.userId, t7d)
        .all<{ bundle_id: number; label: string; count: number }>(),
    ])

    const sparkByBundle = new Map<number, Map<string, number>>()
    for (const row of sparkRows.results ?? []) {
      const dataMap = sparkByBundle.get(row.bundle_id) ?? new Map<string, number>()
      dataMap.set(row.label, row.count)
      sparkByBundle.set(row.bundle_id, dataMap)
    }

    return (rows.results ?? []).map((r) => ({
      id: r.id,
      user_id: r.user_id,
      name: r.name,
      description: r.description,
      icon: r.icon,
      accent: r.accent,
      link_count: r.link_count || 0,
      total_clicks: r.total_clicks || 0,
      sparkline: fillBuckets('7d', sparkByBundle.get(r.id) ?? new Map(), now).map((b) => b.count),
      created_at: r.created_at,
      updated_at: r.updated_at,
    }))
  }

  async createBundle(data: {
    name: string
    description?: string | null
    icon?: string | null
    accent?: BundleAccent
  }): Promise<ShortLinkBundle> {
    const now = Math.floor(Date.now() / 1000)
    await this.assertBundleNameFree(data.name.trim())
    const res = await this.db
      .prepare(
        `INSERT INTO tools_shortlinks_bundles (user_id, name, description, icon, accent, archived_at, created_via, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, 'app', 'user', ?, ?)`,
      )
      .bind(
        this.userId,
        data.name.trim(),
        data.description?.trim() || null,
        data.icon?.trim() || null,
        data.accent || 'orange',
        now,
        now,
      )
      .run()
      .catch((err: Error) => {
        if (/UNIQUE constraint failed/i.test(err.message)) throw ApiError.conflict('A bundle with this name already exists')
        throw err
      })

    const id = res.meta.last_row_id as number
    return (await this.getBundleById(id))!
  }

  async getBundleById(id: number): Promise<ShortLinkBundle | null> {
    const row = await this.db
      .prepare(
        `SELECT b.*,
           (SELECT COUNT(*) FROM tools_shortlinks_bundle_links bl WHERE bl.bundle_id = b.id AND bl.user_id = ?) as link_count,
           (SELECT COUNT(*) FROM tools_shortlinks_clicks c WHERE c.link_id IN (SELECT bl.link_id FROM tools_shortlinks_bundle_links bl WHERE bl.bundle_id = b.id AND bl.user_id = ?) AND c.user_id = ?) as total_clicks
         FROM tools_shortlinks_bundles b
         WHERE b.id = ? AND b.user_id = ?`,
      )
      .bind(this.userId, this.userId, this.userId, id, this.userId)
      .first<{
        id: number
        user_id: string
        name: string
        description: string | null
        icon: string | null
        accent: BundleAccent
        created_via: string | null
        created_by: string
        created_at: number
        updated_at: number
        link_count: number
        total_clicks: number
      }>()

    if (!row) return null

    return {
      id: row.id,
      user_id: row.user_id,
      name: row.name,
      description: row.description,
      icon: row.icon,
      accent: row.accent,
      link_count: row.link_count || 0,
      total_clicks: row.total_clicks || 0,
      sparkline: [],
      created_at: row.created_at,
      updated_at: row.updated_at,
    }
  }

  async updateBundle(
    id: number,
    data: {
      name?: string
      description?: string | null
      icon?: string | null
      accent?: BundleAccent
    },
  ): Promise<ShortLinkBundle> {
    const existing = await this.getBundleById(id)
    if (!existing) {
      throw ApiError.notFound('Bundle not found')
    }

    const updates: string[] = ['updated_at = ?']
    const now = Math.floor(Date.now() / 1000)
    const binds: (string | number | null)[] = [now]

    if (data.name !== undefined) {
      updates.push('name = ?')
      binds.push(data.name.trim())
    }
    if (data.description !== undefined) {
      updates.push('description = ?')
      binds.push(data.description ? data.description.trim() : null)
    }
    if (data.icon !== undefined) {
      updates.push('icon = ?')
      binds.push(data.icon ? data.icon.trim() : null)
    }
    if (data.accent !== undefined) {
      updates.push('accent = ?')
      binds.push(data.accent)
    }

    if (data.name !== undefined) await this.assertBundleNameFree(data.name, id)

    binds.push(id, this.userId)
    const sql = `UPDATE tools_shortlinks_bundles SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`
    await this.db.prepare(sql).bind(...binds).run().catch((err: Error) => {
      if (/UNIQUE constraint failed/i.test(err.message)) throw ApiError.conflict('A bundle with this name already exists')
      throw err
    })

    return (await this.getBundleById(id))!
  }

  async assertBundleNameFree(name: string, excludeId?: number): Promise<void> {
    const row = await this.db
      .prepare('SELECT id FROM tools_shortlinks_bundles WHERE user_id = ? AND name = ? AND id != ? LIMIT 1')
      .bind(this.userId, name, excludeId ?? -1)
      .first<{ id: number }>()
    if (row) {
      throw ApiError.conflict('A bundle with this name already exists')
    }
  }

  async deleteBundle(id: number): Promise<void> {
    const row = await this.db
      .prepare('SELECT id FROM tools_shortlinks_bundles WHERE id = ? AND user_id = ?')
      .bind(id, this.userId)
      .first<{ id: number }>()
    if (!row) throw ApiError.notFound('Bundle not found')
    await this.db
      .prepare('DELETE FROM tools_shortlinks_bundles WHERE id = ? AND user_id = ?')
      .bind(id, this.userId)
      .run()
  }

  async addBundleLinks(bundleId: number, linkIds: number[]): Promise<void> {
    const bundle = await this.db
      .prepare('SELECT id FROM tools_shortlinks_bundles WHERE id = ? AND user_id = ?')
      .bind(bundleId, this.userId)
      .first<{ id: number }>()
    if (!bundle) {
      throw ApiError.notFound('Bundle not found')
    }

    const unique = [...new Set(linkIds)]
    // Ownership is proved in the same slices as the writes below: a single `IN (...)` over every ID
    // would bind one parameter per link and hit D1's ceiling once a caller sends more than a hundred.
    let owned = 0
    for (let offset = 0; offset < unique.length; offset += LINK_ID_CHUNK_SIZE) {
      const chunk = unique.slice(offset, offset + LINK_ID_CHUNK_SIZE)
      const placeholders = chunk.map(() => '?').join(', ')
      const row = await this.db
        .prepare(
          `SELECT COUNT(*) as cnt FROM tools_shortlinks_links WHERE user_id = ? AND id IN (${placeholders})`,
        )
        .bind(this.userId, ...chunk)
        .first<{ cnt: number }>()
      owned += row?.cnt ?? 0
    }
    if (owned !== unique.length) {
      throw ApiError.badRequest('One or more links were not found')
    }

    const now = Math.floor(Date.now() / 1000)
    // Four bound values per row; D1 rejects statements past roughly a hundred parameters.
    const chunkSize = 20
    for (let offset = 0; offset < unique.length; offset += chunkSize) {
      const chunk = unique.slice(offset, offset + chunkSize)
      const values = chunk.map(() => '(?, ?, ?, ?)').join(', ')
      await this.db
        .prepare(
          `INSERT OR IGNORE INTO tools_shortlinks_bundle_links (user_id, bundle_id, link_id, added_at)
           VALUES ${values}`,
        )
        .bind(...chunk.flatMap((linkId) => [this.userId, bundleId, linkId, now]))
        .run()
    }
  }

  async removeBundleLink(bundleId: number, linkId: number): Promise<void> {
    await this.db
      .prepare('DELETE FROM tools_shortlinks_bundle_links WHERE bundle_id = ? AND link_id = ? AND user_id = ?')
      .bind(bundleId, linkId, this.userId)
      .run()
  }

  async removeBundleLinks(bundleId: number, linkIds: number[]): Promise<void> {
    const bundle = await this.db
      .prepare('SELECT id FROM tools_shortlinks_bundles WHERE id = ? AND user_id = ?')
      .bind(bundleId, this.userId)
      .first<{ id: number }>()
    if (!bundle) throw ApiError.notFound('Bundle not found')
    const unique = [...new Set(linkIds)]
    for (let offset = 0; offset < unique.length; offset += LINK_ID_CHUNK_SIZE) {
      const chunk = unique.slice(offset, offset + LINK_ID_CHUNK_SIZE)
      const placeholders = chunk.map(() => '?').join(', ')
      await this.db
        .prepare(
          `DELETE FROM tools_shortlinks_bundle_links
           WHERE user_id = ? AND bundle_id = ? AND link_id IN (${placeholders})`,
        )
        .bind(this.userId, bundleId, ...chunk)
        .run()
    }
  }

  async getBundleLinks(bundleId: number): Promise<ShortLink[]> {
    const rows = await this.db
      .prepare(
        `SELECT l.*
         FROM tools_shortlinks_links l
         JOIN tools_shortlinks_bundle_links bl ON l.id = bl.link_id
         WHERE bl.bundle_id = ? AND bl.user_id = ? AND l.user_id = ?
         ORDER BY bl.added_at DESC`,
      )
      .bind(bundleId, this.userId, this.userId)
      .all<{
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
    if (linkIds.length === 0) return []

    const slugMap = await this.slugsForLinks(linkIds)
    const tagMap = await this.tagsForLinks(linkIds)

    return (rows.results ?? []).map((r) => ({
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
  }

  async getBundleAnalytics(bundleId: number, range: TimelineRange = '30d', timeZone?: string): Promise<BundleStats> {
    const bundle = await this.getBundleById(bundleId)
    if (!bundle) {
      throw ApiError.notFound('Bundle not found')
    }

    const settings = await this.getSettings()
    const links = await this.getBundleLinks(bundleId)
    const timeline = await this.getTimeline(undefined, bundleId, range, timeZone)

    let where = `user_id = ?${this.clickScope(settings)} AND link_id IN (SELECT link_id FROM tools_shortlinks_bundle_links WHERE bundle_id = ? AND user_id = ?)`
    const binds: (string | number)[] = [this.userId, bundleId, this.userId]

    const sinceTs = rangeToSinceTs(range)
    if (sinceTs !== undefined) {
      where += ' AND clicked_at >= ?'
      binds.push(sinceTs)
    }

    const [
      totalRow,
      countries,
      devices,
      osList,
      browsers,
      referrers,
      referrerHosts,
      linkModes,
      numCountriesRow,
      numReferrersRow,
      numHostsRow,
      numOsRow,
      numBrowsersRow,
    ] = await Promise.all([
      this.db.prepare(`SELECT COUNT(*) as cnt FROM tools_shortlinks_clicks WHERE ${where}`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT country as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND country IS NOT NULL GROUP BY country ORDER BY count DESC LIMIT 10`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT device_type as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND device_type IS NOT NULL GROUP BY device_type ORDER BY count DESC`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT os as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND os IS NOT NULL GROUP BY os ORDER BY count DESC LIMIT 10`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT browser as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND browser IS NOT NULL GROUP BY browser ORDER BY count DESC LIMIT 10`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT referrer as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND referrer IS NOT NULL AND referrer NOT LIKE 'android-app://%' GROUP BY referrer ORDER BY count DESC LIMIT 10`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT referrer_host as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} AND referrer_host IS NOT NULL GROUP BY referrer_host ORDER BY count DESC LIMIT 10`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT link_mode as name, COUNT(*) as count FROM tools_shortlinks_clicks WHERE ${where} GROUP BY link_mode ORDER BY count DESC`).bind(...binds).all<{ name: string; count: number }>(),
      this.db.prepare(`SELECT COUNT(DISTINCT country) as cnt FROM tools_shortlinks_clicks WHERE ${where} AND country IS NOT NULL`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT COUNT(DISTINCT referrer) as cnt FROM tools_shortlinks_clicks WHERE ${where} AND referrer IS NOT NULL AND referrer NOT LIKE 'android-app://%'`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT COUNT(DISTINCT referrer_host) as cnt FROM tools_shortlinks_clicks WHERE ${where} AND referrer_host IS NOT NULL`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT COUNT(DISTINCT os) as cnt FROM tools_shortlinks_clicks WHERE ${where} AND os IS NOT NULL`).bind(...binds).first<{ cnt: number }>(),
      this.db.prepare(`SELECT COUNT(DISTINCT browser) as cnt FROM tools_shortlinks_clicks WHERE ${where} AND browser IS NOT NULL`).bind(...binds).first<{ cnt: number }>(),
    ])

    const totalClicks = totalRow?.cnt || 0

    const linkIds = links.map((l) => l.id)
    const rangeCounts = new Map<number, number>()
    for (let offset = 0; offset < linkIds.length; offset += LINK_ID_CHUNK_SIZE) {
      const chunk = linkIds.slice(offset, offset + LINK_ID_CHUNK_SIZE)
      const placeholders = chunk.map(() => '?').join(', ')
      const counted = await this.db
        .prepare(
          `SELECT link_id, COUNT(*) as cnt FROM tools_shortlinks_clicks
           WHERE ${where} AND link_id IN (${placeholders})
           GROUP BY link_id`,
        )
        .bind(...binds, ...chunk)
        .all<{ link_id: number; cnt: number }>()
      for (const row of counted.results ?? []) rangeCounts.set(row.link_id, row.cnt)
    }

    // Per link breakdown
    const perLink: BundleStatsPerLink[] = links.map((l) => {
      const primarySlug = l.slugs.find((s) => s.is_primary)?.slug || l.slugs[0]?.slug || ''
      const clicks = rangeCounts.get(l.id) ?? 0
      const pct = totalClicks > 0 ? Math.round((clicks / totalClicks) * 100) : 0
      return {
        link_id: l.id,
        label: l.label,
        primary_slug: primarySlug,
        url: l.url,
        click_count: clicks,
        pct_of_bundle: pct,
      }
    })

    const topPerformerItem = perLink.toSorted((a, b) => b.click_count - a.click_count)[0]
    const topPerformer = topPerformerItem && topPerformerItem.click_count > 0 ? {
      slug: topPerformerItem.primary_slug,
      label: topPerformerItem.label,
      click_count: topPerformerItem.click_count,
      pct_of_bundle: topPerformerItem.pct_of_bundle,
    } : undefined

    return {
      bundle,
      link_count: links.length,
      total_clicks: totalClicks,
      clicked_links: perLink.filter((l) => l.click_count > 0).length,
      top_performer: topPerformer,
      countries_reached: numCountriesRow?.cnt || 0,
      timeline,
      countries: countries.results ?? [],
      devices: devices.results ?? [],
      operating_systems: osList.results ?? [],
      browsers: browsers.results ?? [],
      referrers: referrers.results ?? [],
      referrer_hosts: referrerHosts.results ?? [],
      link_modes: fillMissingOptions(linkModes.results ?? [], ['link', 'qr']),
      per_link: perLink,
      num_countries: numCountriesRow?.cnt || 0,
      num_referrers: numReferrersRow?.cnt || 0,
      num_referrer_hosts: numHostsRow?.cnt || 0,
      num_os: numOsRow?.cnt || 0,
      num_browsers: numBrowsersRow?.cnt || 0,
    }
  }
}
