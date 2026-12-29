/**
 * Resolves the content source a reader request should use.
 *
 * Netease keeps its existing account-cookie path; QQ, KuGou and Bilibili reuse the same encrypted
 * account cookie slot; Subsonic reads the first active Subsonic mount and decrypts its credential
 * only for the duration of the call.
 */
import type { Env } from '../../env'
import type { MusicProviderMeta } from '../../../shared/music/model'
import { decryptMusicCookie } from '../../lib/crypto'
import { MusicStore } from '../store'
import { createNeteaseProvider } from './netease/client'
import { createQqProvider } from './qq/client'
import { createKugouProvider } from './kugou/client'
import { createKuwoProvider } from './kuwo/client'
import { createMiguProvider } from './migu/client'
import { createBilibiliProvider } from './bilibili/client'
import { createSubsonicProvider } from './subsonic/client'
import { musicSourceEnabled, type MusicSourceId } from './capabilities'
import { spendProviderRead, withProviderBudgetContext } from './budget'
import { MusicProviderError, type MusicProvider } from './types'
import { logger } from '../../lib/logger'
import { decryptMusicMountToken } from '../../lib/crypto'

export interface MusicProviderOptions {
  spendBudget?: boolean
  anonymous?: boolean
  cookieCiphertext?: string | null
  source?: MusicSourceId
  mountId?: string
}

/** The Subsonic mount a stored provider id belongs to, from metadata or the `${mountId}:${item}` prefix. */
export function mountIdOfTrack(providerId: string, providerMeta?: MusicProviderMeta | null): string | undefined {
  const metaMount = (providerMeta as { mountId?: unknown } | null | undefined)?.mountId
  if (typeof metaMount === 'string' && metaMount) return metaMount
  const separator = providerId.indexOf(':')
  return separator > 0 ? providerId.slice(0, separator) : undefined
}

export async function musicProviderFor(
  env: Env,
  userId: string,
  options: MusicProviderOptions = {},
): Promise<MusicProvider> {
  const source = options.source ?? 'netease'
  if (!musicSourceEnabled(env, source)) {
    throw new MusicProviderError(403, 'source_disabled', `Music source ${source} is disabled on this deployment`)
  }
  if (source === 'subsonic') {
    const provider = await subsonicProviderFor(env, userId, options.mountId)
    return options.spendBudget === false ? provider : withProviderBudgetContext(provider, { userId, source, env })
  }

  const supportsCookie = source === 'netease' || source === 'qq' || source === 'kugou' || source === 'bilibili'
  const stored = options.anonymous || !supportsCookie
    ? null
    : options.cookieCiphertext !== undefined
      ? options.cookieCiphertext
      : await new MusicStore(env.DB, userId).getAccountCookie(source)
  let cookie: string | null = null
  if (stored) {
    try {
      cookie = await decryptMusicCookie(env, userId, stored)
    } catch (error) {
      logger.warn('music/providers/account', '[inkstone] Music account cookie could not be decrypted; reading anonymously:', error)
    }
  }
  let provider: MusicProvider
  if (source === 'qq') provider = createQqProvider(cookie)
  else if (source === 'kugou') provider = createKugouProvider(cookie)
  else if (source === 'kuwo') provider = createKuwoProvider()
  else if (source === 'migu') provider = createMiguProvider()
  else if (source === 'bilibili') provider = createBilibiliProvider(cookie)
  else return createNeteaseProvider({
    ...(cookie ? { cookie } : {}),
    ...(env.MUSIC_UPSTREAM_API ? { upstreamBaseUrl: env.MUSIC_UPSTREAM_API } : {}),
    ...(options.spendBudget === false ? {} : { beforeRequest: () => spendProviderRead(userId) }),
  })
  // Non-Netease sources issue requests through http.ts; the context attaches (userId, source) to
  // every HTTP helper call they make without changing factory signatures used in tests.
  return options.spendBudget === false ? provider : withProviderBudgetContext(provider, { userId, source, env })
}

async function subsonicProviderFor(env: Env, userId: string, mountId?: string): Promise<MusicProvider> {
  const store = new MusicStore(env.DB, userId)
  const mounts = await store.listMounts()
  const mount = mountId
    ? mounts.find((entry) => entry.id === mountId && entry.kind === 'subsonic' && entry.status === 'active')
    : mounts.find((entry) => entry.kind === 'subsonic' && entry.status === 'active')
  if (!mount) {
    throw mountId
      ? new MusicProviderError(404, 'mount_not_found', 'The Subsonic mount does not exist or is not active')
      : new MusicProviderError(409, 'mount_required', 'Connect a Subsonic mount before using this source')
  }
  const stored = await store.getMountSecret(mount.id)
  if (!stored) throw new MusicProviderError(409, 'mount_required', 'The Subsonic mount has no stored credential')
  const raw = await decryptMusicMountToken(env, mount.id, stored)
  if (!raw) throw new MusicProviderError(409, 'mount_required', 'The Subsonic credential could not be decrypted')
  let credential: { username?: string; password?: string }
  try {
    credential = JSON.parse(raw) as { username?: string; password?: string }
  } catch {
    throw new MusicProviderError(409, 'mount_required', 'The Subsonic credential is malformed')
  }
  if (!credential.username || !credential.password) {
    throw new MusicProviderError(409, 'mount_required', 'The Subsonic credential is incomplete')
  }
  return createSubsonicProvider({
    mountId: mount.id,
    baseUrl: mount.baseUrl,
    rootPath: mount.rootPath,
    username: credential.username,
    password: credential.password,
  })
}