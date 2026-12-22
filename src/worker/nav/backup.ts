import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { exportBookmarkHtml } from '@shared/nav/bookmark'
import { decryptNavSecret, encryptNavSecret } from '../lib/crypto'
import { NavBackupConfigSchema, NavBackupSchema, NavWebdavRequestSchema } from '@shared/nav/validation'
import { NAV_LIMITS, type NavBackup } from '@shared/nav/model'
import type { WebdavConfig } from '@shared/types'
import { parseBackupEndpoint, webdavTest, friendlyError } from '../backup'
import { readBytesWithinLimit } from '../lib/request'
import { NavStore } from './store'
import { hiddenCategories } from './selectors'
import { parseUnlockTokens, resolveUnlockedCategoryIds } from './access'
import { withNavWriteLease, withNavWriteLeaseForUser } from './lease'
import {
  buildBackup,
  listNavBackups,
  navBackupStatus,
  performNavBackup,
  restoreNavBackup,
  restoreBackupIcons,
  validateNavBackupFilename,
} from './backup-service'

export const navBackupRoutes = new Hono<AppBindings>()
navBackupRoutes.use('*', requireAuth)
navBackupRoutes.use('/webdav/secret', async (c, next) => {
  c.header('Deprecation', 'true')
  c.header('Sunset', 'Mon, 31 May 2027 00:00:00 GMT')
  c.header('Link', '</api/nav/webdav/config>; rel="successor-version"')
  await next()
})
navBackupRoutes.use('/webdav/config', withNavWriteLease)
navBackupRoutes.use('/webdav/secret', withNavWriteLease)
navBackupRoutes.use('/webdav/forget', withNavWriteLease)

function userId(c: Context<AppBindings>): string {
  const id = c.get('userId') ?? c.get('user')?.id
  if (!id) throw ApiError.unauthenticated()
  return id
}

async function assertAllCategoriesUnlocked(c: Context<AppBindings>): Promise<void> {
  const user = userId(c)
  const nav = new NavStore(c.env.DB, user)
  const unlocked = await resolveUnlockedCategoryIds(c.env.DB, user, parseUnlockTokens(c.req.header('x-nav-unlocks')))
  if (hiddenCategories(await nav.categories(), unlocked).size) {
    throw new ApiError(403, 'nav_locked_categories', 'Unlock every protected category before backing up or restoring navigation data')
  }
}

interface RequestConfig {
  url?: string
  username?: string
  password?: string
  timestamped?: boolean
  filename?: string
}

async function resolveConfig(c: Context<AppBindings>, raw: RequestConfig | null): Promise<{ config: WebdavConfig; password: string }> {
  const nav = new NavStore(c.env.DB, userId(c))
  const stored = await nav.webdavConfig()
  const url = (raw?.url ?? stored.url).trim()
  const username = (raw?.username ?? stored.username).trim()
  if (!url || !username) throw ApiError.badRequest('WebDAV url and username are required')
  let config: WebdavConfig
  try {
    const parsed = parseBackupEndpoint(url, 'WebDAV URL')
    config = { url: parsed.toString(), username, prefix: '', mode: 'archive' }
  } catch (error) {
    throw ApiError.badRequest(error instanceof Error ? error.message : 'Invalid WebDAV URL')
  }
  const storedSecret = await nav.webdavSecret()
  const password = raw?.password?.trim()
    || (storedSecret ? await decryptNavSecret(c.env, userId(c), storedSecret) : null)
    || ''
  if (!password) throw new ApiError(401, 'wrong_password', 'A WebDAV password is required')
  return { config, password }
}

/**
 * The body of a WebDAV call, or a 400.
 *
 * These handlers used to write `as RequestConfig | null` over whatever `json()` returned and then call
 * `.trim()` on it, so a number where a string was expected answered with a TypeError — and a TypeError
 * from `/webdav/test` is a difference the caller can use to learn something about the address.
 */
async function readWebdavRequest(c: Context<AppBindings>): Promise<RequestConfig | null> {
  const raw: unknown = await c.req.json().catch(() => null)
  const parsed = NavWebdavRequestSchema.safeParse(raw ?? {})
  if (!parsed.success) throw ApiError.badRequest('Invalid WebDAV request')
  const filename = validateNavBackupFilename(raw !== null && typeof raw === 'object' && 'filename' in raw ? raw.filename : undefined)
  return { ...parsed.data, ...(filename === undefined ? {} : { filename }) }
}

navBackupRoutes.post('/webdav/test', async (c) => {
  const owner = userId(c)
  // The endpoint reaches an address the caller chooses, so it is metered like the other outbound ones.
  await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [
    { key: `nav-webdav:${owner}`, maxAttempts: 20, windowMs: 60_000 },
  ]))
  const raw = await readWebdavRequest(c)
  try {
    const { config, password } = await resolveConfig(c, raw)
    const result = await webdavTest(config, { password }, AbortSignal.timeout(15000))
    return c.json({ ok: result.ok, error: result.ok ? undefined : result.message })
  } catch (error) {
    if (error instanceof ApiError) throw error
    // A refusal from the host guard and a genuinely unreachable host have to read the same here, or this
    // endpoint becomes a way to ask the server whether a name resolves to a private address.
    const message = error instanceof Error ? error.message : ''
    const oracleFree = /blocked_target|private|loopback/i.test(message)
      ? 'Could not connect. Check the URL'
      : friendlyError(error)
    return c.json({ ok: false, error: oracleFree })
  }
})

navBackupRoutes.get('/webdav/config', async (c) => {
  const nav = new NavStore(c.env.DB, userId(c))
  return c.json(await navBackupStatus(nav))
})

navBackupRoutes.put('/webdav/config', async (c) => {
  const parsed = NavBackupConfigSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) throw ApiError.badRequest('Invalid backup configuration')
  const input = parsed.data
  const nav = new NavStore(c.env.DB, userId(c))
  const current = await nav.webdavSettings()
  const connectionChanged = input.url !== undefined || input.username !== undefined || input.password !== undefined || input.clearPassword === true
  if (connectionChanged) {
    const url = (input.url ?? current.url).trim()
    const username = (input.username ?? current.username).trim()
    if (!url || !username) throw ApiError.badRequest('WebDAV url and username are required')
    try {
      parseBackupEndpoint(url, 'WebDAV URL')
    } catch (error) {
      throw ApiError.badRequest(error instanceof Error ? error.message : 'Invalid WebDAV URL')
    }
    const nextPassword = input.password?.trim()
    let ciphertext: string | undefined
    if (nextPassword) {
      try {
        ciphertext = await encryptNavSecret(c.env, userId(c), nextPassword)
      } catch {
        throw new ApiError(503, 'storage_unavailable', 'The credential vault is not available')
      }
    }
    if (input.clearPassword === true && !nextPassword) await nav.clearWebdavSecret()
    if (ciphertext) await nav.saveWebdavSecret(ciphertext)
    if (!(await nav.webdavSecret())) throw new ApiError(401, 'wrong_password', 'A WebDAV password is required')
    await nav.saveWebdavConfig(url, username)
  }
  if (input.schedule !== undefined || input.retention !== undefined) {
    const state = await nav.backupState()
    await nav.saveBackupState({
      ...state,
      schedule: input.schedule ?? state.schedule,
      retention: input.retention ?? state.retention,
    })
  }
  if (!connectionChanged && input.schedule === undefined && input.retention === undefined) {
    throw ApiError.badRequest('Nothing to save')
  }
  return c.json(await navBackupStatus(nav))
})

navBackupRoutes.get('/webdav/backups', async (c) => {
  try {
    return c.json(await listNavBackups(c.env, userId(c)), 200, { 'Cache-Control': 'no-store' })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(502, 'nav_webdav_failed', friendlyError(error))
  }
})

navBackupRoutes.post('/webdav/backups', async (c) => {
  const raw = await readWebdavRequest(c)
  try {
    return c.json(await listNavBackups(c.env, userId(c), raw ?? {}), 200, { 'Cache-Control': 'no-store' })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(502, 'nav_webdav_failed', friendlyError(error))
  }
})

navBackupRoutes.post('/webdav/backup', async (c) => {
  await assertAllCategoriesUnlocked(c)
  await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [
    { key: `nav-webdav-run:${userId(c)}`, maxAttempts: 10, windowMs: 60_000 },
  ]))
  const raw = await readWebdavRequest(c)
  try {
    const result = await performNavBackup(c.env, userId(c), { timestamped: raw?.timestamped !== false })
    return c.json({ ok: true, filename: result.filename, verified: result.verified })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(502, 'nav_webdav_failed', friendlyError(error))
  }
})

navBackupRoutes.post('/webdav/restore', async (c) => {
  await assertAllCategoriesUnlocked(c)
  await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [
    { key: `nav-webdav-run:${userId(c)}`, maxAttempts: 10, windowMs: 60_000 },
  ]))
  const raw = await readWebdavRequest(c)
  try {
    const result = await restoreNavBackup(c.env, userId(c), raw ?? {})
    return c.json(result)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(502, 'nav_webdav_failed', friendlyError(error))
  }
})

navBackupRoutes.get('/backup', async (c) => {
  await assertAllCategoriesUnlocked(c)
  const user = userId(c)
  const backup = await withNavWriteLeaseForUser(c.env.DB, user, () => buildBackup(new NavStore(c.env.DB, user), c.env))
  return c.json(backup, 200, { 'Cache-Control': 'no-store' })
})

navBackupRoutes.get('/export/bookmark-html', async (c) => {
  await assertAllCategoriesUnlocked(c)
  const nav = new NavStore(c.env.DB, userId(c))
  const [categories, links] = await Promise.all([nav.categories(), nav.links()])
  const html = exportBookmarkHtml(links, categories, { origin: new URL(c.req.url).origin })
  return c.body(html, 200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Disposition': 'attachment; filename="bookmarks.html"',
    'Cache-Control': 'no-store',
  })
})

navBackupRoutes.post('/backup/restore', async (c) => {
  await assertAllCategoriesUnlocked(c)
  // The declared header is the client's own account of its body — a chunked request carries no
  // `content-length` at all — so measuring the bytes is the only way the limit means anything.
  const bytes = await readBytesWithinLimit(c.req.raw.body, NAV_LIMITS.restoreBytes + 64 * 1024)
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw ApiError.badRequest('Backup file is not valid JSON')
  }
  const parsed = NavBackupSchema.safeParse(raw)
  if (!parsed.success) throw ApiError.badRequest('Backup file has an unsupported format')
  const nav = new NavStore(c.env.DB, userId(c))
  const result = await nav.restore(parsed.data as NavBackup)
  await restoreBackupIcons(c.env, userId(c), parsed.data.icons)
  return c.json(result)
})

navBackupRoutes.put('/webdav/secret', async (c) => {
  const raw = await c.req.json().catch(() => null) as { password?: unknown; clear?: unknown } | null
  const nav = new NavStore(c.env.DB, userId(c))
  if (raw?.clear === true) {
    await nav.clearWebdavSecret()
    return c.json({ hasPassword: false })
  }
  if (typeof raw?.password !== 'string' || !raw.password.trim()) throw ApiError.badRequest('A password is required')
  let ciphertext: string
  try {
    ciphertext = await encryptNavSecret(c.env, userId(c), raw.password)
  } catch {
    throw new ApiError(503, 'storage_unavailable', 'The credential vault is not available')
  }
  await nav.saveWebdavSecret(ciphertext)
  return c.json({ hasPassword: true })
})

navBackupRoutes.post('/webdav/forget', async (c) => {
  const nav = new NavStore(c.env.DB, userId(c))
  await nav.clearWebdavSecret()
  await nav.saveWebdavConfig('', '')
  const state = await nav.backupState()
  await nav.saveBackupState({ ...state, schedule: 'off' })
  return c.json({ ok: true })
})
