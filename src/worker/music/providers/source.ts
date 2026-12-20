/**
 * Choose between the official provider and the account's configured HTTP resolver.
 *
 * The priority array is authoritative: a custom-first account tries the resolver before the official
 * provider, while an official-first account only sends the resolver a request after the official
 * provider fails. A disabled resolver always leaves the official path available.
 */
import type { MusicSettings, MusicTrack } from '@shared/music/model'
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

export function createMusicSourceResolver(
  track: MusicTrack,
  settings: MusicSettings | null,
): MusicSourceResolver {
  const enabled = Boolean(settings?.customResolverEnabled && settings.customResolverUrl)
  const priority = settings?.sourcePriority ?? ['official', 'custom']
  const customAllowed = enabled && priority.includes('custom')
  const officialAllowed = priority.includes('official') || !enabled
  const customIndex = priority.indexOf('custom')
  const officialIndex = priority.indexOf('official')
  const customFirst = customAllowed && (!officialAllowed || (customIndex >= 0 && (officialIndex < 0 || customIndex < officialIndex)))
  const config: CustomResolverConfig | null = customAllowed && settings
    ? {
        url: settings.customResolverUrl,
        method: settings.customResolverMethod,
        params: settings.customResolverParams,
        responseUrlPath: settings.customResolverResponsePath,
        qualityMapping: settings.customResolverQualityMap,
      }
    : null
  return {
    officialAllowed,
    customAllowed,
    customFirst,
    cacheKey: JSON.stringify([
      enabled,
      settings?.customResolverUrl ?? '',
      settings?.customResolverMethod ?? '',
      settings?.customResolverParams ?? {},
      settings?.customResolverResponsePath ?? '',
      settings?.customResolverQualityMap ?? {},
      priority,
    ]),
    async resolveCustom(quality) {
      if (!config) return null
      return await resolveCustomSource({ track, quality, config })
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
