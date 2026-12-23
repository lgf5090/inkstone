/**
 * Password Manager API routes (`/api/tools/password/*`).
 */

import { Hono } from 'hono'

import { BatchDeleteAccountsSchema, BatchImportAccountsSchema, BatchMoveAccountsSchema, CreateAccountSchema, CreateBackupSchema, CreateGroupSchema, InitVaultSchema, ReauthSchema, ReorderAccountsSchema, ResetMasterPasswordSchema, SaveSettingsSchema, SetVerifierCostSchema, UnlockVaultSchema, UpdateAccountSchema, UpdateGroupSchema, WipeVaultSchema } from '@shared/tools/password/schemas'
import type { PasswordBackupData } from '@shared/tools/password/types'
import { DEFAULT_VERIFIER_COST, isVerifierTierCost, verifierCostFromHash } from '@shared/tools/password/types'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { clearLoginFailures } from '../lib/throttle'
import { requireAuth } from '../middleware/auth'
import { deleteFromR2, readBackupFromR2, uploadBackupToR2 } from '../tools/password/r2'

import { verifyMasterHash } from '../tools/password/verify'
import { CONFIRM_TOKEN_TTL_MS, issueConfirmToken } from '../tools/password/confirm'
import { fetchFavicon, parseFaviconDomain } from '../tools/password/favicon'
import { fetchBreachRange } from '../tools/password/breach'
import { MAX_BACKUP_BYTES, CURRENT_BACKUP_SCHEMA_VERSION, getUserId, getStore, afterResponse, parseBody, requireDangerousConfirm, spendBackupBudget, spendFaviconBudget, spendBreachBudget, spendUnlockBudget, wrongMasterPassword, assertBackupMetadata, assertBackupMatchesVault, audit, toBackupSummary } from './tools-password-support'

export const toolsPasswordRoutes = new Hono<AppBindings>()

toolsPasswordRoutes.use('*', requireAuth)

toolsPasswordRoutes.get('/vault', async (c) => {
  const store = getStore(c)
  const state = await store.getVaultState()
  return c.json({ ok: true, data: state })
})

toolsPasswordRoutes.post('/vault/init', async (c) => {
  const store = getStore(c)
  const body = await parseBody(c, InitVaultSchema)
  const state = await store.initVault(body.masterHash, body.kdfSalt)
  return c.json({ ok: true, data: state })
})

toolsPasswordRoutes.post('/vault/unlock', async (c) => {
  const store = getStore(c)
  const body = await parseBody(c, UnlockVaultSchema)
  const vault = await store.getVault()
  if (!vault) {
    throw ApiError.badRequest('Vault is not initialized')
  }

  const budgetKey = await spendUnlockBudget(c)
  const verifyStarted = performance.now()
  const verified = verifyMasterHash(body.password, vault.masterHash)
  const verifyMs = Number((performance.now() - verifyStarted).toFixed(1))
  if (!verified) {
    await audit(c, 'unlock_failed')
    throw wrongMasterPassword()
  }
  await clearLoginFailures(c.env.DB, [budgetKey])
  await audit(c, 'unlock_ok')

  // The cost in the digest is what the reader chose last time but may not be what it says now: a
  // switch that ran out of CPU leaves a target the row has not reached yet. This records how long the
  // verify actually took on this deployment and, when the two disagree, rehashes toward the target
  // after the response. Verification itself never depends on the target, so an unfinished switch
  // can never lock anybody out.
  const storedCost = verifierCostFromHash(vault.masterHash) ?? DEFAULT_VERIFIER_COST
  const maintenance = (async () => {
    await store.recordVerifierSample(storedCost, verifyMs)
    const settings = await store.getSettings()
    if (settings.verifierCost === storedCost) return
    try {
      const measuredMs = await store.retargetVerifier(body.password, settings.verifierCost, vault.masterHash)
      await audit(c, 'verifier_retargeted', {
        from: storedCost,
        to: settings.verifierCost,
        measuredMs,
        mode: 'on-unlock',
      })
    } catch (error) {
      const current = await store.getVault()
      const actualCost = current
        ? (verifierCostFromHash(current.masterHash) ?? storedCost)
        : storedCost
      await store.setVerifierTarget(actualCost)
      await audit(c, 'verifier_retarget_failed', {
        from: storedCost,
        to: settings.verifierCost,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  })().catch((error: unknown) => {
    console.warn('[inkstone] verifier maintenance after unlock failed:', error)
  })
  afterResponse(c, maintenance)

  // An empty salt means the vault predates the salted derivation; the client re-seals it now that
  // it has the password in hand.
  return c.json({ ok: true, data: { ok: true, salt: vault.kdfSalt, verifierMs: verifyMs } })
})

toolsPasswordRoutes.post('/vault/re-auth', async (c) => {
  const store = getStore(c)
  const body = await parseBody(c, ReauthSchema)
  const vault = await store.getVault()
  if (!vault) {
    throw ApiError.badRequest('Vault is not initialized')
  }

  const budgetKey = await spendUnlockBudget(c)
  if (!verifyMasterHash(body.password, vault.masterHash)) {
    await audit(c, 'reauth_failed')
    throw wrongMasterPassword()
  }
  await clearLoginFailures(c.env.DB, [budgetKey])
  await audit(c, 'reauth_ok')

  return c.json({
    ok: true,
    data: {
      token: await issueConfirmToken(vault.masterHash, getUserId(c), body.action, body.targetId),
      expiresInMs: CONFIRM_TOKEN_TTL_MS,
    },
  })
})

toolsPasswordRoutes.post('/vault/reset', async (c) => {
  const store = getStore(c)
  const body = await parseBody(c, ResetMasterPasswordSchema)
  const vault = await store.getVault()
  if (!vault) {
    throw ApiError.badRequest('Vault is not initialized')
  }
  if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== vault.updatedAt) {
    throw new ApiError(409, 'vault_version_conflict', 'The vault changed in another tab; reload before resetting')
  }

  // The old password is the authorisation for this write. Without it, a stolen session could
  // re-encrypt the whole vault under a key the attacker chose.
  const budgetKey = await spendUnlockBudget(c)
  if (!verifyMasterHash(body.oldPassword, vault.masterHash)) {
    await audit(c, 'reset_failed')
    throw wrongMasterPassword()
  }
  await clearLoginFailures(c.env.DB, [budgetKey])
  await store.resetMasterPassword(body.newMasterHash, body.newKdfSalt, body.accounts)
  await audit(c, 'reset_ok', { accounts: body.accounts.length })
  return c.json({ ok: true })
})

toolsPasswordRoutes.post('/vault/wipe', async (c) => {
  const store = getStore(c)
  await parseBody(c, WipeVaultSchema)
  await requireDangerousConfirm(c, 'wipe')
  const backupKeys = await store.wipeVault()
  await audit(c, 'wipe_ok', { backupsRemoved: backupKeys.length })
  await Promise.all(
    backupKeys.map((key) =>
      deleteFromR2(c.env.FILES, key).catch((error: unknown) => {
        // Best effort: the rows are already gone, so a leftover object only costs storage. Log it
        // instead of failing the wipe the user asked for.
        console.warn('password: backup object not deleted', key, error)
      }),
    ),
  )
  return c.json({ ok: true })
})

// ---------------------------------------------------------------- Audit
toolsPasswordRoutes.get('/audit', async (c) => {
  const store = getStore(c)
  const requested = Number(c.req.query('limit') ?? '30')
  const requestedOffset = Number(c.req.query('offset') ?? '0')
  const entries = await store.listAudit(
    Number.isFinite(requested) ? requested : 30,
    Number.isFinite(requestedOffset) ? requestedOffset : 0,
  )
  return c.json({ ok: true, data: entries })
})

// ---------------------------------------------------------------- Groups
toolsPasswordRoutes.get('/groups', async (c) => {
  const store = getStore(c)
  const [groups, counts] = await Promise.all([
    store.getGroups(),
    store.getGroupAccountCounts(),
  ])
  return c.json({
    ok: true,
    data: groups.map((group) => ({ ...group, accountCount: counts[group.id] ?? 0 })),
  })
})

toolsPasswordRoutes.post('/groups', async (c) => {
  const store = getStore(c)
  const body = await parseBody(c, CreateGroupSchema)
  const group = await store.createGroup(body)
  return c.json({ ok: true, data: group })
})

toolsPasswordRoutes.put('/groups/:id', async (c) => {
  const store = getStore(c)
  const id = c.req.param('id')
  const body = await parseBody(c, UpdateGroupSchema)
  const group = await store.updateGroup(id, body)
  return c.json({ ok: true, data: group })
})

toolsPasswordRoutes.delete('/groups/:id', async (c) => {
  const store = getStore(c)
  const id = c.req.param('id')
  await store.deleteGroup(id)
  return c.json({ ok: true })
})

// ---------------------------------------------------------------- Accounts
// Static action paths registered before `/:id` to prevent route conflicts
toolsPasswordRoutes.get('/accounts', async (c) => {
  const store = getStore(c)
  const groupId = c.req.query('groupId')
  const limitRaw = c.req.query('limit')
  // No `limit` keeps the old shape: every row, which the reset and health paths still ask for.
  if (limitRaw === undefined) {
    const accounts = await store.getAccounts(groupId)
    return c.json({ ok: true, data: accounts })
  }

  const limit = Number(limitRaw)
  if (!Number.isFinite(limit) || limit < 1) {
    throw ApiError.badRequest('A page limit must be a positive number')
  }
  const page = await store.getAccountsPage({ limit, cursor: c.req.query('cursor'), groupId })
  return c.json({ ok: true, data: page })
})

toolsPasswordRoutes.post('/accounts/batch-delete', async (c) => {
  const store = getStore(c)
  const body = await parseBody(c, BatchDeleteAccountsSchema)
  await store.batchDeleteAccounts(body.accountIds)
  return c.json({ ok: true })
})

toolsPasswordRoutes.post('/accounts/batch-move', async (c) => {
  const store = getStore(c)
  const body = await parseBody(c, BatchMoveAccountsSchema)
  await store.batchMoveAccounts(body.accountIds, body.targetGroupId)
  return c.json({ ok: true })
})

toolsPasswordRoutes.put('/accounts/reorder', async (c) => {
  const store = getStore(c)
  const body = await parseBody(c, ReorderAccountsSchema)
  await store.reorderAccounts(body.accounts)
  return c.json({ ok: true })
})

toolsPasswordRoutes.post('/accounts/import', async (c) => {
  const store = getStore(c)
  const body = await parseBody(c, BatchImportAccountsSchema)
  const accounts = await store.batchImportAccounts(body.groupId, body.accounts)
  return c.json({ ok: true, data: accounts })
})

toolsPasswordRoutes.post('/accounts', async (c) => {
  const store = getStore(c)
  const body = await parseBody(c, CreateAccountSchema)
  const account = await store.createAccount(body)
  return c.json({ ok: true, data: account })
})

toolsPasswordRoutes.put('/accounts/:id', async (c) => {
  const store = getStore(c)
  const id = c.req.param('id')
  const body = await parseBody(c, UpdateAccountSchema)
  const account = await store.updateAccount(id, body)
  return c.json({ ok: true, data: account })
})

toolsPasswordRoutes.delete('/accounts/:id', async (c) => {
  const store = getStore(c)
  const id = c.req.param('id')
  await store.deleteAccount(id)
  return c.json({ ok: true })
})

// ---------------------------------------------------------------- Breach check
toolsPasswordRoutes.get('/breach', async (c) => {
  const prefix = (c.req.query('prefix') ?? '').trim().toUpperCase()
  if (!/^[0-9A-F]{5}$/.test(prefix)) {
    throw ApiError.badRequest('A breach lookup takes five hex characters')
  }
  await spendBreachBudget(c)

  const entries = await fetchBreachRange(prefix)
  if (!entries) {
    // The health view treats this as "unknown, try later" and never blocks saving.
    throw new ApiError(503, 'hibp_unavailable', 'The breach database could not be reached')
  }
  // No log line and no audit row: recording the prefix would narrow down the passwords behind it.
  return c.json({ ok: true, data: entries })
})

// ---------------------------------------------------------------- Favicon
toolsPasswordRoutes.get('/favicon', async (c) => {
  const domain = parseFaviconDomain(c.req.query('domain') ?? '')
  if (!domain) {
    throw ApiError.badRequest('Invalid favicon domain')
  }
  await spendFaviconBudget(c)

  const icon = await fetchFavicon(domain)
  if (!icon) {
    throw ApiError.notFound('No favicon available')
  }

  return new Response(icon.bytes, {
    headers: {
      'content-type': icon.contentType,
      // Behind auth, so a shared cache must not keep it; the browser may.
      'cache-control': 'private, max-age=604800',
      'x-content-type-options': 'nosniff',
    },
  })
})

// ---------------------------------------------------------------- Settings
toolsPasswordRoutes.get('/settings', async (c) => {
  const store = getStore(c)
  const settings = await store.getSettings()
  return c.json({ ok: true, data: settings })
})

toolsPasswordRoutes.put('/settings', async (c) => {
  const store = getStore(c)
  const body = await parseBody(c, SaveSettingsSchema)
  const settings = await store.saveSettings(body)
  return c.json({ ok: true, data: settings })
})

/**
 * Moves the verifier to another bcrypt cost. The reader chooses the tier; the server does the work,
 * so the digest is always a hash of the password it has just checked.
 *
 * A cheaper tier is milliseconds of CPU and lands before the response. A stronger one costs seconds
 * and runs after it: the row keeps verifying with the old digest until the new one is swapped in by
 * compare-and-swap, and a failed attempt puts the target back to what is actually stored.
 */
toolsPasswordRoutes.post('/settings/verifier', async (c) => {
  const store = getStore(c)
  const body = await parseBody(c, SetVerifierCostSchema)
  if (!isVerifierTierCost(body.cost)) {
    throw ApiError.badRequest(`Unknown verifier cost tier: ${body.cost}`)
  }
  const vault = await store.getVault()
  if (!vault) {
    throw ApiError.badRequest('Vault is not initialized')
  }

  const budgetKey = await spendUnlockBudget(c)
  if (!verifyMasterHash(body.password, vault.masterHash)) {
    await audit(c, 'verifier_switch_failed', { target: body.cost })
    throw wrongMasterPassword()
  }
  await clearLoginFailures(c.env.DB, [budgetKey])

  const storedCost = verifierCostFromHash(vault.masterHash) ?? DEFAULT_VERIFIER_COST
  await store.setVerifierTarget(body.cost)
  await audit(c, 'verifier_target_changed', { from: storedCost, to: body.cost })
  const measuredMs = (await store.getSettings()).verifierSamples[String(storedCost)] ?? 0

  if (body.cost === storedCost) {
    return c.json({
      ok: true,
      data: { applied: 'unchanged', storedCost, targetCost: body.cost, measuredMs },
    })
  }

  if (body.cost < storedCost) {
    const immediateMs = await store.retargetVerifier(body.password, body.cost, vault.masterHash)
    await audit(c, 'verifier_retargeted', {
      from: storedCost,
      to: body.cost,
      measuredMs: immediateMs,
      mode: 'immediate',
    })
    return c.json({
      ok: true,
      data: { applied: 'immediate', storedCost: body.cost, targetCost: body.cost, measuredMs: immediateMs },
    })
  }

  const upgrade = store
    .retargetVerifier(body.password, body.cost, vault.masterHash)
    .then(async (upgradeMs) => {
      await audit(c, 'verifier_retargeted', {
        from: storedCost,
        to: body.cost,
        measuredMs: upgradeMs,
        mode: 'deferred',
      })
    })
    .catch(async (error: unknown) => {
      const current = await store.getVault()
      const actualCost = current
        ? (verifierCostFromHash(current.masterHash) ?? storedCost)
        : storedCost
      await store.setVerifierTarget(actualCost)
      await audit(c, 'verifier_retarget_failed', {
        from: storedCost,
        to: body.cost,
        reason: error instanceof Error ? error.message : String(error),
      })
    })
  afterResponse(c, upgrade)

  return c.json({
    ok: true,
    data: { applied: 'deferred', storedCost, targetCost: body.cost, measuredMs },
  })
})

// ---------------------------------------------------------------- Backups
toolsPasswordRoutes.get('/backups', async (c) => {
  const store = getStore(c)
  const backups = await store.getBackups()
  return c.json({ ok: true, data: backups.map(toBackupSummary) })
})

// Full local-file backup built from one server-side read. The browser used to assemble this from
// whatever pages it had loaded, which silently truncated vaults larger than one page.
toolsPasswordRoutes.get('/backups/local-export', async (c) => {
  const store = getStore(c)
  await spendBackupBudget(c, 'export')
  const allData = await store.getAllData()
  const vault = await store.getVault()
  const backupData: PasswordBackupData = {
    _backup_info: {
      type: 'inkstone_password_backup',
      version: '1.0.0',
      createTime: Date.now(),
      platform: 'inkstone',
      kdfSalt: vault?.kdfSalt,
      complete: true,
      accountCount: allData.accounts.length,
      schemaVersion: CURRENT_BACKUP_SCHEMA_VERSION,
    },
    data: allData,
  }
  return c.json({ ok: true, data: backupData })
})

toolsPasswordRoutes.post('/backups', async (c) => {
  const store = getStore(c)
  const userId = getUserId(c)
  await spendBackupBudget(c, 'create')
  // An absent body means "back up everything"; a body that cannot be read is refused instead of
  // defaulted, because defaulting one turned a broken request into a full backup nobody asked for.
  const text = await c.req.text()
  if (text.length > MAX_BACKUP_BYTES) {
    throw new ApiError(413, 'payload_too_large', 'Backup body is too large')
  }
  let body: { type?: 'auto' | 'manual'; filename?: string } = {}
  if (text.trim() !== '') {
    let raw: unknown
    try {
      raw = JSON.parse(text) as unknown
    } catch {
      throw ApiError.badRequest('Invalid JSON body')
    }
    const parsed = CreateBackupSchema.safeParse(raw)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      throw ApiError.badRequest(issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid JSON body')
    }
    body = parsed.data
  }

  // Snapshots are always assembled from the rows this account owns. A client-supplied body cannot
  // smuggle arbitrary ciphertext into R2 or turn a backup into a restore of somebody else's data.
  const type = body.type === 'auto' ? 'auto' : 'manual'
  const allData = await store.getAllData()
  const vault = await store.getVault()
  const backupData: PasswordBackupData = {
    _backup_info: {
      type: 'inkstone_password_backup',
      version: '1.0.0',
      createTime: Date.now(),
      platform: 'inkstone',
      kdfSalt: vault?.kdfSalt,
      complete: true,
      accountCount: allData.accounts.length,
      schemaVersion: CURRENT_BACKUP_SCHEMA_VERSION,
    },
    data: allData,
  }

  const backupId = crypto.randomUUID()
  const filename = body.filename || `password_backup_${Date.now()}.${type}.json`
  const jsonContent = JSON.stringify(backupData)
  const { key, size } = await uploadBackupToR2(c.env.FILES, userId, backupId, jsonContent)

  const record = await store.addBackupRecord({
    id: backupId,
    filename,
    r2Key: key,
    size,
    type,
  })
  await audit(c, 'backup_created', { id: backupId, type, bytes: size })

  // Snapshots used to accumulate one per click forever; the oldest beyond the retention limit go
  // now, rows and objects together.
  const staleKeys = await store.pruneBackups()
  await Promise.all(
    staleKeys.map((staleKey) =>
      deleteFromR2(c.env.FILES, staleKey).catch((error: unknown) => {
        console.warn('password: pruned backup object not deleted', staleKey, error)
      }),
    ),
  )

  return c.json({ ok: true, data: toBackupSummary(record) })
})

toolsPasswordRoutes.post('/backups/restore-local', async (c) => {
  const store = getStore(c)
  await requireDangerousConfirm(c, 'restore-local')
  await spendBackupBudget(c, 'restore')

  const text = await c.req.text()
  if (text.length > MAX_BACKUP_BYTES) {
    throw new ApiError(413, 'payload_too_large', 'Backup body is too large')
  }
  let parsed: PasswordBackupData
  try {
    parsed = JSON.parse(text) as PasswordBackupData
  } catch {
    throw ApiError.badRequest('Invalid backup JSON format')
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !parsed.data ||
    !Array.isArray(parsed.data.groups) ||
    !Array.isArray(parsed.data.accounts)
  ) {
    throw ApiError.badRequest('Invalid backup data structure')
  }
  assertBackupMetadata(parsed)
  const vault = await store.getVault()
  assertBackupMatchesVault(parsed, vault?.kdfSalt ?? '')
  const rawVersion = c.req.query('expectedUpdatedAt')
  const expectedVersion = rawVersion ? Number(rawVersion) : Number.NaN
  if (Number.isFinite(expectedVersion) && vault && expectedVersion !== vault.updatedAt) {
    throw new ApiError(409, 'vault_version_conflict', 'The vault changed while this backup was restoring')
  }
  await store.restoreData(parsed.data)
  await audit(c, 'restore_ok', {
    source: 'local-file',
    groups: parsed.data.groups.length,
    accounts: parsed.data.accounts.length,
  })
  return c.json({
    ok: true,
    data: {
      groupsCount: parsed.data.groups.length,
      accountsCount: parsed.data.accounts.length,
    },
  })
})

toolsPasswordRoutes.post('/backups/:id/restore', async (c) => {
  const store = getStore(c)
  const id = c.req.param('id')
  await requireDangerousConfirm(c, 'backup-restore', id)
  await spendBackupBudget(c, 'restore')
  const record = await store.getBackupRecord(id)
  if (!record) {
    throw ApiError.notFound('Backup record not found')
  }

  const jsonContent = await readBackupFromR2(c.env.FILES, record.r2Key)
  if (!jsonContent) {
    throw ApiError.notFound('Backup file not found in storage')
  }

  let parsed: PasswordBackupData
  try {
    parsed = JSON.parse(jsonContent)
  } catch {
    throw ApiError.badRequest('Invalid backup JSON format')
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !parsed.data ||
    !Array.isArray(parsed.data.groups) ||
    !Array.isArray(parsed.data.accounts)
  ) {
    throw ApiError.badRequest('Invalid backup data structure')
  }

  assertBackupMetadata(parsed)
  const vault = await store.getVault()
  assertBackupMatchesVault(parsed, vault?.kdfSalt ?? '')
  const rawVersion = c.req.query('expectedUpdatedAt')
  const expectedVersion = rawVersion ? Number(rawVersion) : Number.NaN
  if (Number.isFinite(expectedVersion) && vault && expectedVersion !== vault.updatedAt) {
    throw new ApiError(409, 'vault_version_conflict', 'The vault changed while this backup was restoring')
  }

  await store.restoreData(parsed.data)
  await audit(c, 'restore_ok', {
    source: 'snapshot',
    id,
    groups: parsed.data.groups.length,
    accounts: parsed.data.accounts.length,
  })

  return c.json({
    ok: true,
    data: {
      groupsCount: parsed.data.groups.length,
      accountsCount: parsed.data.accounts.length,
    },
  })
})

toolsPasswordRoutes.delete('/backups/:id', async (c) => {
  const store = getStore(c)
  const id = c.req.param('id')
  await requireDangerousConfirm(c, 'backup-delete', id)
  const record = await store.deleteBackupRecord(id)
  if (record) {
    await deleteFromR2(c.env.FILES, record.r2Key).catch((error: unknown) => {
      // Best effort: the row is already gone, so a leftover object only costs storage. Log it
      // instead of failing the delete the user asked for or hiding the failure silently.
      console.warn('password: deleted backup object not removed', record.r2Key, error)
    })
  }
  await audit(c, 'backup_deleted', { id })
  return c.json({ ok: true })
})
