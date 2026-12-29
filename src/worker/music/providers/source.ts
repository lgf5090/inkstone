/**
 * Choose between the official provider and the account's configured HTTP resolvers.
 *
 * The priority array is authoritative: a custom-first account tries its resolver profiles before
 * the official provider, while an official-first account sends the resolver requests only after
 * the official provider fails. Multiple profiles are tried in configured order until one answers.
 */
import type { CustomResolverProfile, MusicSettings, MusicTrack } from '@shared/music/model'
import { resolveCustomSource, type CustomResolverConfig } from './custom/resolver'
import type { MusicStreamSource } from './types'
import { logger } from '../../lib/logger'

export interface MusicSourceResolver {
  resolveCustom(quality: string): Promise<MusicStreamSource | null>
  readonly officialAllowed: boolean
  readonly customAllowed: boolean
  readonly customFirst: boolean
  readonly cacheKey: string
}

export interface ResolvedMusicSource {
  source: MusicStreamSource
  custom: boolean
}

interface NamedResolverConfig {
  name: string
  config: CustomResolverConfig
}

function paramsFromTemplate(template?: string): Record<string, string> {
  if (!template?.trim()) return {}
  try {
    const parsed = JSON.parse(template) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      logger.warn('music/providers/source', '[inkstone] Resolver paramsTemplate must be a JSON object; parameters are ignored')
      return {}
    }
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string') out[key] = value
    }
    return out
  } catch {
    logger.warn('music/providers/source', '[inkstone] Resolver paramsTemplate is not valid JSON; parameters are ignored')
    return {}
  }
}

function profileMatchesTrack(profile: CustomResolverProfile, track: MusicTrack): boolean {
  if (!profile.enabled) return false
  const platforms = profile.platforms?.length ? profile.platforms : ['all']
  return platforms.includes('all') || platforms.includes(track.provider)
}

function profileToConfig(profile: CustomResolverProfile): CustomResolverConfig {
  return {
    url: profile.urlTemplate,
    method: profile.method,
    params: paramsFromTemplate(profile.paramsTemplate),
    responseUrlPath: profile.urlPath || 'data.url',
    qualityMapping: profile.qualityMap ?? {},
    ...(profile.formatPath ? { formatPath: profile.formatPath } : {}),
    ...(profile.bitratePath ? { bitratePath: profile.bitratePath } : {}),
    ...(profile.sizePath ? { sizePath: profile.sizePath } : {}),
    ...(profile.timeoutMs ? { timeoutMs: profile.timeoutMs } : {}),
  }
}

export function createMusicSourceResolver(
  track: MusicTrack,
  settings: MusicSettings | null,
  options: { allowedInsecureOrigin?: string } = {},
): MusicSourceResolver {
  const profiles = (settings?.customResolverProfiles ?? []).filter((profile) => profileMatchesTrack(profile, track))
  const legacyEnabled = Boolean(settings?.customResolverEnabled && settings.customResolverUrl)
  const enabled = legacyEnabled || profiles.length > 0
  const priority = settings?.sourcePriority ?? ['official', 'custom']
  const customAllowed = enabled && priority.includes('custom')
  const officialAllowed = priority.includes('official') || !customAllowed
  const customIndex = priority.indexOf('custom')
  const officialIndex = priority.indexOf('official')
  const customFirst = customAllowed && (!officialAllowed || (customIndex >= 0 && (officialIndex < 0 || customIndex < officialIndex)))

  const entries: NamedResolverConfig[] = []
  if (legacyEnabled && settings) {
    entries.push({
      name: 'default-resolver',
      config: {
        url: settings.customResolverUrl,
        method: settings.customResolverMethod,
        params: settings.customResolverParams,
        responseUrlPath: settings.customResolverResponsePath,
        qualityMapping: settings.customResolverQualityMap,
      },
    })
  }
  for (const profile of profiles) {
    entries.push({ name: profile.name || profile.id, config: profileToConfig(profile) })
  }

  return {
    officialAllowed,
    customAllowed,
    customFirst,
    cacheKey: JSON.stringify([
      entries.map((entry) => entry.config),
      customFirst,
      options.allowedInsecureOrigin ?? '',
    ]),
    async resolveCustom(quality) {
      if (entries.length === 0) return null
      let lastError: unknown = null
      for (const entry of entries) {
        try {
          return await resolveCustomSource({
            track,
            quality,
            config: entry.config,
            ...(options.allowedInsecureOrigin ? { allowedInsecureOrigin: options.allowedInsecureOrigin } : {}),
          })
        } catch (error) {
          lastError = error
          logger.warn('music/providers/source', '[inkstone] Custom resolver profile failed; trying next if available:',
            entry.name, error instanceof Error ? error.message : error)
        }
      }
      throw lastError instanceof Error ? lastError : new Error('All custom music resolvers failed')
    },
  }
}

export async function resolveMusicSource(
  quality: string,
  official: () => Promise<MusicStreamSource>,
  resolver: MusicSourceResolver | null | undefined,
): Promise<ResolvedMusicSource> {
  if (!resolver) return { source: await official(), custom: false }

  if (resolver.customFirst) {
    try {
      const custom = await resolver.resolveCustom(quality)
      if (custom) return { source: custom, custom: true }
    } catch (error) {
      if (!resolver.officialAllowed) throw error
      logger.warn('music/providers/source', '[inkstone] Custom music resolver failed; using the official source:',
        error instanceof Error ? error.message : error)
    }
    return { source: await official(), custom: false }
  }

  try {
    return { source: await official(), custom: false }
  } catch (officialError) {
    if (!resolver.customAllowed) throw officialError
    try {
      const custom = await resolver.resolveCustom(quality)
      if (custom) return { source: custom, custom: true }
    } catch (customError) {
      logger.warn('music/providers/source', '[inkstone] Official music source and custom resolver both failed:',
        customError instanceof Error ? customError.message : customError)
    }
    throw officialError
  }
}
