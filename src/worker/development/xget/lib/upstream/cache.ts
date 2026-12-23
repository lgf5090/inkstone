// Derived from Xget (AGPL-3.0-only) src/upstream/cache.js, via mpages functions/_lib/development/xget, with Inkstone adaptations.
import type { PerformanceMonitor } from '../utils/performance'
import type { RequestTraits } from '../utils/validation'

export interface Cache {
  match(request: Request): Promise<Response | undefined>
  put(request: Request, response: Response): Promise<void>
}

export function getDefaultCache(): Cache | null {
  const storage = (globalThis as unknown as { caches?: { default?: Cache } }).caches
  return storage?.default ?? null
}

// The same predicate answers two questions: whether to read the cache, and whether the response
// about to be built may be labelled MISS instead of BYPASS.
export function isCacheReadEligible({
  cache,
  cachePolicy,
  canUseCache,
  hasSensitiveHeaders,
  request,
  requestContext,
}: {
  cache: Cache | null
  cachePolicy?: { allowCacheApi: boolean }
  canUseCache: boolean
  hasSensitiveHeaders: boolean
  request: Request
  requestContext: RequestTraits
}): boolean {
  const { isAI, isDocker, isGit, isGitLFS, isHF } = requestContext

  if (
    !cache ||
    (cachePolicy && !cachePolicy.allowCacheApi) ||
    !canUseCache ||
    isGit ||
    isGitLFS ||
    isDocker ||
    isAI ||
    isHF ||
    hasSensitiveHeaders
  ) {
    return false
  }

  // Cache API stores whole responses, not byte ranges. Answering a Range request from a cached
  // 200 would send the full file to a client that asked for a slice, so let the upstream serve it.
  return request.headers.get('Range') === null
}

export async function tryReadCachedResponse({
  cache,
  cacheTargetUrl,
  cachePolicy,
  canUseCache,
  hasSensitiveHeaders,
  monitor,
  request,
  requestContext,
}: {
  cache: Cache | null
  cacheTargetUrl: string
  cachePolicy?: { allowCacheApi: boolean }
  canUseCache: boolean
  hasSensitiveHeaders: boolean
  monitor: PerformanceMonitor
  request: Request
  requestContext: RequestTraits
}): Promise<Response | null> {
  if (
    !cache ||
    !isCacheReadEligible({
      cache,
      cachePolicy,
      canUseCache,
      hasSensitiveHeaders,
      request,
      requestContext,
    })
  ) {
    return null
  }

  try {
    const cacheKey = new Request(cacheTargetUrl, { method: 'GET' })
    const cachedResponse = await cache.match(cacheKey)
    if (cachedResponse) {
      monitor.mark('cache_hit')
      if (request.method === 'HEAD') {
        void cachedResponse.body?.cancel().catch(() => undefined)
        return new Response(null, {
          status: cachedResponse.status,
          statusText: cachedResponse.statusText,
          headers: new Headers(cachedResponse.headers),
        })
      }
      return cachedResponse
    }

  } catch (error) {
    console.warn(
      '[xget] Cache API read failed:',
      error instanceof Error ? error.name : 'unknown error',
    )
  }

  return null
}
