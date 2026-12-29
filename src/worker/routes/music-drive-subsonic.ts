/**
 * Subsonic mount management routes mounted at /api/music/drive/subsonic.
 *
 * Credentials are sealed as the JSON string itself with encryptMusicMountSecret under the owning
 * user id. Routes only ever return MusicMount rows (hasSecret, never ciphertext or plaintext).
 */
import { Hono } from 'hono'
import { isBlockedTarget } from '@shared/ai-proxy-guard'
import type { MusicMount } from '@shared/music/model'
import type { AppBindings, Env } from '../env'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { readJson } from '../lib/request'
import { createMinuteBudget } from '../lib/rate-limit'
import { spendCrossIsolateBudget } from '../lib/cross-isolate-limiter'
import { decryptMusicMountSecret, decryptMusicMountToken, encryptMusicMountSecret } from '../lib/crypto'
import { logger } from '../lib/logger'
import { MusicStore } from '../music/store'
import { normalizeAlistRoot } from '../music/cloud/alist'
import { assertMusicOutboundTarget } from '../music/outbound-guard'
import { MusicProviderError } from '../music/providers/types'
import { parseSubsonicCredential, pingSubsonic } from '../music/providers/subsonic/client'
import { MOUNT_BODY_LIMIT } from './music-drive-shared'

const MAX_NAME = 120
const MAX_USERNAME = 120
const MAX_PASSWORD = 4 * 1024
const MAX_URL = 2_048
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/
const SUBSONIC_TEST_LIMIT = 20
const SUBSONIC_TEST_MESSAGE = 'Too many Subsonic connection tests. Try again in a minute.'
const subsonicTestBudget = createMinuteBudget(SUBSONIC_TEST_LIMIT, SUBSONIC_TEST_MESSAGE)

export const musicDriveSubsonicRoutes = new Hono<AppBindings>()

function subsonicMountNotFound(): ApiError {
  return ApiError.notFound('That Subsonic mount does not exist.')
}

function subsonicName(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('Mount name must be text.')
  const trimmed = value.trim()
  if (!trimmed) throw ApiError.badRequest('Mount name is required.')
  if (trimmed.length > MAX_NAME || CONTROL_CHARS.test(trimmed)) {
    throw ApiError.badRequest('That mount name is not valid.')
  }
  return trimmed
}

function normalizeSubsonicBaseUrl(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('Subsonic address must be text.')
  const raw = value.trim()
  if (!raw || raw.length > MAX_URL || CONTROL_CHARS.test(raw)) {
    throw ApiError.badRequest('That Subsonic address is not valid.')
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw ApiError.badRequest('The Subsonic address is not a valid URL.')
  }
  if (url.username || url.password) throw ApiError.badRequest('The Subsonic address may not carry credentials.')
  if (url.search || url.hash) throw ApiError.badRequest('The Subsonic address may not carry a query or fragment.')
  const hostname = url.hostname.toLowerCase().replace(/\.+$/, '')
  if (isBlockedTarget(hostname)) {
    throw ApiError.badRequest('The Subsonic address must be a public host, not this machine or a private network.')
  }
  if (url.protocol !== 'https:') throw ApiError.badRequest('The Subsonic address must use HTTPS.')
  return url.toString().replace(/\/+$/, '')
}

async function assertSubsonicBaseUrlSafe(baseUrl: string): Promise<void> {
  try {
    await assertMusicOutboundTarget(baseUrl)
  } catch {
    throw ApiError.badRequest('The Subsonic address is not publicly reachable.')
  }
}

function subsonicRootPath(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('Root path must be text.')
  return normalizeAlistRoot(value)
}

function subsonicUsername(value: unknown, required: boolean): string | undefined {
  if (value === undefined) {
    if (required) throw ApiError.badRequest('The Subsonic username is required.')
    return undefined
  }
  if (typeof value !== 'string') throw ApiError.badRequest('Subsonic username must be text.')
  const username = value.trim()
  if (!username || username.length > MAX_USERNAME || CONTROL_CHARS.test(username)) {
    throw ApiError.badRequest('That Subsonic username is not valid.')
  }
  return username
}

function subsonicPassword(value: unknown, required: boolean): string | undefined {
  if (value === undefined || (!required && value === '')) {
    if (required) throw ApiError.badRequest('The Subsonic password is required.')
    return undefined
  }
  if (typeof value !== 'string' || !value || value.length > MAX_PASSWORD) {
    throw ApiError.badRequest('That Subsonic password is not valid.')
  }
  return value
}

async function loadSubsonicMount(store: MusicStore, id: string): Promise<MusicMount> {
  const mount = await store.getMount(id)
  if (!mount || mount.kind !== 'subsonic') throw subsonicMountNotFound()
  return mount
}

async function readSubsonicCredentials(
  env: Env,
  userId: string,
  store: MusicStore,
  mountId: string,
): Promise<{ username: string; password: string }> {
  const stored = await store.getMountSecret(mountId)
  if (!stored) throw new ApiError(409, 'music_mount_required', 'The Subsonic mount has no stored credential.')
  const raw = (await decryptMusicMountToken(env, mountId, stored))
    ?? (await decryptMusicMountSecret(env, userId, stored))
  if (!raw) throw new ApiError(409, 'music_mount_required', 'The Subsonic credential could not be read.')
  try {
    return parseSubsonicCredential(raw)
  } catch (error) {
    if (error instanceof MusicProviderError) throw new ApiError(409, 'music_mount_required', error.message)
    throw error
  }
}

musicDriveSubsonicRoutes.get('/', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const mounts = (await store.listMounts()).filter((mount) => mount.kind === 'subsonic')
  return c.json({ mounts })
})

musicDriveSubsonicRoutes.post('/', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, MOUNT_BODY_LIMIT)
  const baseUrl = normalizeSubsonicBaseUrl(body.baseUrl)
  await assertSubsonicBaseUrlSafe(baseUrl)
  const name = body.name === undefined ? new URL(baseUrl).hostname : subsonicName(body.name)
  const rootPath = body.rootPath === undefined ? '/' : subsonicRootPath(body.rootPath)
  const username = subsonicUsername(body.username, true)!
  const password = subsonicPassword(body.password, true)!
  const userId = c.get('userId')
  const store = new MusicStore(c.env.DB, userId)
  const id = newId()
  // Like Alist creation, persist validated settings first; POST /:id/test verifies them against the server.
  const mount = await store.createMount({
    kind: 'subsonic',
    name,
    baseUrl,
    rootPath,
    secret: await encryptMusicMountSecret(c.env, userId, JSON.stringify({ username, password })),
    status: 'active',
  }, id)
  return c.json({ mount }, 201)
})

musicDriveSubsonicRoutes.patch('/:id', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, MOUNT_BODY_LIMIT)
  const userId = c.get('userId')
  const store = new MusicStore(c.env.DB, userId)
  const id = c.req.param('id')
  await loadSubsonicMount(store, id)

  const baseUrl = body.baseUrl === undefined ? undefined : normalizeSubsonicBaseUrl(body.baseUrl)
  if (baseUrl !== undefined) await assertSubsonicBaseUrlSafe(baseUrl)
  const nextUsername = subsonicUsername(body.username, false)
  const nextPassword = subsonicPassword(body.password, false)
  let secret: string | undefined
  if (nextUsername !== undefined || nextPassword !== undefined) {
    const current = await readSubsonicCredentials(c.env, userId, store, id)
    secret = await encryptMusicMountSecret(c.env, userId, JSON.stringify({
      username: nextUsername ?? current.username,
      password: nextPassword ?? current.password,
    }))
  }

  const mount = await store.updateMount(id, {
    ...(body.name === undefined ? {} : { name: subsonicName(body.name) }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(body.rootPath === undefined ? {} : { rootPath: subsonicRootPath(body.rootPath) }),
    ...(secret === undefined ? {} : { secret }),
  })
  if (!mount) throw subsonicMountNotFound()
  return c.json({ mount })
})

musicDriveSubsonicRoutes.delete('/:id', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const id = c.req.param('id')
  await loadSubsonicMount(store, id)
  if (!(await store.deleteMount(id))) throw subsonicMountNotFound()
  return c.json({ removed: true })
})

musicDriveSubsonicRoutes.post('/:id/test', async (c) => {
  const userId = c.get('userId')
  subsonicTestBudget(userId)
  await spendCrossIsolateBudget(c.env, `music:subsonic-test:${userId}`, SUBSONIC_TEST_LIMIT, SUBSONIC_TEST_MESSAGE)
  const store = new MusicStore(c.env.DB, userId)
  const mount = await loadSubsonicMount(store, c.req.param('id'))

  try {
    const credential = await readSubsonicCredentials(c.env, userId, store, mount.id)
    await pingSubsonic({
      mountId: mount.id,
      baseUrl: mount.baseUrl,
      rootPath: mount.rootPath,
      username: credential.username,
      password: credential.password,
    })
    const updated = await store.updateMount(mount.id, { status: 'active' })
    return c.json({ ok: true, mount: updated })
  } catch (error) {
    // Best-effort status marker: a failed status write must not mask the original connection failure.
    await store.updateMount(mount.id, { status: 'error' }).catch((statusError: unknown) => {
      logger.warn('routes/music-drive-subsonic', '[inkstone] Subsonic mount status update failed:', statusError)
    })
    if (error instanceof ApiError) throw error
    throw new ApiError(502, 'music_subsonic_test_failed', 'The Subsonic connection test failed. Check the address and credentials.')
  }
})
