/**
 * The custom HTTP resolver: a user-configured endpoint that turns one track id into an audio URL.
 *
 * It is deliberately not a script host. No JavaScript is ever executed for a resolver: this module
 * only performs one guarded HTTP request and reads JSON fields through explicit dot paths.
 */
import { assertRelayableEndpoint, isBlockedTarget } from '@shared/ai-proxy-guard'
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { MusicTrack } from '@shared/music/model'
import { outbound } from '../../../lib/outbound'
import { assertMusicOutboundTarget } from '../../outbound-guard'
import { MusicProviderError, type MusicStreamSource } from '../types'

export interface CustomResolverConfig {
  url: string
  method: 'GET' | 'POST'
  params: Record<string, string>
  responseUrlPath: string
  qualityMapping: Record<string, string>
  formatPath?: string
  bitratePath?: string
  sizePath?: string
  timeoutMs?: number
}

export interface CustomResolverInput {
  track: MusicTrack
  quality: string
  config: CustomResolverConfig
  /** Exact origin (e.g. `http://192.168.1.10:8080`) explicitly allowlisted by the server env. */
  allowedInsecureOrigin?: string
}

const PLACEHOLDER = /\{(id|trackId|songId|provider|platform|quality|title|artist|album)\}/g
const RESOLVER_MIN_TIMEOUT_MS = 3_000
const RESOLVER_MAX_TIMEOUT_MS = 15_000

function normalizedOrigin(raw: string | undefined): string {
  if (!raw?.trim()) return ''
  try {
    return new URL(raw.trim()).origin
  } catch {
    return ''
  }
}

function expand(value: string, track: MusicTrack, quality: string): string {
  return value.replace(PLACEHOLDER, (_match, name: string) => {
    switch (name) {
      case 'id':
      case 'trackId':
      case 'songId': return track.providerId
      case 'provider':
      case 'platform': return track.provider
      case 'quality': return quality
      case 'title': return track.title
      case 'artist': return track.artists.map((artist) => artist.name).join(', ')
      case 'album': return track.album
      default: return ''
    }
  })
}

function expandUrlTemplate(template: string, track: MusicTrack, quality: string): string {
  return template.replace(PLACEHOLDER, (_match, name: string) => encodeURIComponent(expand(`{${name}}`, track, quality)))
}

/** Assert the endpoint URL is safe: default HTTPS:443 public, or exact allowlisted origin. */
function parseEndpoint(raw: string, allowedInsecureOrigin?: string): URL {
  const allowed = normalizedOrigin(allowedInsecureOrigin)
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new MusicProviderError(400, 'invalid_resolver', 'The custom resolver address is not a valid URL')
  }
  if (parsed.username || parsed.password) {
    throw new MusicProviderError(400, 'invalid_resolver', 'The custom resolver address must not include credentials')
  }
  if (allowed && parsed.origin === allowed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    // Exact env-allowlisted origin: private IPs and custom ports are permitted only here.
    return parsed
  }
  try {
    assertRelayableEndpoint(raw)
  } catch (error) {
    throw new MusicProviderError(
      400,
      'invalid_resolver',
      error instanceof Error ? error.message : 'The custom resolver address is not usable',
    )
  }
  if (parsed.protocol !== 'https:' || (parsed.port && parsed.port !== '443')) {
    throw new MusicProviderError(
      400,
      'invalid_resolver',
      'The custom resolver address must use HTTPS on port 443 unless its exact origin is allowlisted by the server',
    )
  }
  return parsed
}

function readPath(value: unknown, path: string): unknown {
  if (!path) return value
  let cursor: unknown = value
  for (const segment of path.split('.')) {
    if (cursor === null || cursor === undefined) return undefined
    if (typeof cursor === 'string') {
      // Support dotted paths into stringified JSON blobs only through plain object segments.
      return undefined
    }
    if (typeof cursor !== 'object') return undefined
    cursor = (cursor as Record<string, unknown>)[segment]
  }
  return cursor
}

function sourceUrlOf(payload: unknown, path: string, allowedInsecureOrigin?: string): string {
  const value = readPath(payload, path)
  if (typeof value !== 'string' || !value.trim()) {
    throw new MusicProviderError(502, 'source_unavailable', 'The custom resolver returned no audio address')
  }
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new MusicProviderError(502, 'source_unavailable', 'The custom resolver returned an invalid address')
  }
  const allowed = normalizedOrigin(allowedInsecureOrigin)
  if (url.protocol !== 'https:' && !(allowed && url.origin === allowed && url.protocol === 'http:')) {
    throw new MusicProviderError(502, 'source_unavailable', 'The custom resolver returned a non-HTTPS address')
  }
  if (!allowed || url.origin !== allowed) {
    if (isBlockedTarget(url.hostname) || (url.port && url.port !== '443')) {
      throw new MusicProviderError(502, 'source_unavailable', 'The custom resolver returned a blocked address')
    }
    assertRelayableEndpoint(value.trim())
  }
  return url.toString()
}

function formatFromUrl(url: string): string {
  const extension = new URL(url).pathname.split('.').pop()?.toLowerCase() ?? ''
  return ['mp3', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wav', 'ape'].includes(extension) ? extension : ''
}

function formatFromPayload(payload: unknown, path?: string): string {
  if (!path?.trim()) return ''
  const value = readPath(payload, path.trim())
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  const text = String(value).trim().toLowerCase().replace(/^\./, '')
  const matched = /^(flac|mp3|m4a|aac|ogg|opus|wav|ape|hi_res_flac|flac24bit|sq|lossless)$/.exec(text)
  if (!matched) return ''
  return matched[1] === 'sq' || matched[1] === 'lossless' || matched[1] === 'hi_res_flac' || matched[1] === 'flac24bit'
    ? 'flac'
    : matched[1]
}

function numericFromPayload(payload: unknown, path?: string): number | null {
  if (!path?.trim()) return null
  const value = Number(readPath(payload, path.trim()))
  return Number.isFinite(value) && value >= 0 ? value : null
}

export async function resolveCustomSource(input: CustomResolverInput): Promise<MusicStreamSource> {
  const { track, quality, config } = input
  const timeoutMs = Math.min(
    RESOLVER_MAX_TIMEOUT_MS,
    Math.max(RESOLVER_MIN_TIMEOUT_MS, Math.round(config.timeoutMs ?? MUSIC_LIMITS.resolverTimeoutMs)),
  )
  const resolverQuality = config.qualityMapping[quality] || quality
  const hasInlineId = /\{(?:id|trackId|songId)\}/.test(config.url)
  const params: Record<string, string> = {}
  for (const [key, value] of Object.entries(config.params)) {
    params[key] = expand(value, track, resolverQuality)
  }
  if (!hasInlineId && !Object.values(params).some((value) => value.includes(track.providerId))) {
    params.id ??= track.providerId
  }

  // Expand before URL serialization so braces in {id}/{provider} are substituted, not percent-encoded.
  const expandedUrl = expandUrlTemplate(config.url, track, resolverQuality)
  parseEndpoint(expandedUrl, input.allowedInsecureOrigin)
  let requestUrl = expandedUrl
  const init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string } = {
    method: config.method,
    headers: { accept: 'application/json' },
  }
  if (config.method === 'GET' && Object.keys(params).length > 0) {
    const search = new URLSearchParams(params)
    requestUrl += `${requestUrl.includes('?') ? '&' : '?'}${search.toString()}`
  } else if (config.method === 'POST') {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(params)
  }
  // Guard against template expansion changing the scheme/host away from the validated origin.
  parseEndpoint(new URL(requestUrl).origin + '/', input.allowedInsecureOrigin)

  await assertMusicOutboundTarget(requestUrl, {
    ...(input.allowedInsecureOrigin ? { allowedOrigins: input.allowedInsecureOrigin } : {}),
  })
  const response = await outbound(requestUrl, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    timeoutMs,
    maxBytes: MUSIC_LIMITS.resolverResponseBytes,
    ...(input.allowedInsecureOrigin ? { allowPrivateOrigin: input.allowedInsecureOrigin } : {}),
  })
  if (!response.ok) {
    throw new MusicProviderError(
      502,
      'source_unavailable',
      response.error || `The custom resolver answered ${response.status}`,
    )
  }

  let payload: unknown
  try {
    payload = JSON.parse(response.text)
  } catch {
    throw new MusicProviderError(502, 'source_unavailable', 'The custom resolver did not return JSON')
  }
  const url = sourceUrlOf(payload, config.responseUrlPath, input.allowedInsecureOrigin)
  return {
    url,
    expiresAt: 0,
    format: formatFromPayload(payload, config.formatPath) || formatFromUrl(url) || track.format,
    bitrate: numericFromPayload(payload, config.bitratePath),
    size: numericFromPayload(payload, config.sizePath),
    quality: resolverQuality,
    level: resolverQuality,
    gain: 0,
    peak: 0,
    freeTrial: false,
  }
}
