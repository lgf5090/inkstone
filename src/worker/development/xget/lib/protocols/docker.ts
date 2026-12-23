// Derived from Xget (AGPL-3.0-only) src/protocols/docker.js, via mpages functions/_lib/development/xget, with Inkstone adaptations.
import {
  XGET_PLATFORM_BY_KEY,
  xgetPathPrefix,
  xgetRegistryPlatformForAuthPath,
} from '@shared/development/xget/catalog'
import type { XgetConfig } from '../config'
import { SORTED_PLATFORMS } from '../routing/platform-index'
import { assertSafeOutboundUrl, fetchWithSafeRedirects } from '../upstream/outbound'
import { createErrorResponse } from '../utils/security'

// Token realms are third-party hosts that receive the caller's Authorization header. Each registry
// platform has an explicit allow-list so a forged WWW-Authenticate challenge cannot forward
// credentials to an arbitrary public host.
const REGISTRY_AUTH_REALM_HOSTS: Readonly<Record<string, readonly string[]>> = {
  'cr-docker': ['auth.docker.io', 'index.docker.io', 'registry-1.docker.io'],
  'cr-quay': ['quay.io'],
  'cr-gcr': ['gcr.io', 'oauth2.googleapis.com'],
  'cr-mcr': ['mcr.microsoft.com'],
  'cr-ecr': ['public.ecr.aws'],
  'cr-ghcr': ['ghcr.io'],
  'cr-gitlab': ['gitlab.com', 'registry.gitlab.com'],
  'cr-redhat': ['access.redhat.com', 'registry.redhat.io', 'sso.redhat.com'],
  'cr-oracle': ['container-registry.oracle.com', 'auth.container-registry.oracle.com'],
  'cr-cloudsmith': ['api.cloudsmith.io', 'docker.cloudsmith.io'],
  'cr-digitalocean': ['registry.digitalocean.com'],
  'cr-vmware': ['projects.registry.vmware.com'],
  'cr-k8s': ['registry.k8s.io'],
  'cr-heroku': ['registry.heroku.com'],
  'cr-suse': ['registry.suse.com'],
  'cr-opensuse': ['registry.opensuse.org'],
  'cr-gitpod': ['registry.gitpod.io'],
}

export function isAllowedRegistryRealm(platformKey: string, realm: URL): boolean {
  const hostname = realm.hostname.toLowerCase()
  const allowed = new Set(REGISTRY_AUTH_REALM_HOSTS[platformKey] ?? [])
  const platform = XGET_PLATFORM_BY_KEY[platformKey]
  if (platform) {
    try {
      allowed.add(new URL(platform.upstreamBase).hostname.toLowerCase())
    } catch {
      // Invalid catalog entries are ignored; the explicit allow-list still applies.
    }
  }
  return allowed.has(hostname)
}

export interface WwwAuthenticate {
  realm: string
  service: string
}

function logError(scope: string, error: unknown): void {
  console.warn(`[xget] ${scope}:`, error instanceof Error ? error.name : 'unknown error')
}

function parseSecureUrl(value: string, label: string): URL {
  try {
    return assertSafeOutboundUrl(value, label)
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : `${label} is not a valid URL`)
  }
}

async function fetchWithTimeout(
  url: URL,
  init: RequestInit,
  timeoutSeconds: number,
): Promise<Response> {
  return fetchWithSafeRedirects(url, { ...init, signal: AbortSignal.timeout(timeoutSeconds * 1000) })
}

export function parseAuthenticate(authenticateStr: string): WwwAuthenticate {
  const realmMatch = authenticateStr.match(/realm="([^"]+)"/)
  const serviceMatch = authenticateStr.match(/service="([^"]+)"/)

  if (!realmMatch || !serviceMatch) {
    throw new Error('invalid WWW-Authenticate header')
  }

  return { realm: realmMatch[1], service: serviceMatch[1] }
}

export async function fetchToken(
  wwwAuthenticate: WwwAuthenticate,
  scope: string,
  authorization: string,
  timeoutSeconds: number,
  platformKey: string,
): Promise<Response> {
  const url = parseSecureUrl(wwwAuthenticate.realm, 'registry token realm')
  if (!isAllowedRegistryRealm(platformKey, url)) {
    throw new Error('registry token realm is not trusted for this platform')
  }
  if (wwwAuthenticate.service.length) url.searchParams.set('service', wwwAuthenticate.service)
  if (scope) url.searchParams.set('scope', scope)

  const headers = new Headers()
  if (authorization) headers.set('Authorization', authorization)

  return await fetchWithTimeout(url, { method: 'GET', headers }, timeoutSeconds)
}

export async function readRegistryTokenResponse(response: Response): Promise<string | null> {
  let rawBody: string
  try {
    rawBody = await response.text()
  } catch (error) {
    logError('Failed to read registry token response', error)
    return null
  }

  if (!rawBody.trim()) return null

  try {
    const parsed: unknown = JSON.parse(rawBody)
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as Record<string, unknown>
    if (typeof record.token === 'string') return record.token
    if (typeof record.access_token === 'string') return record.access_token
    return null
  } catch {
    console.warn('[xget] Registry token response is not valid JSON')
    return null
  }
}

function normalizeRepoPath(platformKey: string, repoPath: string): string {
  if (platformKey === 'cr-docker' && repoPath && !repoPath.includes('/')) {
    return `library/${repoPath}`
  }
  return repoPath
}

function extractRepositoryPath(apiPath: string): string {
  const normalizedPath = apiPath.startsWith('/v2/') ? apiPath.slice(4) : apiPath.replace(/^\/+/, '')
  const pathParts = normalizedPath.split('/').filter(Boolean)

  if (pathParts.length === 0 || pathParts[0].startsWith('_')) return ''

  const suffixIndex = pathParts.findIndex((part) =>
    ['manifests', 'blobs', 'tags', 'referrers'].includes(part),
  )
  if (suffixIndex <= 0) return ''

  return pathParts.slice(0, suffixIndex).join('/')
}

export function normalizeRegistryApiPath(platformKey: string, apiPath: string): string {
  if (platformKey !== 'cr-docker' || !apiPath.startsWith('/v2/')) return apiPath
  const repoPath = extractRepositoryPath(apiPath)
  const normalizedRepoPath = normalizeRepoPath(platformKey, repoPath)
  if (!repoPath || normalizedRepoPath === repoPath) return apiPath
  return apiPath.replace(`/v2/${repoPath}`, `/v2/${normalizedRepoPath}`)
}

export function getScopeFromUrl(url: URL, effectivePath: string, platform: string): string {
  void url
  const platformPrefix = `/${xgetPathPrefix(platform)}/`

  if (effectivePath.includes('/_catalog')) return 'registry:catalog:*'

  const apiPath = normalizeRegistryApiPath(
    platform,
    effectivePath.startsWith(platformPrefix)
      ? `/${effectivePath.slice(platformPrefix.length)}`
      : effectivePath,
  )
  const repoName = extractRepositoryPath(apiPath)
  return repoName ? `repository:${repoName}:pull` : ''
}

function resolveDockerAuthTarget(
  url: URL,
  platforms: Record<string, string>,
): { platformKey: string; upstreamScope: string } {
  const scope = url.searchParams.get('scope') || ''
  const authPlatform = xgetRegistryPlatformForAuthPath(url.pathname)

  let platformKey = authPlatform ?? ''
  let repoPath = ''
  let upstreamScope = scope

  if (scope) {
    const parts = scope.split(':')
    if (parts.length >= 3 && parts[0] === 'repository') {
      const [, fullRepoPath] = parts

      if (fullRepoPath.startsWith('cr/')) {
        for (const key of SORTED_PLATFORMS) {
          if (!key.startsWith('cr-')) continue
          const prefix = xgetPathPrefix(key)
          if (fullRepoPath.startsWith(`${prefix}/`)) {
            platformKey = key
            repoPath = fullRepoPath.slice(prefix.length + 1)
            break
          }
        }
      } else {
        repoPath = fullRepoPath
      }

      repoPath = normalizeRepoPath(platformKey, repoPath)
      upstreamScope = repoPath ? `repository:${repoPath}:${parts.slice(2).join(':')}` : scope
    }
  }

  if (!platformKey || !Object.prototype.hasOwnProperty.call(platforms, platformKey)) {
    throw new Error('unsupported registry platform in scope')
  }

  return { platformKey, upstreamScope }
}

export function responseUnauthorized(platform: string, proxyBaseUrl: string): Response {
  const realmPath = platform ? `/${xgetPathPrefix(platform)}/v2/auth` : '/v2/auth'
  const headers = new Headers()
  headers.set('Content-Type', 'application/json')
  headers.set('WWW-Authenticate', `Bearer realm="${proxyBaseUrl}${realmPath}",service="Xget"`)
  return new Response(
    JSON.stringify({
      errors: [{ code: 'UNAUTHORIZED', message: 'authentication required', detail: null }],
    }),
    { status: 401, headers },
  )
}

export async function handleDockerAuth(
  request: Request,
  url: URL,
  config: Pick<XgetConfig, 'PLATFORMS' | 'TIMEOUT_SECONDS'>,
): Promise<Response> {
  let target: { platformKey: string; upstreamScope: string }
  try {
    target = resolveDockerAuthTarget(url, config.PLATFORMS)
  } catch (error) {
    logError('Failed to resolve Docker auth target', error)
    return createErrorResponse('Invalid Docker authentication request', 400)
  }

  const upstreamUrl = config.PLATFORMS[target.platformKey]
  let v2Url: URL
  try {
    v2Url = parseSecureUrl(`${upstreamUrl}/v2/`, 'registry endpoint')
  } catch (error) {
    logError('Invalid registry endpoint', error)
    return createErrorResponse('Invalid registry endpoint', 502)
  }

  let v2Response: Response
  try {
    v2Response = await fetchWithTimeout(
      v2Url,
      { method: 'GET' },
      config.TIMEOUT_SECONDS,
    )
  } catch (error) {
    logError('Registry authentication probe failed', error)
    return createErrorResponse('Registry authentication unavailable', 502)
  }

  if (v2Response.status !== 401) return v2Response

  const authenticateStr = v2Response.headers.get('WWW-Authenticate')
  if (authenticateStr === null) return v2Response

  let wwwAuthenticate: WwwAuthenticate
  try {
    wwwAuthenticate = parseAuthenticate(authenticateStr)
  } catch (error) {
    logError('Invalid registry authentication challenge', error)
    return createErrorResponse('Invalid registry authentication challenge', 502)
  }

  try {
    return await fetchToken(
      wwwAuthenticate,
      target.upstreamScope,
      request.headers.get('Authorization') || '',
      config.TIMEOUT_SECONDS,
      target.platformKey,
    )
  } catch (error) {
    logError('Registry token request failed', error)
    return createErrorResponse('Registry token request failed', 502)
  }
}
