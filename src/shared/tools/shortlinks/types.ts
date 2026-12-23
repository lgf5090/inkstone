/**
 * Shared types for Short Links manager under Tools (`tools/shortlinks`).
 */

export const MIN_SLUG_LENGTH = 3
export const MAX_SLUG_LENGTH = 128
export const DEFAULT_SLUG_LENGTH = 6
/** `RANDOM_CHARSET` in the worker's slugs.ts omits l/o/0/1, so one character has 32 values, not 62. */
export const SLUG_ALPHABET_SIZE = 32

export const TIMELINE_RANGES = ['24h', '7d', '30d', '90d', '1y', 'all'] as const
export type TimelineRange = (typeof TIMELINE_RANGES)[number]
export const DEFAULT_TIMELINE_RANGE: TimelineRange = '30d'
export const TIMELINE_RANGE_OPTIONS: ReadonlyArray<{ value: TimelineRange; labelKey: string }> =
  TIMELINE_RANGES.map((value) => ({ value, labelKey: `tools.shortlinks.detail.range_${value}` }))

export const PAGINATED_DIMENSIONS = ['countries', 'referrers', 'referrer_hosts'] as const
export type PaginatedDimension = (typeof PAGINATED_DIMENSIONS)[number]

export const BREAKDOWN_PAGE_SIZE = 10

export const MAX_TAGS_PER_LINK = 10
export const MAX_TAG_LENGTH = 24

export type BundleAccent = 'orange' | 'red' | 'green' | 'blue' | 'purple'

export type RouteDevice = 'mobile' | 'tablet' | 'desktop'

export interface RoutingRules {
  status?: 301 | 302
  devices?: Partial<Record<RouteDevice, string>>
  countries?: Record<string, string>
}

export interface OgPreview {
  title?: string
  description?: string
  image?: string
}

export interface ShortLinkSlug {
  slug: string
  link_id: number
  is_custom?: boolean
  is_primary: boolean
  click_count?: number
  created_at: number
  disabled_at?: number | null
}

export interface ShortLink {
  id: number
  user_id?: string | number
  url: string
  label: string | null
  password_protected: boolean
  created_at: number
  expires_at: number | null
  created_via?: string | null
  created_by?: string
  slugs: ShortLinkSlug[]
  /** Lifetime counter, including bot and self-referrer clicks; used to decide archive vs delete. */
  total_clicks: number
  lifecycle_state?: 'active' | 'disabled' | 'archived'
  unsafe?: boolean
  redirect_with_query?: boolean
  tags?: string[]
  routing_rules?: RoutingRules | null
  og_preview?: OgPreview | null
}

export interface ShortLinkBundle {
  id: number
  user_id?: string
  name: string
  description: string | null
  icon: string | null
  accent: BundleAccent
  link_count: number
  total_clicks: number
  sparkline: number[]
  created_at: number
  updated_at: number
}

export interface BundleStatsPerLink {
  link_id: number
  label: string | null
  primary_slug: string
  url: string
  click_count: number
  pct_of_bundle: number
}

export interface TimelineBucket {
  label: string
  count: number
}

export interface TimelineData {
  range: TimelineRange
  buckets: TimelineBucket[]
}

export interface AnalyticsBounds {
  from?: number
  to?: number
}

export interface BundleStats {
  bundle: ShortLinkBundle
  link_count: number
  total_clicks: number
  clicked_links: number
  top_performer?: { slug: string; label: string | null; click_count: number; pct_of_bundle: number }
  countries_reached: number
  timeline: TimelineData
  countries: { name: string; count: number }[]
  devices: { name: string; count: number }[]
  operating_systems: { name: string; count: number }[]
  browsers: { name: string; count: number }[]
  referrers: { name: string; count: number }[]
  referrer_hosts: { name: string; count: number }[]
  link_modes: { name: string; count: number }[]
  per_link: BundleStatsPerLink[]
  num_countries: number
  num_referrers: number
  num_referrer_hosts: number
  num_os: number
  num_browsers: number
}

export interface ClickData {
  referrer?: string | null
  referrerHost?: string | null
  country?: string | null
  region?: string | null
  city?: string | null
  deviceType?: string | null
  os?: string | null
  browser?: string | null
  language?: string | null
  linkMode?: string
  channel?: string | null
  utmSource?: string | null
  utmMedium?: string | null
  utmCampaign?: string | null
  utmTerm?: string | null
  utmContent?: string | null
  userAgent?: string | null
  isBot?: number
  isSelfReferrer?: number
  visitorFp?: string | null
}

export interface ClickStats {
  total_clicks: number
  unique_visitors: number
  bot_clicks: number
  bot_ratio: number
  avg_clicks_per_day: number | string
  countries: { name: string; count: number }[]
  referrers: { name: string; count: number }[]
  referrer_hosts: { name: string; count: number }[]
  devices: { name: string; count: number }[]
  operating_systems: { name: string; count: number }[]
  browsers: { name: string; count: number }[]
  link_modes: { name: string; count: number }[]
  channels: { name: string; count: number }[]
  slug_clicks: { slug: string; count: number }[]
  num_countries: number
  num_referrers: number
  num_referrer_hosts: number
  num_os: number
  num_browsers: number
}

export interface BreakdownPage {
  dimension: string
  items: { name: string; count: number }[]
  total: number
  offset?: number
  limit?: number
  has_more?: boolean
}

export interface HeatmapData {
  cells: { weekday: number; hour: number; count: number }[]
  max: number
}

export interface RealtimeClick {
  id: number
  slug: string
  link_id: number
  label: string | null
  clicked_at: number
  country: string | null
  device_type: string | null
  browser: string | null
  is_bot: boolean
}

export interface RealtimeFeed {
  items: RealtimeClick[]
  latest_id: number
}

export interface DashboardStats {
  range?: TimelineRange
  total_links: number
  active_links: number
  total_clicks: number
  unique_visitors: number
  bot_clicks: number
  bot_ratio: number
  delta_clicks?: number
  avg_clicks_per_day: number | string
  timeline: { labels: string[]; values: number[] }
  recent_links: ShortLink[]
  top_countries: { name: string; count: number }[]
  top_referrers: { name: string; count: number }[]
}

export interface ShortlinksSettings {
  slug_default_length: number
  default_range: TimelineRange
  filter_bots: boolean
  filter_self_referrers: boolean
  updated_at?: number
  /** Read-only server state: whether SHORTLINKS_SECRET is configured for visitor dedupe. */
  secret_configured?: boolean
}

export interface ShortlinkApiKey {
  id: number
  user_id?: string | number
  title: string
  key_prefix: string
  scope: string
  created_at: number
  last_used_at: number | null
}

export interface CreatedShortlinkApiKey extends ShortlinkApiKey {
  api_key: string
}

export interface ShortlinkBackup {
  id: string | number
  user_id?: string | number
  filename: string
  r2_key: string
  size: number
  link_count?: number
  type: 'auto' | 'manual'
  created_at: number
}
