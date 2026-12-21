/** API keys, backups, import and restore methods. */
import type { BundleAccent, OgPreview, RoutingRules, ShortLink, ShortlinkApiKey, ShortlinkBackup, ShortlinksSettings, TimelineRange } from '@shared/tools/shortlinks/types'
import { ApiError } from '../../lib/errors'
import { sha256Hex } from '../../lib/encoding'
import { getShortlinksBackupR2Key, getShortlinksExportCsvR2Key, getShortlinksExportTxtR2Key, uploadShortlinksFileToR2 } from './r2'
import { csvCell } from './shortlinks-store-support'
import { ShortlinksStoreBundles } from './shortlinks-store-bundles'
export abstract class ShortlinksStoreBackups extends ShortlinksStoreBundles {

  // -------------------------------------------------------------------------
  // API Keys
  // -------------------------------------------------------------------------

  async listApiKeys(): Promise<ShortlinkApiKey[]> {
    const rows = await this.db
      .prepare('SELECT id, user_id, title, key_prefix, scope, created_at, last_used_at FROM tools_shortlinks_api_keys WHERE user_id = ? ORDER BY created_at DESC')
      .bind(this.userId)
      .all<ShortlinkApiKey>()

    return rows.results ?? []
  }

  async createApiKey(title: string, scope = 'read,write'): Promise<{ apiKey: string; record: ShortlinkApiKey }> {
    const rawBytes = new Uint8Array(24)
    crypto.getRandomValues(rawBytes)
    const rawKey = Array.from(rawBytes, (b) => b.toString(16).padStart(2, '0')).join('')
    const apiKey = `sl_${rawKey}`
    const keyPrefix = `${apiKey.slice(0, 7)}...`
    // A 48-hex-character random key needs no password KDF; a plain digest keeps per-request lookup an
    // indexed equality match instead of a scrypt call.
    const keyHash = await sha256Hex(`inkstone-shortlinks-key:${apiKey}`)
    const now = Math.floor(Date.now() / 1000)

    const res = await this.db
      .prepare(
        `INSERT INTO tools_shortlinks_api_keys (user_id, title, key_prefix, key_hash, scope, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      )
      .bind(this.userId, title.trim(), keyPrefix, keyHash, scope, now)
      .run()

    const id = res.meta.last_row_id as number

    return {
      apiKey,
      record: {
        id,
        user_id: this.userId,
        title: title.trim(),
        key_prefix: keyPrefix,
        scope,
        created_at: now,
        last_used_at: null,
      },
    }
  }

  async resolveApiKey(rawKey: string): Promise<{ userId: string; scope: string } | null> {
    const hash = await sha256Hex(`inkstone-shortlinks-key:${rawKey}`)
    const row = await this.db
      .prepare('SELECT id, user_id, scope, last_used_at FROM tools_shortlinks_api_keys WHERE key_hash = ?')
      .bind(hash)
      .first<{ id: number; user_id: string; scope: string; last_used_at: number | null }>()
    if (!row) return null

    const now = Math.floor(Date.now() / 1000)
    if (!row.last_used_at || now - row.last_used_at > 60) {
      await this.db
        .prepare('UPDATE tools_shortlinks_api_keys SET last_used_at = ? WHERE id = ?')
        .bind(now, row.id)
        .run()
    }
    return { userId: row.user_id, scope: row.scope }
  }

  async deleteApiKey(id: number): Promise<void> {
    await this.db
      .prepare('DELETE FROM tools_shortlinks_api_keys WHERE id = ? AND user_id = ?')
      .bind(id, this.userId)
      .run()
  }

  // -------------------------------------------------------------------------
  // Backups & Export/Import
  // -------------------------------------------------------------------------

  async listBackups(r2Bucket?: R2Bucket): Promise<ShortlinkBackup[]> {
    const rows = await this.db
      .prepare('SELECT * FROM tools_shortlinks_backups WHERE user_id = ? ORDER BY created_at DESC')
      .bind(this.userId)
      .all<ShortlinkBackup>()
    const backups = rows.results ?? []
    if (!r2Bucket) return backups

    // The D1 row has no link_count column; the number lives in the file's own header, so the list
    // reads it back instead of inventing a migration for a display-only field.
    return Promise.all(
      backups.map(async (backup) => {
        try {
          const object = await r2Bucket.get(backup.r2_key)
          if (!object) return backup
          const parsed = JSON.parse(await object.text()) as { _backup_info?: { link_count?: number } }
          return { ...backup, link_count: parsed._backup_info?.link_count }
        } catch {
          return backup
        }
      }),
    )
  }

  async deleteBackup(backupId: string, r2Bucket?: R2Bucket): Promise<void> {
    const row = await this.db
      .prepare('SELECT r2_key FROM tools_shortlinks_backups WHERE user_id = ? AND id = ?')
      .bind(this.userId, backupId)
      .first<{ r2_key: string }>()
    if (!row) throw ApiError.notFound('Backup not found')
    if (r2Bucket) await r2Bucket.delete(row.r2_key).catch(() => {
      // The D1 row goes away below either way; an object that is already gone has nothing left to release.
    })
    await this.db
      .prepare('DELETE FROM tools_shortlinks_backups WHERE user_id = ? AND id = ?')
      .bind(this.userId, backupId)
      .run()
  }

  /** One backup of each kind is a lot for a self-hosted deployment; older files are pruned. */
  async pruneBackups(keep: number, r2Bucket?: R2Bucket): Promise<void> {
    const rows = await this.db
      .prepare('SELECT id, r2_key FROM tools_shortlinks_backups WHERE user_id = ? ORDER BY created_at DESC')
      .bind(this.userId)
      .all<{ id: string; r2_key: string }>()
    for (const row of (rows.results ?? []).slice(keep)) {
      if (r2Bucket) await r2Bucket.delete(row.r2_key).catch(() => {
        // The row is pruned below regardless; a refused delete only leaves the object for the next prune.
      })
      await this.db
        .prepare('DELETE FROM tools_shortlinks_backups WHERE user_id = ? AND id = ?')
        .bind(this.userId, row.id)
        .run()
    }
  }

  async passwordHashes(): Promise<Map<number, string>> {
    const rows = await this.db
      .prepare('SELECT id, password_hash FROM tools_shortlinks_links WHERE user_id = ? AND password_hash IS NOT NULL')
      .bind(this.userId)
      .all<{ id: number; password_hash: string }>()
    return new Map((rows.results ?? []).map((row) => [row.id, row.password_hash]))
  }

  async bundleMemberships(): Promise<Map<number, number[]>> {
    const rows = await this.db
      .prepare('SELECT bundle_id, link_id FROM tools_shortlinks_bundle_links WHERE user_id = ? ORDER BY added_at ASC')
      .bind(this.userId)
      .all<{ bundle_id: number; link_id: number }>()
    const map = new Map<number, number[]>()
    for (const row of rows.results ?? []) {
      const list = map.get(row.bundle_id) ?? []
      list.push(row.link_id)
      map.set(row.bundle_id, list)
    }
    return map
  }

  /** Pages through the whole account: listLinks caps one page at 100 rows. */
  async allLinksForExport(): Promise<ShortLink[]> {
    // Half the API page cap: each page can still be followed by chunked slug reads, and a 150-link
    // account exports in three passes instead of relying on one oversized statement.
    const pageSize = 50
    const all: ShortLink[] = []
    for (let offset = 0; ; offset += pageSize) {
      const page = await this.listLinks({ limit: pageSize, offset })
      all.push(...page.items)
      if (page.items.length < pageSize || all.length >= page.total) return all
    }
  }

  async createBackup(r2Bucket?: R2Bucket): Promise<ShortlinkBackup> {
    const now = Math.floor(Date.now() / 1000)
    const backupId = `backup_${now}_${crypto.randomUUID().slice(0, 8)}`
    const filename = `shortlinks_backup_${now}.json`

    const links = await this.allLinksForExport()
    const bundles = await this.listBundles()
    const settings = await this.getSettings()
    const hashes = await this.passwordHashes()
    const memberships = await this.bundleMemberships()

    const backupData = {
      _backup_info: {
        type: 'inkstone_shortlinks_backup',
        version: '2.0.0',
        created_at: now,
        link_count: links.length,
      },
      settings,
      links: links.map((link) => ({ ...link, password_hash: hashes.get(link.id) ?? null })),
      bundles: bundles.map((bundle) => ({ ...bundle, link_ids: memberships.get(bundle.id) ?? [] })),
    }

    const content = JSON.stringify(backupData, null, 2)
    const { key, size } = await uploadShortlinksFileToR2(
      r2Bucket,
      getShortlinksBackupR2Key(this.userId, backupId),
      content,
      'application/json',
    )

    await this.db
      .prepare(
        `INSERT INTO tools_shortlinks_backups (user_id, id, filename, r2_key, size, type, created_at)
         VALUES (?, ?, ?, ?, ?, 'manual', ?)`,
      )
      .bind(this.userId, backupId, filename, key, size, now)
      .run()
    await this.pruneBackups(20, r2Bucket)

    return {
      id: backupId,
      user_id: this.userId,
      filename,
      r2_key: key,
      size,
      type: 'manual',
      created_at: now,
      link_count: links.length,
    }
  }

  async exportData(
    format: 'txt' | 'csv' | 'json' | 'passwords',
    r2Bucket?: R2Bucket,
  ): Promise<{ key: string; filename: string; size: number }> {
    const now = Math.floor(Date.now() / 1000)
    const fileId = `${now}_${crypto.randomUUID().slice(0, 6)}`
    const links = await this.allLinksForExport()

    if (format === 'txt') {
      const filename = `shortlinks_${fileId}.txt`
      const lines = links.map((l) => {
        const slug = l.slugs.find((s) => s.is_primary)?.slug || l.slugs[0]?.slug || ''
        return `[${slug}] -> ${l.url}${l.label ? ` (${l.label})` : ''}`
      })
      const content = lines.join('\n')
      const key = getShortlinksExportTxtR2Key(this.userId, fileId, false)
      const { size } = await uploadShortlinksFileToR2(r2Bucket, key, content, 'text/plain; charset=utf-8')
      return { key, filename, size }
    }

    if (format === 'passwords') {
      const filename = `protected_links_${fileId}.txt`
      const protectedLinks = links.filter((l) => l.password_protected)
      const lines = protectedLinks.map((l) => {
        const slug = l.slugs.find((s) => s.is_primary)?.slug || l.slugs[0]?.slug || ''
        return `[Protected] [${slug}] -> ${l.url}${l.label ? ` (${l.label})` : ''}`
      })
      const content = lines.join('\n')
      const key = getShortlinksExportTxtR2Key(this.userId, fileId, true)
      const { size } = await uploadShortlinksFileToR2(r2Bucket, key, content, 'text/plain; charset=utf-8')
      return { key, filename, size }
    }

    if (format === 'csv') {
      const filename = `shortlinks_${fileId}.csv`
      const headers = ['id', 'primary_slug', 'url', 'label', 'password_protected', 'total_clicks', 'created_at']
      const rows = links.map((l) => {
        const slug = l.slugs.find((s) => s.is_primary)?.slug || l.slugs[0]?.slug || ''
        return [
          l.id,
          csvCell(slug),
          csvCell(l.url),
          csvCell(l.label || ''),
          l.password_protected ? 1 : 0,
          l.total_clicks,
          l.created_at,
        ].join(',')
      })
      const content = [headers.join(','), ...rows].join('\n')
      const key = getShortlinksExportCsvR2Key(this.userId, fileId)
      const { size } = await uploadShortlinksFileToR2(r2Bucket, key, content, 'text/csv; charset=utf-8')
      return { key, filename, size }
    }

    // JSON export is the round-trippable one: settings, bundles and password hashes travel with it
    // so an account can be moved and restored without losing anything but click history.
    const filename = `shortlinks_${fileId}.json`
    const hashes = await this.passwordHashes()
    const memberships = await this.bundleMemberships()
    const document = {
      _export_info: {
        type: 'inkstone_shortlinks_export',
        version: '2.0.0',
        created_at: now,
        link_count: links.length,
      },
      settings: await this.getSettings(),
      links: links.map((link) => ({ ...link, password_hash: hashes.get(link.id) ?? null })),
      bundles: (await this.listBundles()).map((bundle) => ({
        ...bundle,
        link_ids: memberships.get(bundle.id) ?? [],
      })),
    }
    const content = JSON.stringify(document, null, 2)
    const key = `tools/shortlinks/backup/${this.userId}/export_${fileId}.json`
    const { size } = await uploadShortlinksFileToR2(r2Bucket, key, content, 'application/json')
    return { key, filename, size }
  }

  async batchImportLinks(
    items: { url: string; label?: string; slug?: string }[],
  ): Promise<{
    imported: number
    failed: number
    errors: { line: number; slug?: string; url: string; reason: string }[]
  }> {
    let imported = 0
    const errors: { line: number; slug?: string; url: string; reason: string }[] = []

    for (let index = 0; index < items.length; index++) {
      const item = items[index]
      try {
        await this.createLink({
          url: item.url,
          label: item.label,
          custom_slug: item.slug,
          allow_duplicate: true,
        })
        imported++
      } catch (err) {
        errors.push({
          line: index + 1,
          slug: item.slug,
          url: item.url,
          reason: (err as Error).message,
        })
      }
    }

    return { imported, failed: errors.length, errors }
  }

  async restoreBackup(
    backupId: string,
    r2Bucket?: R2Bucket,
  ): Promise<{
    imported: number
    total: number
    protectedWithoutPassword: number
    restored: { settings: boolean; bundles: number; bundle_links: number; slugs: number }
  }> {
    const backup = await this.db
      .prepare('SELECT * FROM tools_shortlinks_backups WHERE user_id = ? AND id = ?')
      .bind(this.userId, backupId)
      .first<ShortlinkBackup>()

    if (!backup) {
      throw ApiError.notFound('Backup not found')
    }

    if (!r2Bucket) {
      throw new ApiError(503, 'storage_unavailable', 'R2 storage is not configured')
    }

    const obj = await r2Bucket.get(backup.r2_key)
    if (!obj) {
      throw ApiError.notFound('Backup file not found in storage')
    }

    const text = await obj.text()
    let parsed: {
      _backup_info?: { type?: string }
      _export_info?: { type?: string }
      settings?: Partial<ShortlinksSettings>
      links?: Array<{
        id?: number
        url: string
        label?: string | null
        expires_at?: number | null
        password_protected?: boolean
        password_hash?: string | null
        tags?: string[]
        routing_rules?: RoutingRules | null
        og_preview?: OgPreview | null
        slugs?: Array<{ slug: string; is_primary?: boolean; is_custom?: boolean; disabled_at?: number | null }>
      }>
      bundles?: Array<{
        id?: number
        name: string
        description?: string | null
        icon?: string | null
        accent?: BundleAccent
        link_ids?: number[]
      }>
    }
    try {
      parsed = JSON.parse(text)
    } catch {
      throw ApiError.badRequest('Backup file is not valid JSON')
    }
    if (!parsed._backup_info && !parsed._export_info) {
      throw ApiError.badRequest('Unrecognized backup format')
    }

    const settings = parsed.settings
    let settingsRestored = false
    if (settings && typeof settings === 'object') {
      const patch: Partial<ShortlinksSettings> = {}
      if (typeof settings.slug_default_length === 'number') patch.slug_default_length = settings.slug_default_length
      if (typeof settings.default_range === 'string') patch.default_range = settings.default_range as TimelineRange
      if (typeof settings.filter_bots === 'boolean') patch.filter_bots = settings.filter_bots
      if (typeof settings.filter_self_referrers === 'boolean') patch.filter_self_referrers = settings.filter_self_referrers
      if (Object.keys(patch).length > 0) {
        await this.updateSettings(patch)
        settingsRestored = true
      }
    }

    const bundles = Array.isArray(parsed.bundles) ? parsed.bundles : []
    const linkList = Array.isArray(parsed.links) ? parsed.links : []
    const bundleMap = new Map<number, number>()
    let bundlesRestored = 0
    for (const bundle of bundles) {
      if (!bundle?.name) continue
      const existing = await this.db
        .prepare('SELECT id FROM tools_shortlinks_bundles WHERE user_id = ? AND name = ?')
        .bind(this.userId, bundle.name)
        .first<{ id: number }>()
      let bundleId = existing?.id
      if (!bundleId) {
        const created = await this.createBundle({
          name: bundle.name,
          description: bundle.description ?? null,
          icon: bundle.icon ?? null,
          accent: bundle.accent,
        })
        bundleId = created.id
        bundlesRestored++
      }
      if (typeof bundle.id === 'number') bundleMap.set(bundle.id, bundleId)
    }

    const linkMap = new Map<number, number>()
    let imported = 0
    let protectedWithoutPassword = 0
    let slugsRestored = 0
    for (const link of linkList) {
      if (!link || typeof link.url !== 'string') continue
      const slugs = Array.isArray(link.slugs) ? link.slugs : []
      const primary = slugs.find((slug) => slug.is_primary)?.slug ?? slugs[0]?.slug
      try {
        const created = await this.createLink({
          url: link.url,
          label: link.label ?? undefined,
          custom_slug: primary,
          expires_at: link.expires_at ?? null,
          allow_duplicate: true,
          tags: Array.isArray(link.tags) ? link.tags : undefined,
          routing_rules: link.routing_rules ?? null,
          og_preview: link.og_preview ?? null,
        })
        if (typeof link.id === 'number') linkMap.set(link.id, created.id)
        imported++
        slugsRestored++

        const now = Math.floor(Date.now() / 1000)
        for (const slug of slugs) {
          if (!slug?.slug || slug.slug === primary) continue
          const res = await this.db
            .prepare(
              `INSERT OR IGNORE INTO tools_shortlinks_slugs
                 (slug, user_id, link_id, is_custom, is_primary, created_at, disabled_at)
               VALUES (?, ?, ?, ?, 0, ?, ?)`,
            )
            .bind(slug.slug, this.userId, created.id, slug.is_custom ? 1 : 0, now, slug.disabled_at ?? null)
            .run()
          slugsRestored += res.meta.changes ?? 0
        }

        if (typeof link.password_hash === 'string' && link.password_hash) {
          await this.db
            .prepare('UPDATE tools_shortlinks_links SET password_hash = ?, is_password_protected = 1 WHERE id = ? AND user_id = ?')
            .bind(link.password_hash, created.id, this.userId)
            .run()
        } else if (link.password_protected) {
          protectedWithoutPassword++
        }
      } catch {
        // A slug that is still live on this account cannot be restored; the rest of the backup still lands.
      }
    }

    let bundleLinksRestored = 0
    for (const bundle of bundles) {
      const bundleId = typeof bundle.id === 'number' ? bundleMap.get(bundle.id) : undefined
      if (!bundleId) continue
      const ids = Array.isArray(bundle.link_ids) ? bundle.link_ids : []
      const now = Math.floor(Date.now() / 1000)
      for (const oldLinkId of ids) {
        const newLinkId = linkMap.get(oldLinkId)
        if (!newLinkId) continue
        const res = await this.db
          .prepare('INSERT OR IGNORE INTO tools_shortlinks_bundle_links (user_id, bundle_id, link_id, added_at) VALUES (?, ?, ?, ?)')
          .bind(this.userId, bundleId, newLinkId, now)
          .run()
        bundleLinksRestored += res.meta.changes ?? 0
      }
    }

    return {
      imported,
      total: linkList.length,
      protectedWithoutPassword,
      restored: {
        settings: settingsRestored,
        bundles: bundlesRestored,
        bundle_links: bundleLinksRestored,
        slugs: slugsRestored,
      },
    }
  }
}
