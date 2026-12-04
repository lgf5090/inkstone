import { XGET_CATEGORIES, type XgetCategory } from '@shared/development/xget/types'

export type XgetView = 'platforms' | 'stats' | 'settings' | 'help'

export interface XgetRoute {
  view: XgetView
  category: XgetCategory
  search: string
  platform: string | null
}

export const XGET_BASE_PATH = '/development/xget'

function categoryOf(value: string | undefined): XgetCategory | null {
  return XGET_CATEGORIES.includes(value as XgetCategory)
    ? (value as XgetCategory)
    : null
}

/**
 * Read the module address. `/development/xget/stats` and `/settings` are views, every other
 * segment is a category; `q` and `platform` live in the query so a refresh keeps the screen.
 */
export function parseXgetRoute(
  pathname: string,
  search: string,
  fallbackCategory: XgetCategory = 'code',
): XgetRoute {
  const rest = pathname.startsWith(XGET_BASE_PATH)
    ? pathname.slice(XGET_BASE_PATH.length).replace(/^\/+/, '')
    : ''
  const segments = rest.split('/').filter(Boolean)
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const view: XgetView =
    segments[0] === 'stats'
      ? 'stats'
      : segments[0] === 'settings'
        ? 'settings'
        : segments[0] === 'help'
          ? 'help'
          : 'platforms'
  const category = categoryOf(segments[0]) ?? fallbackCategory
  const platform = params.get('platform')?.trim() || null
  return {
    view,
    category,
    search: params.get('q') ?? '',
    platform: platform && /^[a-z0-9-]{1,40}$/.test(platform) ? platform : null,
  }
}

export function xgetAddress(
  route: Pick<XgetRoute, 'view' | 'category'>,
  options: { search?: string; platform?: string | null } = {},
): { pathname: string; search: string } {
  const pathname =
    route.view === 'stats'
      ? `${XGET_BASE_PATH}/stats`
      : route.view === 'settings'
        ? `${XGET_BASE_PATH}/settings`
        : route.view === 'help'
          ? `${XGET_BASE_PATH}/help`
          : `${XGET_BASE_PATH}/${route.category}`
  const params = new URLSearchParams()
  if (options.search) params.set('q', options.search)
  if (options.platform) params.set('platform', options.platform)
  return { pathname, search: params.toString() }
}
