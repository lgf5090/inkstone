/** Shared D1 state and domain contracts for ShortlinksStore. */
import type { AnalyticsBounds, BreakdownPage, BundleAccent, BundleStats, ClickData, ClickStats, DashboardStats, OgPreview, RealtimeFeed, RoutingRules, ShortLink, ShortLinkBundle, ShortLinkSlug, ShortlinkApiKey, ShortlinkBackup, ShortlinksSettings, TimelineData, TimelineRange } from '@shared/tools/shortlinks/types'
export abstract class ShortlinksStoreBase {

  constructor(
    protected readonly db: D1Database,
    protected readonly userId: string,
  ) {}
  abstract getSettings(): Promise<ShortlinksSettings>;
  abstract updateSettings(settings: Partial<ShortlinksSettings>): Promise<ShortlinksSettings>;
  abstract passwordGateState(bucket: string, now: number): Promise<{ blocked: boolean; retryAfter: number }>;
  abstract recordPasswordFailure(bucket: string, now: number): Promise<void>;
  abstract consumeRateLimit(bucket: string, limit: number, windowSeconds: number, now: number): Promise<{ allowed: boolean; retryAfter: number }>;
  abstract clearPasswordFailures(bucket: string): Promise<void>;
  abstract upgradePasswordHash(linkId: number, password: string): Promise<string>;
  abstract createLink(params: {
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
  }): Promise<ShortLink>;
  abstract fillMissingLabel(linkId: number): Promise<void>;
  abstract findLinkIdBySlug(slug: string): Promise<number | null>;
  abstract getLinkById(id: number): Promise<ShortLink | null>;
  abstract slugsForLinks(linkIds: number[]): Promise<Map<number, ShortLinkSlug[]>>;
  abstract tagsForLinks(linkIds: number[]): Promise<Map<number, string[]>>;
  abstract setLinkTags(linkId: number, tags: string[]): Promise<void>;
  abstract listLinks(params: {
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
  }): Promise<{ items: ShortLink[]; links: ShortLink[]; total: number }>;
  abstract updateLink(id: number, data: {
      url?: string
      label?: string | null
      password?: string | null
      expires_at?: number | null
      unsafe?: boolean
      redirect_with_query?: boolean
      tags?: string[]
      routing_rules?: RoutingRules | null
      og_preview?: OgPreview | null
    }): Promise<ShortLink>;
  abstract deleteLink(id: number): Promise<void>;
  abstract setLinkLifecycle(id: number, state: 'active' | 'disabled' | 'archived'): Promise<void>;
  abstract archiveLink(id: number): Promise<void>;
  abstract addSlug(linkId: number, rawSlug: string): Promise<ShortLinkSlug>;
  abstract setPrimarySlug(linkId: number, slug: string): Promise<void>;
  abstract disableSlug(linkId: number, slug: string): Promise<void>;
  abstract enableSlug(linkId: number, slug: string): Promise<void>;
  abstract deleteSlug(linkId: number, slug: string): Promise<void>;
  abstract findSlugForRedirect(slug: string): Promise<{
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
  } | null>;
  abstract recordClick(slug: string, linkId: number, targetUserId: string, click: ClickData): Promise<void>;
  abstract clickScope(settings: ShortlinksSettings): string;
  abstract getLinkAnalytics(linkId: number, range?: TimelineRange, bounds?: AnalyticsBounds): Promise<ClickStats>;
  abstract getTimeline(linkId?: number, bundleId?: number, range?: TimelineRange, timeZone?: string, bounds?: AnalyticsBounds): Promise<TimelineData>;
  abstract getBreakdownPage(params: {
    linkId?: number
    bundleId?: number
    dimension: string
    range?: TimelineRange
    offset?: number
    limit?: number
    search?: string
  }): Promise<BreakdownPage>;
  abstract getHeatmap(linkId?: number, bundleId?: number, range?: TimelineRange, timeZone?: string): Promise<{ cells: { weekday: number; hour: number; count: number }[]; max: number }>;
  abstract backfillStatsRollups(): Promise<{ days: number; clicks: number; breakdown_rows: number }>;
  abstract listRealtimeClicks(afterId?: number, limit?: number): Promise<RealtimeFeed>;
  abstract getDashboardStats(range?: TimelineRange, timeZone?: string): Promise<DashboardStats>;
  abstract listBundles(): Promise<ShortLinkBundle[]>;
  abstract createBundle(data: {
    name: string
    description?: string | null
    icon?: string | null
    accent?: BundleAccent
  }): Promise<ShortLinkBundle>;
  abstract getBundleById(id: number): Promise<ShortLinkBundle | null>;
  abstract updateBundle(id: number, data: {
      name?: string
      description?: string | null
      icon?: string | null
      accent?: BundleAccent
    }): Promise<ShortLinkBundle>;
  abstract assertBundleNameFree(name: string, excludeId?: number): Promise<void>;
  abstract deleteBundle(id: number): Promise<void>;
  abstract addBundleLinks(bundleId: number, linkIds: number[]): Promise<void>;
  abstract removeBundleLink(bundleId: number, linkId: number): Promise<void>;
  abstract getBundleLinks(bundleId: number): Promise<ShortLink[]>;
  abstract getBundleAnalytics(bundleId: number, range?: TimelineRange, timeZone?: string): Promise<BundleStats>;
  abstract listApiKeys(): Promise<ShortlinkApiKey[]>;
  abstract createApiKey(title: string, scope?: string): Promise<{ apiKey: string; record: ShortlinkApiKey }>;
  abstract resolveApiKey(rawKey: string): Promise<{ userId: string; scope: string } | null>;
  abstract deleteApiKey(id: number): Promise<void>;
  abstract listBackups(r2Bucket?: R2Bucket): Promise<ShortlinkBackup[]>;
  abstract deleteBackup(backupId: string, r2Bucket?: R2Bucket): Promise<void>;
  abstract pruneBackups(keep: number, r2Bucket?: R2Bucket): Promise<void>;
  abstract passwordHashes(): Promise<Map<number, string>>;
  abstract bundleMemberships(): Promise<Map<number, number[]>>;
  abstract allLinksForExport(): Promise<ShortLink[]>;
  abstract createBackup(r2Bucket?: R2Bucket): Promise<ShortlinkBackup>;
  abstract exportData(format: 'txt' | 'csv' | 'json' | 'passwords', r2Bucket?: R2Bucket): Promise<{ key: string; filename: string; size: number }>;
  abstract batchImportLinks(items: { url: string; label?: string; slug?: string }[]): Promise<{
    imported: number
    failed: number
    errors: { line: number; slug?: string; url: string; reason: string }[]
  }>;
  abstract restoreBackup(backupId: string, r2Bucket?: R2Bucket): Promise<{
    imported: number
    total: number
    protectedWithoutPassword: number
    restored: { settings: boolean; bundles: number; bundle_links: number; slugs: number }
  }>;
}
