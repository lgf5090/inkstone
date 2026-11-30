export const BLOG_PUBLIC_STATUS_SQL = "p.status IN ('published','scheduled')"
export const BLOG_PUBLIC_LIVE_SQL = 'p.deleted_at IS NULL AND p.published_at IS NOT NULL'
export const BLOG_PUBLIC_READY_SQL = "(p.status = 'published' OR p.render_key IS NOT NULL)"
export const BLOG_PUBLIC_POST_SQL = `${BLOG_PUBLIC_STATUS_SQL} AND ${BLOG_PUBLIC_LIVE_SQL} AND ${BLOG_PUBLIC_READY_SQL}`
