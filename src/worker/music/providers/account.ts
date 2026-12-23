/**
 * Resolves the content source a reader request should use.
 *
 * Netease keeps its existing account-cookie path; QQ, KuGou and Bilibili reuse the same encrypted
 * account cookie slot; Subsonic reads the first active Subsonic mount and decrypts its credential
 * only for the duration of the call.
 */
import type { Env } from '../../env'
import { decryptMusicCookie } from '../../lib/crypto'
import { MusicStore } from '../store'
import { createNeteaseProvider } from './netease/client'
import { createQqProvider } from './qq/client'
import { createKugouProvider } from './kugou/client'
import { createBilibiliProvider } from './bilibili/client'
import { createSubsonicProvider } from './subsonic/client'
import { musicSourceEnabled, type MusicSourceId } from './capabilities'
import { spendProviderRead } from './budget'
import { MusicProviderError, type MusicProvider } from './types'
import { logger } from '../../lib/logger'
import { decryptMusicMountToken } from '../../lib/crypto'

export interface MusicProviderOptions {
  spendBudget?: boolean
  anonymous?: boolean
  cookieCiphertext?: string | null
  source?: MusicSourceId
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
  if (source === 'subsonic') return await subsonicProviderFor(env, userId)

  const stored = options.anonymous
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
  if (source === 'qq') return createQqProvider(cookie)
  if (source === 'kugou') return createKugouProvider(cookie)
  if (source === 'bilibili') return createBilibiliProvider(cookie)
  return createNeteaseProvider({
    ...(cookie ? { cookie } : {}),
    ...(env.MUSIC_UPSTREAM_API ? { upstreamBaseUrl: env.MUSIC_UPSTREAM_API } : {}),
    ...(options.spendBudget === false ? {} : { beforeRequest: () => spendProviderRead(userId) }),
  })
}

async function subsonicProviderFor(env: Env, userId: string): Promise<MusicProvider> {
  const store = new MusicStore(env.DB, userId)
  const mounts = await store.listMounts()
  const mount = mounts.find((entry) => entry.kind === 'subsonic' && entry.status === 'active')
  if (!mount) throw new MusicProviderError(409, 'mount_required', 'Connect a Subsonic mount before using this source')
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