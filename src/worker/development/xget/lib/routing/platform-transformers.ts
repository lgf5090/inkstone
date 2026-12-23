// Derived from Xget (AGPL-3.0-only) src/routing/platform-transformers.js, via mpages functions/_lib/development/xget, with Inkstone adaptations.
import { applyXgetPathTransform } from '@shared/development/xget/path-transforms'
import { XGET_PLATFORM_KEYS } from '@shared/development/xget/catalog'
import { getPlatformPathPrefix } from './platform-index'

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const PLATFORM_PREFIX_MATCHERS = new Map(
  XGET_PLATFORM_KEYS.map((key) => {
    const prefix = getPlatformPathPrefix(key)
    return [key, { bare: prefix.slice(0, -1), pattern: new RegExp(`^${escapeRegex(prefix)}`) }] as const
  }),
)

export function transformPath(path: string, platformKey: string): string {
  const matcher = PLATFORM_PREFIX_MATCHERS.get(platformKey)
  if (!matcher) return path
  const transformedPath =
    path === matcher.bare ? '/' : path.replace(matcher.pattern, '/')
  return applyXgetPathTransform(transformedPath, platformKey)
}
