import type { ShortLink } from './types'

export type LinkActivityFields = Pick<ShortLink, 'lifecycle_state' | 'expires_at' | 'slugs'>

export function isLinkExpired(link: Pick<ShortLink, 'expires_at'>, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  return link.expires_at !== null && link.expires_at <= nowSeconds
}

/** The single definition of "effectively active" for badges, row actions and stats. */
export function isLinkEffectivelyActive(
  link: LinkActivityFields,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if ((link.lifecycle_state ?? 'active') !== 'active') return false
  if (isLinkExpired(link, nowSeconds)) return false
  const slugs = link.slugs ?? []
  return slugs.some((slug) => !slug.disabled_at)
}