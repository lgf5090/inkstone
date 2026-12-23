// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { hashSync } from 'bcryptjs'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TOOLS_PASSWORD_REQUIRED_COLUMNS,
  TOOLS_PASSWORD_REQUIRED_INDEXES,
  TOOLS_PASSWORD_REQUIRED_TABLES,
  TOOLS_PASSWORD_SCHEMA_STATEMENTS,
} from '../src/worker/tools/password/schema'
import { ApiError, errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { toolsPasswordRoutes } from '../src/worker/routes/tools-password'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'
import { issueConfirmToken } from '../src/worker/tools/password/confirm'
import { SCHEMA_MIGRATIONS } from '../src/worker/db/schema'
import { PasswordStore } from '../src/worker/tools/password/store'
import { verifierCostFromHash } from '../src/shared/tools/password/types'

const USER_A = 'user-alice'
const USER_B = 'user-bob'

// Cost 10 is the minimum accepted for a new verifier; existing vaults at lower cost still verify.
const OLD_PASSWORD = 'old-pass'
const KDF_SALT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
const OLD_HASH = hashSync(OLD_PASSWORD, 10)

interface CallOptions {
  user?: string | null
  body?: unknown
  headers?: Record<string, string>
}

function testApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>()
  app.onError((err, c) => errorResponse(c, err))

  // Simulate authentication
  app.use('/api/tools/password/*', async (c, next) => {
    const userId = c.req.header('x-test-user')
    if (userId) {
      c.set('userId', userId)
      c.set('user', {
        id: userId,
        username: userId,
        login: userId,
        name: userId,
        avatarUrl: '',
        role: 'member',
        createdAt: 0,
        settingsRaw: '{}',
      })
    }
    await next()
  })

  app.route('/api/tools/password', toolsPasswordRoutes)
  return app
}

const app = testApp()

let sqlite: DatabaseSync
let env: Env
/**
 * Work handed to `waitUntil` after a response. The route starts it once the reply is built, so a test
 * that checks its effect has to let it run rather than guess at a delay.
 */
let backgroundTasks: Promise<unknown>[] = []

async function flushBackground(): Promise<void> {
  while (backgroundTasks.length > 0) {
    const running = backgroundTasks
    backgroundTasks = []
    await Promise.allSettled(running)
  }
}

async function call(
  method: string,
  path: string,
  options: CallOptions = {},
): Promise<Response> {
  const userId = options.user === undefined ? USER_A : options.user
  const headers: Record<string, string> = { ...(options.headers ?? {}) }
  if (userId) {
    headers['x-test-user'] = userId
  }
  if (method !== 'GET' && method !== 'HEAD') {
    headers['X-Inkstone-Client'] = '1'
  }
  let body: string | undefined
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  return app.fetch(
    new Request(`http://localhost${path}`, { method, headers, body }),
    env,
    {
      waitUntil: (task: Promise<unknown>) => {
        backgroundTasks.push(task)
      },
      passThroughOnException: () => {},
      props: {},
    },
  )
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

/**
 * Initialises a vault (when the test has none) and mints the short-lived token destructive routes
 * require. Returns both the token and the headers a guarded call needs.
 */
/**
 * Writes a snapshot straight into R2 and its row into D1, the same way the route stores snapshots
 * it built itself. Restore tests need foreign or deliberately broken files, which `POST /backups`
 * no longer accepts from clients.
 */
async function seedBackup(
  payload: unknown,
  id = crypto.randomUUID(),
  user = USER_A,
): Promise<{ id: string; r2Key: string }> {
  const r2Key = `tools/password/backup/${user}/${id}.json`
  const text = JSON.stringify(payload)
  await env.FILES!.put(r2Key, text)
  sqlite
    .prepare(
      `INSERT INTO tools_password_backups (user_id, id, filename, r2_key, size, type, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(user, id, `${id}.json`, r2Key, text.length, 'manual', Date.now())
  return { id, r2Key }
}

async function dangerHeaders(
  action: 'wipe' | 'restore-local' | 'backup-restore' | 'backup-delete' = 'wipe',
  targetId = '',
  user = USER_A,
): Promise<Record<string, string>> {
  await call('POST', '/api/tools/password/vault/init', {
    user,
    body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT },
  })
  const res = await call('POST', '/api/tools/password/vault/re-auth', {
    user,
    body: { password: OLD_PASSWORD, action, targetId },
  })
  expect(res.status).toBe(200)
  const data = (await json<{ data: { token: string } }>(res)).data
  return { 'X-Inkstone-Confirm': data.token }
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  backgroundTasks = []
  for (const statement of TOOLS_PASSWORD_SCHEMA_STATEMENTS) {
    sqlite.exec(statement)
  }
  // The unlock budget lives in the shared throttle table, which this module does not own.
  sqlite.exec(`CREATE TABLE IF NOT EXISTS login_attempts (
    key TEXT PRIMARY KEY,
    fails INTEGER NOT NULL DEFAULT 0,
    last_fail_at INTEGER NOT NULL,
    locked_until INTEGER
  )`)
  env = testBindings(makeD1(sqlite), { FILES: testR2Bucket() })
})

afterEach(() => {
  sqlite.close()
})

describe('Password Manager D1 Schema & Tenant Isolation', () => {
  it('creates all 6 required tables and 6 indexes', () => {
    const tableRows = sqlite
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .all() as Array<{ name: string }>
    const tables = new Set(tableRows.map((r) => r.name))
    for (const table of TOOLS_PASSWORD_REQUIRED_TABLES) {
      expect(tables.has(table), `Table ${table} should exist`).toBe(true)
    }

    const indexRows = sqlite
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`)
      .all() as Array<{ name: string }>
    const indexes = new Set(indexRows.map((r) => r.name))
    for (const idx of TOOLS_PASSWORD_REQUIRED_INDEXES) {
      expect(indexes.has(idx), `Index ${idx} should exist`).toBe(true)
    }

    for (const [table, requiredCols] of Object.entries(TOOLS_PASSWORD_REQUIRED_COLUMNS)) {
      const colRows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
      const cols = new Set(colRows.map((c) => c.name))
      for (const col of requiredCols) {
        expect(cols.has(col), `Column ${col} in ${table} should exist`).toBe(true)
      }
    }
  })

  it('drops the legacy recovery_hint column and keeps the rows that matter', () => {
    const legacy = new DatabaseSync(':memory:')
    legacy.exec(`CREATE TABLE tools_password_vault (
      user_id TEXT NOT NULL PRIMARY KEY,
      master_hash TEXT NOT NULL,
      recovery_hint TEXT NOT NULL DEFAULT '',
      kdf_salt TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`)
    legacy.exec(`INSERT INTO tools_password_vault VALUES ('u1', 'hash', 'abc', 'salt', 1, 2)`)

    const drop = SCHEMA_MIGRATIONS.find((migration) => migration.version === 325)
    expect(drop, 'migration 325 must take recovery_hint away').toBeTruthy()
    expect(drop!.skipIfColumnMissing).toEqual({ table: 'tools_password_vault', column: 'recovery_hint' })
    legacy.exec(drop!.statements[0]!)

    const columns = (legacy.prepare('PRAGMA table_info(tools_password_vault)').all() as Array<{ name: string }>).map(
      (column) => column.name,
    )
    expect(columns).not.toContain('recovery_hint')
    expect(columns).toEqual(expect.arrayContaining(['master_hash', 'kdf_salt', 'created_at', 'updated_at']))

    const row = legacy.prepare('SELECT master_hash, kdf_salt FROM tools_password_vault').get() as {
      master_hash: string
      kdf_salt: string
    }
    expect(row).toEqual({ master_hash: 'hash', kdf_salt: 'salt' })
    legacy.close()
  })

  it('adds the verifier-tier settings columns to an existing vault and skips the work twice', () => {
    const legacy = new DatabaseSync(':memory:')
    legacy.exec(`CREATE TABLE tools_password_settings (
      user_id TEXT NOT NULL PRIMARY KEY,
      auto_lock_minutes INTEGER NOT NULL DEFAULT 5,
      updated_at INTEGER NOT NULL
    )`)
    legacy.exec(`INSERT INTO tools_password_settings VALUES ('u1', 15, 7)`)

    const migration = SCHEMA_MIGRATIONS.find((entry) => entry.version === 329)
    expect(migration, 'migration 329 must add the verifier settings').toBeTruthy()
    expect(migration!.skipIfColumnExists).toEqual({
      table: 'tools_password_settings',
      column: 'verifier_cost',
    })
    // 327–328 belong to other lanes; the password module may not take them.
    expect(migration!.version).toBeGreaterThanOrEqual(329)

    for (const statement of migration!.statements) legacy.exec(statement)

    const columns = (legacy.prepare('PRAGMA table_info(tools_password_settings)').all() as Array<{
      name: string
    }>).map((column) => column.name)
    expect(columns).toEqual(
      expect.arrayContaining(['verifier_cost', 'verifier_samples', 'verifier_measured_at']),
    )

    // The reader's auto-lock choice survives the migration untouched.
    const row = legacy.prepare('SELECT auto_lock_minutes FROM tools_password_settings').get() as {
      auto_lock_minutes: number
    }
    expect(row.auto_lock_minutes).toBe(15)

    // A fresh database already has those columns, so the version is skipped there; the ledger still
    // records that the question was asked.
    const fresh = new DatabaseSync(':memory:')
    for (const statement of TOOLS_PASSWORD_SCHEMA_STATEMENTS) fresh.exec(statement)
    const existing = (fresh.prepare('PRAGMA table_info(tools_password_settings)').all() as Array<{
      name: string
    }>).map((column) => column.name)
    expect(existing).toContain('verifier_cost')
    fresh.close()
    legacy.close()
  })

  it('adds the audit table to a database that predates it', () => {
    const legacy = new DatabaseSync(':memory:')
    const add = SCHEMA_MIGRATIONS.find((migration) => migration.version === 326)
    expect(add, 'migration 326 must add the audit table').toBeTruthy()
    for (const statement of add!.statements) legacy.exec(statement)

    const tables = new Set(
      (legacy.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map(
        (table) => table.name,
      ),
    )
    expect(tables.has('tools_password_audit')).toBe(true)
    const indexes = new Set(
      (legacy.prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`).all() as Array<{ name: string }>).map(
        (index) => index.name,
      ),
    )
    expect(indexes.has('idx_tools_password_audit_user')).toBe(true)
    legacy.close()
  })

  it('strictly isolates vault, groups, accounts, settings and backups between users', async () => {
    // 1. User A inits vault
    const initRes = await call('POST', '/api/tools/password/vault/init', {
      user: USER_A,
      body: { masterHash: hashSync('alice-pass', 10), kdfSalt: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' },
    })
    expect(initRes.status).toBe(200)

    // User B checks vault: must not see Alice's vault
    const bVaultRes = await call('GET', '/api/tools/password/vault', { user: USER_B })
    expect(bVaultRes.status).toBe(200)
    const bVault = await json<{ ok: boolean; data: { hasVault: boolean } }>(bVaultRes)
    expect(bVault.data.hasVault).toBe(false)

    // 2. User A creates group and account
    const gRes = await call('POST', '/api/tools/password/groups', {
      user: USER_A,
      body: { name: 'Work' },
    })
    expect(gRes.status).toBe(200)
    const gData = await json<{ ok: boolean; data: { id: string } }>(gRes)
    const aliceGroupId = gData.data.id

    const aRes = await call('POST', '/api/tools/password/accounts', {
      user: USER_A,
      body: {
        groupId: aliceGroupId,
        title: 'Work Email',
        username: 'alice@work.com',
        password: 'encrypted-pass',
      },
    })
    expect(aRes.status).toBe(200)
    const aData = await json<{ ok: boolean; data: { id: string } }>(aRes)
    const aliceAccountId = aData.data.id

    // User B lists groups and accounts: must be empty
    const bGroupsRes = await call('GET', '/api/tools/password/groups', { user: USER_B })
    expect(bGroupsRes.status).toBe(200)
    const bGroups = await json<{ ok: boolean; data: unknown[] }>(bGroupsRes)
    expect(bGroups.data).toEqual([])

    const bAccountsRes = await call('GET', '/api/tools/password/accounts', { user: USER_B })
    expect(bAccountsRes.status).toBe(200)
    const bAccounts = await json<{ ok: boolean; data: unknown[] }>(bAccountsRes)
    expect(bAccounts.data).toEqual([])

    // User B attempts to update or delete User A's group: fails (404)
    const bUpdateG = await call('PUT', `/api/tools/password/groups/${aliceGroupId}`, {
      user: USER_B,
      body: { name: 'Hacked' },
    })
    expect(bUpdateG.status).toBe(404)

    const bDeleteG = await call('DELETE', `/api/tools/password/groups/${aliceGroupId}`, {
      user: USER_B,
    })
    expect(bDeleteG.status).toBe(404)

    // User B attempts to update or delete User A's account
    const bUpdateA = await call('PUT', `/api/tools/password/accounts/${aliceAccountId}`, {
      user: USER_B,
      body: { title: 'Hacked Title' },
    })
    expect(bUpdateA.status).toBe(404)

    // 3. User A saves settings
    await call('PUT', '/api/tools/password/settings', {
      user: USER_A,
      body: { autoLockMinutes: 15 },
    })
    const bSettingsRes = await call('GET', '/api/tools/password/settings', { user: USER_B })
    const bSettings = await json<{ ok: boolean; data: { autoLockMinutes: number } }>(bSettingsRes)
    // User B's settings remain default (5 minutes).
    expect(bSettings.data.autoLockMinutes).toBe(5)

    // 4. User A creates backup
    const aBackupRes = await call('POST', '/api/tools/password/backups', { user: USER_A })
    expect(aBackupRes.status).toBe(200)
    const aBackup = await json<{ ok: boolean; data: { id: string } }>(aBackupRes)

    // User B lists backups: must be empty
    const bBackupsRes = await call('GET', '/api/tools/password/backups', { user: USER_B })
    const bBackups = await json<{ ok: boolean; data: unknown[] }>(bBackupsRes)
    expect(bBackups.data).toEqual([])

    // User B cannot restore User A's backup, even with a fresh token of their own.
    const bMasterHash = hashSync('bob-pass', 10)
    await call('POST', '/api/tools/password/vault/init', {
      user: USER_B,
      body: { masterHash: bMasterHash, kdfSalt: KDF_SALT },
    })
    const bReauth = await call('POST', '/api/tools/password/vault/re-auth', {
      user: USER_B,
      body: { password: 'bob-pass', action: 'backup-restore', targetId: aBackup.data.id },
    })
    const bToken = (await json<{ data: { token: string } }>(bReauth)).data.token
    const bRestoreRes = await call('POST', `/api/tools/password/backups/${aBackup.data.id}/restore`, {
      user: USER_B,
      headers: { 'X-Inkstone-Confirm': bToken },
    })
    expect(bRestoreRes.status).toBe(404)
  })
})

describe('Password Manager Vault Routes', () => {
  it('handles /vault GET and POST /init, and no longer hands back a recovery hint', async () => {
    const getRes = await call('GET', '/api/tools/password/vault')
    expect(getRes.status).toBe(200)
    expect(await json(getRes)).toEqual({ ok: true, data: { hasVault: false } })

    const shortHash = await call('POST', '/api/tools/password/vault/init', {
      body: { masterHash: 'short' },
    })
    expect(shortHash.status).toBe(400)

    const malformedHash = await call('POST', '/api/tools/password/vault/init', {
      body: { masterHash: 'hash-alice-1234567890', kdfSalt: KDF_SALT },
    })
    expect(malformedHash.status).toBe(400)

    const cheapHash = await call('POST', '/api/tools/password/vault/init', {
      body: { masterHash: hashSync('cheap-pass', 4), kdfSalt: KDF_SALT },
    })
    expect(cheapHash.status).toBe(400)

    const initRes = await call('POST', '/api/tools/password/vault/init', {
      body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT },
    })
    expect(initRes.status).toBe(200)
    const initData = await json<{ ok: boolean; data: Record<string, unknown> }>(initRes)
    expect(initData.data.hasVault).toBe(true)
    expect(initData.data).not.toHaveProperty('recoveryHint')

    const reinitRes = await call('POST', '/api/tools/password/vault/init', {
      body: { masterHash: hashSync('other', 10), kdfSalt: KDF_SALT },
    })
    expect(reinitRes.status).toBe(400)
  })

  it('verifies the master password on the server and throttles guesses', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })

    const wrong = await call('POST', '/api/tools/password/vault/unlock', {
      body: { password: 'not-it' },
    })
    expect(wrong.status).toBe(401)
    const wrongBody = await json<{ error: { code: string } }>(wrong)
    expect(wrongBody.error.code).toBe('wrong_password')

    const right = await call('POST', '/api/tools/password/vault/unlock', {
      body: { password: OLD_PASSWORD },
    })
    expect(right.status).toBe(200)
    // The client cannot derive the vault key without the per-vault salt.
    expect((await json<{ data: { salt: string } }>(right)).data.salt).toBe(KDF_SALT)

    // A successful unlock clears the budget, so the next mistakes start from zero again.
    const again = await call('POST', '/api/tools/password/vault/unlock', {
      body: { password: OLD_PASSWORD },
    })
    expect(again.status).toBe(200)
  })

  it('refuses a reset that does not prove the old password', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    const gRes = await call('POST', '/api/tools/password/groups', { body: { name: 'Main' } })
    const group = (await json<{ ok: boolean; data: { id: string } }>(gRes)).data
    const aRes = await call('POST', '/api/tools/password/accounts', {
      body: { groupId: group.id, title: 'old-title', password: 'old-pass-ciphertext' },
    })
    const account = (await json<{ ok: boolean; data: { id: string } }>(aRes)).data

    const stolen = await call('POST', '/api/tools/password/vault/reset', {
      body: {
        oldPassword: 'guessing',
        newMasterHash: hashSync('attacker-key', 10),
        newKdfSalt: KDF_SALT,
        accounts: [{ id: account.id, title: 'mine', username: '', password: '' }],
      },
    })
    expect(stolen.status).toBe(401)

    // The rejected write must not have touched the rows.
    const untouched = (
      await json<{ ok: boolean; data: Array<{ title: string }> }>(
        await call('GET', '/api/tools/password/accounts'),
      )
    ).data
    expect(untouched[0]!.title).toBe('old-title')

    const cheapReset = await call('POST', '/api/tools/password/vault/reset', {
      body: {
        oldPassword: OLD_PASSWORD,
        newMasterHash: hashSync('cheap-new-key', 4),
        newKdfSalt: KDF_SALT,
        accounts: [{ id: account.id, title: 'cheap', username: '', password: '' }],
      },
    })
    expect(cheapReset.status).toBe(400)

    const accepted = await call('POST', '/api/tools/password/vault/reset', {
      body: {
        oldPassword: OLD_PASSWORD,
        newMasterHash: hashSync('new-key', 10),
        newKdfSalt: KDF_SALT,
        accounts: [{ id: account.id, title: 'new-title', username: '', password: 'new-pass' }],
      },
    })
    expect(accepted.status).toBe(200)

    const resealed = (
      await json<{ ok: boolean; data: Array<{ title: string; password: string }> }>(
        await call('GET', '/api/tools/password/accounts'),
      )
    ).data
    expect(resealed[0]!.title).toBe('new-title')
    expect(resealed[0]!.password).toBe('new-pass')
  })

  it('refuses a reset whose account list is stale instead of leaving old-key rows behind', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    const group = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Keep' } }),
    )).data
    const account = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/accounts', {
        body: { groupId: group.id, title: 'Original', username: '', password: '' },
      }),
    )).data

    const stale = await call('POST', '/api/tools/password/vault/reset', {
      body: {
        oldPassword: OLD_PASSWORD,
        newMasterHash: OLD_HASH,
        newKdfSalt: KDF_SALT,
        // The payload omits the account the server actually has.
        accounts: [{ id: 'someone-else', title: 'x', username: '', password: '' }],
      },
    })
    expect(stale.status).toBe(409)
    expect((await json<{ error: { code: string } }>(stale)).error.code).toBe('conflict')

    const rows = (await json<{ data: Array<{ id: string; title: string }> }>(
      await call('GET', '/api/tools/password/accounts'),
    )).data
    expect(rows).toHaveLength(1)
    expect(rows[0]!.id).toBe(account.id)
    expect(rows[0]!.title).toBe('Original')
  })

  it('resets the master password for a vault larger than the import batch cap', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    const group = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Large' } }),
    )).data
    const first = await call('POST', '/api/tools/password/accounts/import', {
      body: {
        groupId: group.id,
        accounts: Array.from({ length: 500 }, (_, index) => ({ title: `Row ${index}`, sort: index })),
      },
    })
    expect(first.status).toBe(200)
    const second = await call('POST', '/api/tools/password/accounts/import', {
      body: { groupId: group.id, accounts: [{ title: 'Row 500', sort: 500 }] },
    })
    expect(second.status).toBe(200)

    const rows = (await json<{ data: Array<Record<string, unknown>> }>(
      await call('GET', '/api/tools/password/accounts'),
    )).data
    expect(rows).toHaveLength(501)

    const reset = await call('POST', '/api/tools/password/vault/reset', {
      body: {
        oldPassword: OLD_PASSWORD,
        newMasterHash: hashSync('new-key-large', 10),
        newKdfSalt: 'b1b2c3d4e5f60718293a4b5c6d7e8f90',
        accounts: rows.map((row) => ({
          id: row.id,
          title: row.title,
          username: row.username,
          password: row.password,
          link: row.link,
          remark: row.remark,
          totpSecret: row.totpSecret ?? '',
        })),
      },
    })
    expect(reset.status).toBe(200)
  })

  it('rolls the rows back and keeps the old verifier when a large reset fails mid-way', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    const group = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Bulk' } }),
    )).data
    const ids: string[] = []
    for (let index = 0; index < 100; index += 1) {
      const created = (await json<{ data: { id: string } }>(
        await call('POST', '/api/tools/password/accounts', {
          body: { groupId: group.id, title: `Old ${index}`, username: '', password: '' },
        }),
      )).data
      ids.push(created.id)
    }

    const realDb = env.DB
    let batchCalls = 0
    const flakyDb = {
      prepare: realDb.prepare.bind(realDb),
      batch: (statements: D1PreparedStatement[]) => {
        batchCalls += 1
        if (batchCalls === 2) return Promise.reject(new Error('injected reset failure'))
        return realDb.batch(statements)
      },
    } as unknown as D1Database
    env = testBindings(flakyDb, { FILES: env.FILES })

    const reset = await call('POST', '/api/tools/password/vault/reset', {
      body: {
        oldPassword: OLD_PASSWORD,
        newMasterHash: hashSync('unused-new', 10),
        newKdfSalt: KDF_SALT,
        accounts: ids.map((id, index) => ({
          id,
          title: `New ${index}`,
          username: '',
          password: '',
        })),
      },
    })
    expect(reset.status).toBe(500)
    expect(batchCalls).toBeGreaterThanOrEqual(3)

    const unlock = await call('POST', '/api/tools/password/vault/unlock', {
      body: { password: OLD_PASSWORD },
    })
    expect(unlock.status).toBe(200)

    const rows = (await json<{ data: Array<{ title: string }> }>(
      await call('GET', '/api/tools/password/accounts'),
    )).data
    expect(rows.every((row) => row.title.startsWith('Old '))).toBe(true)
  })

  it('erases the vault only when the confirmation literal is sent', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    await call('POST', '/api/tools/password/groups', { body: { name: 'Main' } })

    const noConfirm = await call('POST', '/api/tools/password/vault/wipe', { body: {} })
    expect(noConfirm.status).toBe(400)
    expect((await json<{ data: { hasVault: boolean } }>(await call('GET', '/api/tools/password/vault'))).data.hasVault).toBe(true)

    // A session alone is not enough: the route must refuse without a fresh master-password token.
    const sessionOnly = await call('POST', '/api/tools/password/vault/wipe', {
      body: { confirm: 'delete-all' },
    })
    expect(sessionOnly.status).toBe(401)
    expect((await json<{ error: { code: string } }>(sessionOnly)).error.code).toBe('reauth_required')
    expect((await json<{ data: { hasVault: boolean } }>(await call('GET', '/api/tools/password/vault'))).data.hasVault).toBe(true)

    const wrongPassword = await call('POST', '/api/tools/password/vault/re-auth', {
      body: { password: 'not-the-password', action: 'wipe', targetId: '' },
    })
    expect(wrongPassword.status).toBe(401)

    const wiped = await call('POST', '/api/tools/password/vault/wipe', {
      body: { confirm: 'delete-all' },
      headers: await dangerHeaders(),
    })
    expect(wiped.status).toBe(200)
    expect(await json(await call('GET', '/api/tools/password/vault'))).toEqual({
      ok: true,
      data: { hasVault: false },
    })
    const groups = (await json<{ data: unknown[] }>(await call('GET', '/api/tools/password/groups'))).data
    expect(groups).toEqual([])
  })

  it('leaves a structured audit line for unlock attempts without the password in it', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })

    const lines: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation((message?: unknown) => {
      lines.push(String(message))
    })
    try {
      await call('POST', '/api/tools/password/vault/unlock', { body: { password: 'definitely-wrong' } })
      await call('POST', '/api/tools/password/vault/unlock', { body: { password: OLD_PASSWORD } })
    } finally {
      spy.mockRestore()
    }

    const events = lines
      .filter((line) => line.includes('password-audit'))
      .map((line) => JSON.parse(line) as { scope: string; action: string; userId: string })
    expect(events.map((event) => event.action)).toEqual(['unlock_failed', 'unlock_ok'])
    expect(events[0]!.userId).toBe(USER_A)
    // The whole point of the line is that it can be shipped somewhere else: no secret may ride along.
    expect(lines.join('\n')).not.toContain('definitely-wrong')
    expect(lines.join('\n')).not.toContain(OLD_PASSWORD)
  })
})

describe('Password Manager Groups Routes', () => {
  it('handles group creation, hierarchy, reorder, update, and deletion constraints', async () => {
    // 1. Create root group
    const g1Res = await call('POST', '/api/tools/password/groups', {
      body: { name: 'Social', sort: 1 },
    })
    expect(g1Res.status).toBe(200)
    const g1 = (await json<{ ok: boolean; data: { id: string; name: string; sort: number } }>(g1Res)).data

    // 2. Create child group
    const g2Res = await call('POST', '/api/tools/password/groups', {
      body: { name: 'Chat', parentId: g1.id, sort: 2 },
    })
    expect(g2Res.status).toBe(200)
    const g2 = (await json<{ ok: boolean; data: { id: string; parentId: string } }>(g2Res)).data
    expect(g2.parentId).toBe(g1.id)

    // 3. Create sibling group
    const g3Res = await call('POST', '/api/tools/password/groups', {
      body: { name: 'Finance', sort: 0 },
    })
    const g3 = (await json<{ ok: boolean; data: { id: string } }>(g3Res)).data

    // 4. List groups (sorted by sort ASC, id ASC)
    const listRes = await call('GET', '/api/tools/password/groups')
    const list = (await json<{ ok: boolean; data: Array<{ id: string; name: string }> }>(listRes)).data
    expect(list.map((g) => g.id)).toEqual([g3.id, g1.id, g2.id])

    // 5. Update group
    const updateRes = await call('PUT', `/api/tools/password/groups/${g3.id}`, {
      body: { name: 'Banking' },
    })
    expect(updateRes.status).toBe(200)
    const updated = (await json<{ ok: boolean; data: { name: string } }>(updateRes)).data
    expect(updated.name).toBe('Banking')

    // 6. The unused group-reorder endpoint was removed with the dead client method.
    const reorderRes = await call('PUT', '/api/tools/password/groups/reorder', {
      body: { groups: [{ id: g1.id, sort: 10 }] },
    })
    expect(reorderRes.status).toBe(404)

    // 7. Delete constraint: g1 has subgroup g2 -> must fail
    const delParentRes = await call('DELETE', `/api/tools/password/groups/${g1.id}`)
    expect(delParentRes.status).toBe(400)

    // Create an account in g2
    await call('POST', '/api/tools/password/accounts', {
      body: { groupId: g2.id, title: 'Telegram' },
    })

    // Delete constraint: g2 has accounts -> must fail
    const delAccountGroupRes = await call('DELETE', `/api/tools/password/groups/${g2.id}`)
    expect(delAccountGroupRes.status).toBe(400)

    // Delete g3 (empty): succeeds
    const delEmptyRes = await call('DELETE', `/api/tools/password/groups/${g3.id}`)
    expect(delEmptyRes.status).toBe(200)
  })

  it('stores a group icon and returns it on the next read', async () => {
    const createRes = await call('POST', '/api/tools/password/groups', {
      body: { name: 'Banking', icon: 'bank' },
    })
    const group = (await json<{ ok: boolean; data: { id: string; icon: string } }>(createRes)).data
    expect(group.icon).toBe('bank')

    const updateRes = await call('PUT', `/api/tools/password/groups/${group.id}`, {
      body: { icon: 'secure' },
    })
    expect(updateRes.status).toBe(200)

    const list = (
      await json<{ ok: boolean; data: Array<{ id: string; icon: string }> }>(
        await call('GET', '/api/tools/password/groups'),
      )
    ).data
    expect(list.find((row) => row.id === group.id)?.icon).toBe('secure')

    // Clearing it goes back to the default picture.
    await call('PUT', `/api/tools/password/groups/${group.id}`, { body: { name: 'Banking' } })
    const after = (
      await json<{ ok: boolean; data: Array<{ id: string; icon: string }> }>(
        await call('GET', '/api/tools/password/groups'),
      )
    ).data
    expect(after.find((row) => row.id === group.id)?.icon).toBe('secure')
  })

  it('refuses a parent that does not exist instead of creating an orphan group', async () => {
    const res = await call('POST', '/api/tools/password/groups', {
      body: { name: 'Orphan', parentId: 'no-such-group' },
    })
    expect(res.status).toBe(400)

    const groups = (await json<{ data: unknown[] }>(await call('GET', '/api/tools/password/groups'))).data
    expect(groups).toHaveLength(0)
  })

  it('refuses making a group its own parent or moving it under a descendant', async () => {
    const root = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Root' } }),
    )).data
    const child = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Child', parentId: root.id } }),
    )).data

    const selfRes = await call('PUT', `/api/tools/password/groups/${root.id}`, {
      body: { parentId: root.id },
    })
    expect(selfRes.status).toBe(400)

    // Root under Child would make the two-node chain a cycle and hide both from the tree.
    const cycleRes = await call('PUT', `/api/tools/password/groups/${root.id}`, {
      body: { parentId: child.id },
    })
    expect(cycleRes.status).toBe(400)

    const groups = (
      await json<{ data: Array<{ id: string; parentId: string }> }>(await call('GET', '/api/tools/password/groups'))
    ).data
    expect(groups.find((group) => group.id === root.id)?.parentId).toBe('')
  })

  it('refuses nesting deeper than the server limit', async () => {
    let parentId = ''
    // Seven levels are allowed; the eighth has to be refused by the server, not only by the UI.
    for (let depth = 1; depth <= 7; depth += 1) {
      const res = await call('POST', '/api/tools/password/groups', {
        body: { name: `L${depth}`, parentId },
      })
      expect(res.status, `level ${depth}`).toBe(200)
      parentId = (await json<{ data: { id: string } }>(res)).data.id
    }

    const tooDeep = await call('POST', '/api/tools/password/groups', {
      body: { name: 'L8', parentId },
    })
    expect(tooDeep.status).toBe(400)
  })
})

describe('Password Manager Accounts Routes', () => {
  it('handles account CRUD, filtering by group, reorder, batch moves, batch deletes, and batch import', async () => {
    // Setup 2 groups
    const g1Res = await call('POST', '/api/tools/password/groups', { body: { name: 'Group 1' } })
    const g1 = (await json<{ ok: boolean; data: { id: string } }>(g1Res)).data.id

    const g2Res = await call('POST', '/api/tools/password/groups', { body: { name: 'Group 2' } })
    const g2 = (await json<{ ok: boolean; data: { id: string } }>(g2Res)).data.id

    // Create accounts in Group 1
    const a1Res = await call('POST', '/api/tools/password/accounts', {
      body: {
        groupId: g1,
        title: 'Account 1',
        username: 'user1',
        password: 'pass1-encrypted',
        link: 'https://example.com',
        isFavorite: true,
        sort: 1,
      },
    })
    expect(a1Res.status).toBe(200)
    const a1 = (await json<{ ok: boolean; data: { id: string; isFavorite: boolean } }>(a1Res)).data
    expect(a1.isFavorite).toBe(true)

    const a2Res = await call('POST', '/api/tools/password/accounts', {
      body: {
        groupId: g1,
        title: 'Account 2',
        username: 'user2',
        password: 'pass2-encrypted',
        sort: 2,
      },
    })
    const a2 = (await json<{ ok: boolean; data: { id: string } }>(a2Res)).data

    // Create account in Group 2
    const a3Res = await call('POST', '/api/tools/password/accounts', {
      body: {
        groupId: g2,
        title: 'Account 3',
        username: 'user3',
        password: 'pass3-encrypted',
        sort: 1,
      },
    })
    const a3 = (await json<{ ok: boolean; data: { id: string } }>(a3Res)).data

    // Filter accounts by groupId
    const filterRes = await call('GET', `/api/tools/password/accounts?groupId=${g1}`)
    const filtered = (await json<{ ok: boolean; data: Array<{ id: string }> }>(filterRes)).data
    expect(filtered.map((a) => a.id)).toEqual([a1.id, a2.id])

    // Update account
    const updateRes = await call('PUT', `/api/tools/password/accounts/${a1.id}`, {
      body: { title: 'Account 1 Updated', isFavorite: false },
    })
    expect(updateRes.status).toBe(200)
    const updated = (await json<{ ok: boolean; data: { title: string; isFavorite: boolean } }>(updateRes)).data
    expect(updated.title).toBe('Account 1 Updated')
    expect(updated.isFavorite).toBe(false)

    // Reorder accounts
    const reorderRes = await call('PUT', '/api/tools/password/accounts/reorder', {
      body: {
        accounts: [
          { id: a1.id, sort: 10 },
          { id: a2.id, sort: 5 },
        ],
      },
    })
    expect(reorderRes.status).toBe(200)

    // Batch move a1 and a2 from g1 to g2
    const moveRes = await call('POST', '/api/tools/password/accounts/batch-move', {
      body: { accountIds: [a1.id, a2.id], targetGroupId: g2 },
    })
    expect(moveRes.status).toBe(200)

    const g2AccountsRes = await call('GET', `/api/tools/password/accounts?groupId=${g2}`)
    const g2Accounts = (await json<{ ok: boolean; data: Array<{ id: string }> }>(g2AccountsRes)).data
    expect(g2Accounts.length).toBe(3)

    // Batch import accounts into g1
    const importRes = await call('POST', '/api/tools/password/accounts/import', {
      body: {
        groupId: g1,
        accounts: [
          { title: 'Import 1', username: 'imp1', password: 'pwd' },
          { title: 'Import 2', username: 'imp2', password: 'pwd' },
        ],
      },
    })
    expect(importRes.status).toBe(200)
    const imported = (await json<{ ok: boolean; data: Array<{ id: string; title: string }> }>(importRes)).data
    expect(imported.length).toBe(2)

    // Batch delete
    const batchDelRes = await call('POST', '/api/tools/password/accounts/batch-delete', {
      body: { accountIds: [imported[0].id, imported[1].id] },
    })
    expect(batchDelRes.status).toBe(200)

    // Delete single account
    const delRes = await call('DELETE', `/api/tools/password/accounts/${a3.id}`)
    expect(delRes.status).toBe(200)
  })

  it('rejects a save whose expectedUpdatedAt is stale and accepts the current one', async () => {
    const group = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Lock' } }),
    )).data
    const created = (await json<{ data: { id: string; updatedAt: number } }>(
      await call('POST', '/api/tools/password/accounts', {
        body: { groupId: group.id, title: 'Original' },
      }),
    )).data

    // Another tab already wrote this row: the first tab's stale timestamp must lose, not overwrite.
    const conflicting = await call('PUT', `/api/tools/password/accounts/${created.id}`, {
      body: { title: 'From stale tab', expectedUpdatedAt: created.updatedAt - 1 },
    })
    expect(conflicting.status).toBe(409)
    expect((await json<{ error: { code: string } }>(conflicting)).error.code).toBe('conflict')

    const afterConflict = (
      await json<{ data: Array<{ title: string }> }>(await call('GET', '/api/tools/password/accounts'))
    ).data
    expect(afterConflict[0]!.title).toBe('Original')

    const current = (await json<{ data: { updatedAt: number } }>(
      await call('PUT', `/api/tools/password/accounts/${created.id}`, {
        body: { title: 'From winning tab' },
      }),
    )).data
    const accepted = await call('PUT', `/api/tools/password/accounts/${created.id}`, {
      body: { title: 'Still current', expectedUpdatedAt: current.updatedAt },
    })
    expect(accepted.status).toBe(200)
  })

  it('persists the TOTP secret and keeps it through a re-seal', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    const gRes = await call('POST', '/api/tools/password/groups', { body: { name: 'Main' } })
    const group = (await json<{ ok: boolean; data: { id: string } }>(gRes)).data

    const aRes = await call('POST', '/api/tools/password/accounts', {
      body: {
        groupId: group.id,
        title: 'sealed-title',
        totpSecret: 'sealed-totp',
      },
    })
    const account = (await json<{ ok: boolean; data: { id: string; totpSecret: string } }>(aRes)).data
    expect(account.totpSecret).toBe('sealed-totp')

    // The reset path re-writes every column; a field it does not know about would be dropped.
    const reset = await call('POST', '/api/tools/password/vault/reset', {
      body: {
        oldPassword: OLD_PASSWORD,
        newMasterHash: hashSync('next-key', 10),
        newKdfSalt: KDF_SALT,
        accounts: [
          {
            id: account.id,
            title: 're-sealed-title',
            username: '',
            password: '',
            totpSecret: 'resealed-totp',
          },
        ],
      },
    })
    expect(reset.status).toBe(200)

    const rows = (
      await json<{ ok: boolean; data: Array<{ totpSecret: string }> }>(
        await call('GET', '/api/tools/password/accounts'),
      )
    ).data
    expect(rows[0]!.totpSecret).toBe('resealed-totp')
  })

  it('refuses an account whose group does not exist', async () => {
    const createRes = await call('POST', '/api/tools/password/accounts', {
      body: { groupId: 'no-such-group', title: 'orphan', password: 'x' },
    })
    expect(createRes.status).toBe(400)

    // Moving an existing account into a missing group is refused as well.
    const gRes = await call('POST', '/api/tools/password/groups', { body: { name: 'Real' } })
    const group = (await json<{ ok: boolean; data: { id: string } }>(gRes)).data
    const aRes = await call('POST', '/api/tools/password/accounts', {
      body: { groupId: group.id, title: 'kept' },
    })
    const account = (await json<{ ok: boolean; data: { id: string } }>(aRes)).data
    const moveRes = await call('PUT', `/api/tools/password/accounts/${account.id}`, {
      body: { groupId: 'no-such-group' },
    })
    expect(moveRes.status).toBe(400)

    const list = (
      await json<{ ok: boolean; data: Array<{ id: string; groupId: string }> }>(
        await call('GET', '/api/tools/password/accounts'),
      )
    ).data
    expect(list.find((row) => row.id === account.id)?.groupId).toBe(group.id)
  })

  it('refuses an import larger than the batch cap', async () => {
    const gRes = await call('POST', '/api/tools/password/groups', { body: { name: 'Big' } })
    const group = (await json<{ ok: boolean; data: { id: string } }>(gRes)).data
    const accounts = Array.from({ length: 501 }, (_, index) => ({ title: `t${index}` }))

    const res = await call('POST', '/api/tools/password/accounts/import', {
      body: { groupId: group.id, accounts },
    })
    expect(res.status).toBe(400)

    const stored = (await json<{ data: unknown[] }>(await call('GET', '/api/tools/password/accounts'))).data
    expect(stored).toEqual([])
  })
})

describe('Password Manager Favicon Proxy', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('refuses a private address, a non-host value and a path', async () => {
    for (const domain of ['169.254.169.254', '%2Fetc%2Fpasswd', 'localhost', 'https%3A%2F%2Fx.com']) {
      const res = await call('GET', `/api/tools/password/favicon?domain=${domain}`)
      expect(res.status, domain).toBe(400)
    }
  })

  it('returns the site icon with a private cache header', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })),
    )

    const res = await call('GET', '/api/tools/password/favicon?domain=example.com')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('cache-control')).toContain('private')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
  })

  it('answers 404 when the site says something that is not an image', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })),
    )

    const res = await call('GET', '/api/tools/password/favicon?domain=example.com')
    expect(res.status).toBe(404)
  })

  it('stops reading an oversized icon instead of buffering it whole', async () => {
    let cancelled = false
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) {
        // One 65 KiB chunk: the cap is crossed on the first read, so the second must never happen.
        controller.enqueue(new Uint8Array(65 * 1024))
      },
      cancel() {
        cancelled = true
      },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(oversized, { status: 200, headers: { 'content-type': 'image/png' } })),
    )

    const res = await call('GET', '/api/tools/password/favicon?domain=example.com')
    expect(res.status).toBe(404)
    expect(cancelled).toBe(true)
  })
})

describe('Password Manager Settings Routes', () => {
  it('reads defaults and persists the auto-lock value', async () => {
    const getRes = await call('GET', '/api/tools/password/settings')
    expect(getRes.status).toBe(200)
    const initSettings = (await json<{ ok: boolean; data: { autoLockMinutes: number } }>(getRes)).data
    expect(initSettings.autoLockMinutes).toBe(5)

    const putRes = await call('PUT', '/api/tools/password/settings', {
      body: { autoLockMinutes: 10 },
    })
    expect(putRes.status).toBe(200)
    const saved = (await json<{ ok: boolean; data: { autoLockMinutes: number } }>(putRes)).data
    expect(saved.autoLockMinutes).toBe(10)

    const reread = (await json<{ data: { autoLockMinutes: number } }>(
      await call('GET', '/api/tools/password/settings'),
    )).data
    expect(reread.autoLockMinutes).toBe(10)
  })

  it('no longer exposes the removed WebDAV test endpoint', async () => {
    const res = await call('POST', '/api/tools/password/settings/webdav-test', {
      body: { url: 'https://dav.example.com', username: 'a', password: 'b' },
    })
    expect(res.status).toBe(404)
  })

  it('rejects an expired confirmation token', async () => {
    await call('POST', '/api/tools/password/vault/init', {
      body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT },
    })
    const expired = await issueConfirmToken(OLD_HASH, USER_A, 'backup-restore', 'any', Date.now() - 3 * 60 * 1000)
    const res = await call('POST', '/api/tools/password/backups/any/restore', {
      headers: { 'X-Inkstone-Confirm': expired },
    })
    expect(res.status).toBe(401)
    expect((await json<{ error: { code: string } }>(res)).error.code).toBe('reauth_required')
  })

  it('binds a confirmation token to one action and target and refuses a replay', async () => {
    await call('POST', '/api/tools/password/vault/init', {
      body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT },
    })
    const backup = await seedBackup({
      _backup_info: {
        type: 'inkstone_password_backup',
        version: '1.0.0',
        createTime: 1,
        platform: 'inkstone',
        kdfSalt: KDF_SALT,
        complete: true,
        accountCount: 0,
        schemaVersion: 2,
      },
      data: { groups: [], accounts: [] },
    })
    const token = await issueConfirmToken(OLD_HASH, USER_A, 'backup-restore', backup.id)
    const headers = { 'X-Inkstone-Confirm': token }

    const wrongTarget = await call('DELETE', `/api/tools/password/backups/${backup.id}`, { headers })
    expect(wrongTarget.status).toBe(401)
    expect((await json<{ error: { code: string } }>(wrongTarget)).error.code).toBe('reauth_required')

    expect((await call('POST', `/api/tools/password/backups/${backup.id}/restore`, { headers })).status).toBe(200)
    const replay = await call('POST', `/api/tools/password/backups/${backup.id}/restore`, { headers })
    expect(replay.status).toBe(401)
    expect((await json<{ error: { code: string } }>(replay)).error.code).toBe('reauth_required')
  })
})

describe('Password Manager Backup versioning', () => {
  it('refuses a backup from a newer major version before any row is replaced', async () => {
    const group = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Keep' } }),
    )).data
    await call('POST', '/api/tools/password/accounts', {
      body: { groupId: group.id, title: 'KeepAccount', username: 'u', password: 'p' },
    })

    const backup = await seedBackup({
      _backup_info: {
        type: 'inkstone_password_backup',
        version: '2.0.0',
        createTime: 1,
        platform: 'inkstone',
        kdfSalt: KDF_SALT,
      },
      data: {
        groups: [{ id: 'g1', name: 'New', parentId: '', sort: 0, createdAt: 1, updatedAt: 1 }],
        accounts: [],
      },
    })

    const restoreRes = await call('POST', `/api/tools/password/backups/${backup.id}/restore`, {
      headers: await dangerHeaders('backup-restore', backup.id),
    })
    expect(restoreRes.status).toBe(400)
    expect((await json<{ error: { code: string } }>(restoreRes)).error.code).toBe('unsupported_backup_version')

    const accounts = (await json<{ data: Array<{ title: string }> }>(
      await call('GET', '/api/tools/password/accounts'),
    )).data
    expect(accounts.map((account) => account.title)).toEqual(['KeepAccount'])
  })

  it('refuses a snapshot sealed with another master key instead of filling the vault with unreadable rows', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    const group = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Keep' } }),
    )).data
    await call('POST', '/api/tools/password/accounts', {
      body: { groupId: group.id, title: 'KeepAccount' },
    })

    const payload = {
      _backup_info: {
        type: 'inkstone_password_backup',
        version: '1.0.0',
        createTime: 1,
        platform: 'inkstone',
        kdfSalt: 'ffffffffffffffffffffffffffffffff',
      },
      data: {
        groups: [{ id: 'other-g', name: 'Other', parentId: '', sort: 0, createdAt: 1, updatedAt: 1 }],
        accounts: [
          { id: 'other-a', groupId: 'other-g', title: 'OtherAccount', username: '', password: '', link: '', remark: '', sort: 0, createdAt: 1, updatedAt: 1 },
        ],
      },
    }

    const local = await call('POST', '/api/tools/password/backups/restore-local', {
      body: payload,
      headers: await dangerHeaders('restore-local'),
    })
    expect(local.status).toBe(409)
    expect((await json<{ error: { code: string } }>(local)).error.code).toBe('backup_key_mismatch')

    const after = (await json<{ data: Array<{ title: string }> }>(
      await call('GET', '/api/tools/password/accounts'),
    )).data
    expect(after.map((account) => account.title)).toEqual(['KeepAccount'])
  })

  it('records the current salt on a snapshot it writes', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    const created = await call('POST', '/api/tools/password/backups')
    expect(created.status).toBe(200)
    const backup = (await json<{ data: { id: string } }>(created)).data
    expect(backup).not.toHaveProperty('r2Key')

    const stored = await env.FILES!.get(`tools/password/backup/${USER_A}/${backup.id}.json`)
    expect(stored).toBeTruthy()
    const parsed = JSON.parse(await stored!.text()) as { _backup_info: { kdfSalt?: string } }
    expect(parsed._backup_info.kdfSalt).toBe(KDF_SALT)
  })

  it('restores an uploaded local file only with a fresh confirmation token', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    const group = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Keep' } }),
    )).data
    await call('POST', '/api/tools/password/accounts', {
      body: { groupId: group.id, title: 'KeepAccount' },
    })

    const payload = {
      _backup_info: { type: 'inkstone_password_backup', version: '1.0.0', createTime: 1, platform: 'inkstone', kdfSalt: KDF_SALT },
      data: {
        groups: [{ id: 'local-g', name: 'Local', parentId: '', sort: 0, createdAt: 1, updatedAt: 1 }],
        accounts: [
          { id: 'local-a', groupId: 'local-g', title: 'LocalAccount', username: '', password: '', link: '', remark: '', sort: 0, createdAt: 1, updatedAt: 1 },
        ],
      },
    }

    // No token: the vault must survive and the client needs to know it has to ask for the master
    // password again, so the code is `reauth_required` rather than a generic 401.
    const unguarded = await call('POST', '/api/tools/password/backups/restore-local', { body: payload })
    expect(unguarded.status).toBe(401)
    expect((await json<{ error: { code: string } }>(unguarded)).error.code).toBe('reauth_required')

    const before = (await json<{ data: Array<{ title: string }> }>(
      await call('GET', '/api/tools/password/accounts'),
    )).data
    expect(before.map((account) => account.title)).toEqual(['KeepAccount'])

    const restored = await call('POST', '/api/tools/password/backups/restore-local', {
      body: payload,
      headers: await dangerHeaders('restore-local'),
    })
    expect(restored.status).toBe(200)
    expect((await json<{ data: { accountsCount: number } }>(restored)).data.accountsCount).toBe(1)

    const after = (await json<{ data: Array<{ title: string }> }>(
      await call('GET', '/api/tools/password/accounts'),
    )).data
    expect(after.map((account) => account.title)).toEqual(['LocalAccount'])
  })
})

describe('Password Manager Backups & Export Routes', () => {
  it('refuses to restore a snapshot whose references do not resolve', async () => {
    const backup = await seedBackup({
      _backup_info: {
        type: 'inkstone_password_backup',
        version: '1.0.0',
        createTime: 1,
        platform: 'inkstone',
        kdfSalt: KDF_SALT,
        complete: true,
        accountCount: 1,
        schemaVersion: 2,
      },
      data: {
        groups: [],
        accounts: [{ id: 'a-1', groupId: 'no-such-group', title: 'x' }],
      },
    })

    const restoreRes = await call('POST', `/api/tools/password/backups/${backup.id}/restore`, {
      body: {},
      headers: await dangerHeaders('backup-restore', backup.id),
    })
    expect(restoreRes.status).toBe(400)
    const stored = (await json<{ data: unknown[] }>(await call('GET', '/api/tools/password/accounts'))).data
    expect(stored).toEqual([])
  })
  it('refuses a backup with duplicate account ids without touching the current vault', async () => {
    const keepGroup = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Keep' } }),
    )).data
    await call('POST', '/api/tools/password/accounts', {
      body: { groupId: keepGroup.id, title: 'KeepAccount', username: 'u', password: 'p' },
    })

    const backup = await seedBackup({
      _backup_info: {
        type: 'inkstone_password_backup',
        version: '1.0.0',
        createTime: 1,
        platform: 'inkstone',
        kdfSalt: KDF_SALT,
        complete: true,
        accountCount: 2,
        schemaVersion: 2,
      },
      data: {
        groups: [{ id: 'g1', name: 'Bulk', parentId: '', sort: 0, createdAt: 1, updatedAt: 1 }],
        accounts: [
          { id: 'dup', groupId: 'g1', title: 'a', username: '', password: '', link: '', remark: '', sort: 0, createdAt: 1, updatedAt: 1 },
          { id: 'dup', groupId: 'g1', title: 'b', username: '', password: '', link: '', remark: '', sort: 1, createdAt: 1, updatedAt: 1 },
        ],
      },
    })

    const restoreRes = await call('POST', `/api/tools/password/backups/${backup.id}/restore`, {
      headers: await dangerHeaders('backup-restore', backup.id),
    })
    expect(restoreRes.status).toBe(400)

    const accounts = (await json<{ data: Array<{ title: string }> }>(
      await call('GET', '/api/tools/password/accounts'),
    )).data
    expect(accounts.map((account) => account.title)).toEqual(['KeepAccount'])
  })

  it('restores the same snapshot twice without duplicating rows', async () => {
    const backup = await seedBackup({
      _backup_info: {
        type: 'inkstone_password_backup',
        version: '1.0.0',
        createTime: 1,
        platform: 'inkstone',
        kdfSalt: KDF_SALT,
        complete: true,
        accountCount: 1,
        schemaVersion: 2,
      },
      data: {
        groups: [{ id: 'g1', name: 'Only', parentId: '', sort: 0, createdAt: 1, updatedAt: 1 }],
        accounts: [
          { id: 'a1', groupId: 'g1', title: 'OnlyAccount', username: 'u', password: 'p', link: '', remark: '', sort: 0, createdAt: 1, updatedAt: 1 },
        ],
      },
    })

    const firstHeaders = await dangerHeaders('backup-restore', backup.id)
    const secondHeaders = { 'X-Inkstone-Confirm': await issueConfirmToken(OLD_HASH, USER_A, 'backup-restore', backup.id) }
    expect((await call('POST', `/api/tools/password/backups/${backup.id}/restore`, { headers: firstHeaders })).status).toBe(200)
    expect((await call('POST', `/api/tools/password/backups/${backup.id}/restore`, { headers: secondHeaders })).status).toBe(200)

    const accounts = (await json<{ data: unknown[] }>(await call('GET', '/api/tools/password/accounts'))).data
    const groups = (await json<{ data: unknown[] }>(await call('GET', '/api/tools/password/groups'))).data
    expect(accounts).toHaveLength(1)
    expect(groups).toHaveLength(1)
  })

  it('writes the pre-restore snapshot back when a large restore fails in a later chunk', async () => {
    const keepGroup = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Keep' } }),
    )).data
    await call('POST', '/api/tools/password/accounts', {
      body: { groupId: keepGroup.id, title: 'KeepAccount', username: 'u', password: 'p' },
    })

    const accounts = Array.from({ length: 100 }, (_, index) => ({
      id: `bulk-${index}`,
      groupId: 'g1',
      title: `Bulk ${index}`,
      username: '',
      password: '',
      link: '',
      remark: '',
      sort: index,
      createdAt: 1,
      updatedAt: 1,
    }))
    const backup = await seedBackup({
      _backup_info: {
        type: 'inkstone_password_backup',
        version: '1.0.0',
        createTime: 1,
        platform: 'inkstone',
        kdfSalt: KDF_SALT,
        complete: true,
        accountCount: accounts.length,
        schemaVersion: 2,
      },
      data: {
        groups: [{ id: 'g1', name: 'Bulk', parentId: '', sort: 0, createdAt: 1, updatedAt: 1 }],
        accounts,
      },
    })

    // Mint the confirmation token before swapping the database: re-auth spends a rate-limit write,
    // which is itself a `batch` and would otherwise be the call the injected failure hits.
    const headers = await dangerHeaders('backup-restore', backup.id)

    // Let the first chunk land, then fail the second one: the rollback path must put the original
    // rows back rather than leaving a half-restored vault. Batch 1 is the restore rate-limit write,
    // batches 2 and 3 are the 90 + 10 upsert chunks, batch 4 is the rollback.
    const r2 = env.FILES!
    const realDb = env.DB
    let batchCalls = 0
    const flakyDb = {
      prepare: realDb.prepare.bind(realDb),
      batch: (statements: D1PreparedStatement[]) => {
        batchCalls += 1
        if (batchCalls === 3) return Promise.reject(new Error('injected D1 failure'))
        return realDb.batch(statements)
      },
    } as unknown as D1Database
    env = testBindings(flakyDb, { FILES: r2 })

    const restoreRes = await call('POST', `/api/tools/password/backups/${backup.id}/restore`, {
      headers,
    })
    expect(restoreRes.status).toBe(500)
    expect(batchCalls).toBeGreaterThanOrEqual(4)

    const restoredAccounts = (await json<{ data: Array<{ title: string }> }>(
      await call('GET', '/api/tools/password/accounts'),
    )).data
    const restoredGroups = (await json<{ data: Array<{ name: string }> }>(
      await call('GET', '/api/tools/password/groups'),
    )).data
    expect(restoredAccounts.map((account) => account.title)).toEqual(['KeepAccount'])
    expect(restoredGroups.map((group) => group.name)).toEqual(['Keep'])
  })

  it('reads an absent backup body as "back up everything" and refuses one it cannot parse', async () => {
    const gRes = await call('POST', '/api/tools/password/groups', { body: { name: 'NoBodyGroup' } })
    const g = (await json<{ ok: boolean; data: { id: string } }>(gRes)).data
    await call('POST', '/api/tools/password/accounts', {
      body: { groupId: g.id, title: 'NoBodyAccount', username: 'u', password: 'p' },
    })

    const emptyRes = await call('POST', '/api/tools/password/backups')
    expect(emptyRes.status).toBe(200)

    // A truncated upload used to be caught and defaulted, so the caller that meant "back up this subset"
    // got a full snapshot instead. The route cannot honour a body it cannot read, so it says so.
    const brokenRes = await app.fetch(
      new Request('http://localhost/api/tools/password/backups', {
        method: 'POST',
        headers: { 'x-test-user': USER_A, 'X-Inkstone-Client': '1', 'content-type': 'application/json' },
        body: '{"type":"manual"',
      }),
      env,
    )
    expect(brokenRes.status).toBe(400)

    const afterBroken = await call('GET', '/api/tools/password/backups')
    const listed = await json<{ ok: boolean; data: Array<{ id: string }> }>(afterBroken)
    expect(listed.data).toHaveLength(1)
  })

  it('ignores client-supplied snapshot data and rejects a bad filename', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    const created = await call('POST', '/api/tools/password/backups', {
      body: {
        type: 'manual',
        filename: 'my-snapshot.json',
        data: {
          _backup_info: { type: 'inkstone_password_backup', version: '1.0.0', complete: true, accountCount: 99 },
          data: { groups: [], accounts: [{ id: 'injected', title: 'Injected' }] },
        },
      },
    })
    expect(created.status).toBe(200)
    const backup = (await json<{ data: { id: string; filename: string; accountCount?: number } }>(created)).data
    expect(backup.filename).toBe('my-snapshot.json')
    const stored = await env.FILES!.get(`tools/password/backup/${USER_A}/${backup.id}.json`)
    const parsed = JSON.parse(await stored!.text()) as {
      _backup_info: { accountCount: number }
      data: { accounts: Array<{ id: string }> }
    }
    expect(parsed._backup_info.accountCount).toBe(0)
    expect(parsed.data.accounts).toEqual([])

    const badName = await call('POST', '/api/tools/password/backups', {
      body: { filename: 'bad\nname' },
    })
    expect(badName.status).toBe(400)
    const tooLong = await call('POST', '/api/tools/password/backups', {
      body: { filename: 'a'.repeat(121) },
    })
    expect(tooLong.status).toBe(400)
  })

  it('creates backup in R2, lists backups, restores and deletes one', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    // 1. Create a group and account
    const gRes = await call('POST', '/api/tools/password/groups', { body: { name: 'BackupGroup' } })
    const g = (await json<{ ok: boolean; data: { id: string } }>(gRes)).data

    const aRes = await call('POST', '/api/tools/password/accounts', {
      body: { groupId: g.id, title: 'BackupAccount', username: 'user', password: 'pwd' },
    })
    const a = (await json<{ ok: boolean; data: { id: string } }>(aRes)).data

    // 2. Create backup
    const backupRes = await call('POST', '/api/tools/password/backups', {
      body: { type: 'manual' },
    })
    expect(backupRes.status).toBe(200)
    const backup = (await json<{ ok: boolean; data: { id: string; filename: string } }>(backupRes)).data
    const r2Key = `tools/password/backup/${USER_A}/${backup.id}.json`
    expect(backup).not.toHaveProperty('r2Key')

    // Verify backup in R2
    const storedObj = await env.FILES!.get(r2Key)
    expect(storedObj).toBeTruthy()
    const storedText = await storedObj!.text()
    expect(storedText).toContain('BackupAccount')

    // 3. List backups
    const listRes = await call('GET', '/api/tools/password/backups')
    expect(listRes.status).toBe(200)
    const list = (await json<{ ok: boolean; data: Array<{ id: string }> }>(listRes)).data
    expect(list.length).toBe(1)
    expect(list[0].id).toBe(backup.id)
    expect(list[0]).not.toHaveProperty('r2Key')

    // 4. Modify data (delete account and group)
    await call('DELETE', `/api/tools/password/accounts/${a.id}`)
    await call('DELETE', `/api/tools/password/groups/${g.id}`)

    const emptyAccs = (await json<{ ok: boolean; data: unknown[] }>(await call('GET', '/api/tools/password/accounts'))).data
    expect(emptyAccs.length).toBe(0)

    // 5. Restore from backup (the master password is required again)
    const headers = await dangerHeaders('backup-restore', backup.id)
    const restoreRes = await call('POST', `/api/tools/password/backups/${backup.id}/restore`, { headers })
    expect(restoreRes.status).toBe(200)
    const restoreData = await json<{ ok: boolean; data: { groupsCount: number; accountsCount: number } }>(restoreRes)
    expect(restoreData.data.groupsCount).toBe(1)
    expect(restoreData.data.accountsCount).toBe(1)

    // Verify restored
    const restoredAccs = (await json<{ ok: boolean; data: Array<{ title: string }> }>(await call('GET', '/api/tools/password/accounts'))).data
    expect(restoredAccs.length).toBe(1)
    expect(restoredAccs[0].title).toBe('BackupAccount')

    // 6. Delete backup
    const deleteHeaders = await dangerHeaders('backup-delete', backup.id)
    const delBackupRes = await call('DELETE', `/api/tools/password/backups/${backup.id}`, { headers: deleteHeaders })
    expect(delBackupRes.status).toBe(200)
    expect(await env.FILES!.get(r2Key)).toBeNull()

    // 7. Plaintext exports no longer have a server route, and no plaintext object is written.
    const exportRes = await call('POST', '/api/tools/password/export', {
      body: { type: 'txt', content: 'Password: secret' },
    })
    expect(exportRes.status).toBe(404)
    const bucket = env.FILES as TestR2Bucket
    expect([...bucket.objects.keys()].filter((key) => key.startsWith('tools/password/txt/'))).toEqual([])
    expect([...bucket.objects.keys()].filter((key) => key.startsWith('tools/password/csv/'))).toEqual([])

    // 8. When R2 is unavailable, returns 503
    const envNoR2 = testBindings(makeD1(sqlite))
    const noR2Res = await app.fetch(
      new Request('http://localhost/api/tools/password/backups', {
        method: 'POST',
        headers: { 'x-test-user': USER_A, 'X-Inkstone-Client': '1' },
      }),
      envNoR2,
    )
    expect(noR2Res.status).toBe(503)
  })

  it('exports a complete local snapshot from the server and refuses a truncated one on restore', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    const group = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Big' } }),
    )).data
    const imported = await call('POST', '/api/tools/password/accounts/import', {
      body: {
        groupId: group.id,
        accounts: Array.from({ length: 150 }, (_, index) => ({ title: `Row ${index}`, sort: index })),
      },
    })
    expect(imported.status).toBe(200)

    const exported = await call('GET', '/api/tools/password/backups/local-export')
    expect(exported.status).toBe(200)
    const snapshot = (await json<{ data: { _backup_info: Record<string, unknown>; data: { groups: unknown[]; accounts: unknown[] } } }>(exported)).data
    expect(snapshot._backup_info.complete).toBe(true)
    expect(snapshot._backup_info.accountCount).toBe(150)
    expect(snapshot._backup_info.schemaVersion).toBe(2)
    expect(snapshot._backup_info.kdfSalt).toBe(KDF_SALT)
    expect(snapshot.data.accounts).toHaveLength(150)

    // A hand-edited/truncated file still claims 150 rows: restore must stop before replacing anything.
    const truncated = {
      ...snapshot,
      data: { ...snapshot.data, accounts: snapshot.data.accounts.slice(0, 100) },
    }
    const headers = await dangerHeaders('restore-local')
    const refused = await call('POST', '/api/tools/password/backups/restore-local', {
      body: truncated,
      headers,
    })
    expect(refused.status).toBe(400)
    expect((await json<{ error: { message: string } }>(refused)).error.message).toContain('incomplete')

    const after = (await json<{ data: { items: unknown[] } }>(
      await call('GET', '/api/tools/password/accounts?limit=10'),
    )).data
    const all = await call('GET', '/api/tools/password/accounts')
    expect((await json<{ data: unknown[] }>(all)).data).toHaveLength(150)
    expect(after.items).toHaveLength(10)
  })

  it('throttles backup restores instead of letting one account hammer R2 and D1', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    // The budget is spent before the record lookup, so a missing id still consumes an attempt.
    for (let attempt = 1; attempt <= 30; attempt += 1) {
      const headers = {
        'X-Inkstone-Confirm': await issueConfirmToken(OLD_HASH, USER_A, 'backup-restore', 'missing'),
      }
      const res = await call('POST', '/api/tools/password/backups/missing/restore', { headers })
      expect(res.status, `attempt ${attempt}`).toBe(404)
    }

    const lastHeaders = {
      'X-Inkstone-Confirm': await issueConfirmToken(OLD_HASH, USER_A, 'backup-restore', 'missing'),
    }
    const throttled = await call('POST', '/api/tools/password/backups/missing/restore', { headers: lastHeaders })
    expect(throttled.status).toBe(429)
    expect((await json<{ error: { code: string } }>(throttled)).error.code).toBe('too_many_attempts')
  })
})

describe('Password Manager Security Log', () => {
  it('records unlock, re-auth and refused confirmations without any secret in the row', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })

    await call('POST', '/api/tools/password/vault/unlock', { body: { password: 'definitely-wrong' } })
    await call('POST', '/api/tools/password/vault/unlock', { body: { password: OLD_PASSWORD } })
    // A destructive call without a token must leave a "refused" line behind, not silence.
    expect((await call('DELETE', '/api/tools/password/backups/missing')).status).toBe(401)
    const headers = await dangerHeaders()

    const res = await call('GET', '/api/tools/password/audit?limit=50')
    expect(res.status).toBe(200)
    const entries = (await json<{ data: Array<{ action: string; detail: unknown; createdAt: number }> }>(res)).data
    const actions = entries.map((entry) => entry.action)
    expect(actions).toContain('unlock_failed')
    expect(actions).toContain('unlock_ok')
    expect(actions).toContain('reauth_ok')
    expect(actions).toContain('confirm_rejected')
    expect(entries.every((entry) => typeof entry.createdAt === 'number')).toBe(true)

    const serialized = JSON.stringify(entries)
    expect(serialized).not.toContain(OLD_PASSWORD)
    expect(serialized).not.toContain('definitely-wrong')
  })

  it('clears the history on a wipe but keeps the wipe itself as the one remaining line', async () => {
    await call('POST', '/api/tools/password/vault/init', { body: { masterHash: OLD_HASH, kdfSalt: KDF_SALT } })
    const headers = await dangerHeaders()

    const wiped = await call('POST', '/api/tools/password/vault/wipe', {
      body: { confirm: 'delete-all' },
      headers,
    })
    expect(wiped.status).toBe(200)

    const entries = (
      await json<{ data: Array<{ action: string }> }>(await call('GET', '/api/tools/password/audit'))
    ).data
    expect(entries.map((entry) => entry.action)).toEqual(['wipe_ok'])
  })
})

describe('Password Manager Account Paging', () => {
  it('walks the vault with a keyset cursor without repeating or skipping a row', async () => {
    const group = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Page' } }),
    )).data
    const rows = Array.from({ length: 250 }, (_, index) => ({
      title: `Account ${String(index).padStart(3, '0')}`,
      sort: index,
    }))
    expect(
      (await call('POST', '/api/tools/password/accounts/import', {
        body: { groupId: group.id, accounts: rows },
      })).status,
    ).toBe(200)

    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const res = await call('GET', `/api/tools/password/accounts?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
      expect(res.status).toBe(200)
      const page = (await json<{ data: { items: Array<{ id: string; sort: number }>; nextCursor: string | null } }>(res)).data
      expect(page.items.length).toBeLessThanOrEqual(100)
      seen.push(...page.items.map((item) => item.id))
      cursor = page.nextCursor ?? undefined
      pages += 1
    } while (cursor)

    expect(pages).toBe(3)
    expect(seen).toHaveLength(250)
    expect(new Set(seen).size).toBe(250)
  })

  it('filters by group and refuses a cursor it did not issue', async () => {
    const first = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'One' } }),
    )).data
    const second = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Two' } }),
    )).data
    await call('POST', '/api/tools/password/accounts/import', {
      body: { groupId: first.id, accounts: [{ title: 'A' }, { title: 'B' }] },
    })

    const filtered = (
      await json<{ data: { items: Array<{ groupId: string }> } }>(
        await call('GET', `/api/tools/password/accounts?limit=50&groupId=${first.id}`),
      )
    ).data.items
    expect(filtered).toHaveLength(2)
    expect(filtered.every((item) => item.groupId === first.id)).toBe(true)

    const empty = (
      await json<{ data: { items: unknown[] } }>(
        await call('GET', `/api/tools/password/accounts?limit=50&groupId=${second.id}`),
      )
    ).data.items
    expect(empty).toEqual([])

    const bogus = await call('GET', '/api/tools/password/accounts?limit=10&cursor=not-a-cursor')
    expect(bogus.status).toBe(400)
  })

  it('reports each group total so a paged list can still label the tree', async () => {
    const group = (await json<{ data: { id: string } }>(
      await call('POST', '/api/tools/password/groups', { body: { name: 'Counts' } }),
    )).data
    await call('POST', '/api/tools/password/accounts/import', {
      body: { groupId: group.id, accounts: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] },
    })

    const groups = (
      await json<{ data: Array<{ id: string; accountCount?: number }> }>(
        await call('GET', '/api/tools/password/groups'),
      )
    ).data
    // The client only holds one page of rows, so counting them locally would say "0" or the page
    // size; the total has to come from the server.
    expect(groups.find((row) => row.id === group.id)?.accountCount).toBe(3)
  })
})

describe('Password Manager Verifier Cost Tiers', () => {
  function storedHash(user = USER_A): string {
    const row = sqlite
      .prepare('SELECT master_hash FROM tools_password_vault WHERE user_id = ?')
      .get(user) as { master_hash: string } | undefined
    if (!row) throw new Error('no vault row')
    return row.master_hash
  }

  function storedTarget(user = USER_A): number | null {
    const row = sqlite
      .prepare('SELECT verifier_cost FROM tools_password_settings WHERE user_id = ?')
      .get(user) as { verifier_cost: number } | undefined
    return row ? row.verifier_cost : null
  }

  function auditActions(user = USER_A): string[] {
    return (
      sqlite
        .prepare('SELECT action FROM tools_password_audit WHERE user_id = ? ORDER BY created_at ASC')
        .all(user) as Array<{ action: string }>
    ).map((row) => row.action)
  }

  async function initAt(hash: string): Promise<void> {
    expect(
      (
        await call('POST', '/api/tools/password/vault/init', {
          body: { masterHash: hash, kdfSalt: KDF_SALT },
        })
      ).status,
    ).toBe(200)
  }

  it('moves a stronger tier in the background and only then swaps the stored digest', async () => {
    await initAt(OLD_HASH)
    const res = await call('POST', '/api/tools/password/settings/verifier', {
      body: { cost: 12, password: OLD_PASSWORD },
    })
    expect(res.status).toBe(200)
    const data = (await json<{ data: { applied: string; storedCost: number; targetCost: number } }>(res)).data
    expect(data.applied).toBe('deferred')
    expect(data.targetCost).toBe(12)

    // The response goes out while the row still holds the old digest: a killed isolate can only lose
    // the upgrade, never the ability to unlock.
    expect(verifierCostFromHash(storedHash())).toBe(10)
    expect(storedTarget()).toBe(12)

    await flushBackground()
    expect(verifierCostFromHash(storedHash())).toBe(12)

    const unlock = await call('POST', '/api/tools/password/vault/unlock', {
      body: { password: OLD_PASSWORD },
    })
    expect(unlock.status).toBe(200)

    const actions = auditActions()
    expect(actions).toContain('verifier_target_changed')
    expect(actions).toContain('verifier_retargeted')
  })

  it('applies a cheaper tier before the response', async () => {
    await initAt(hashSync(OLD_PASSWORD, 12))
    expect(verifierCostFromHash(storedHash())).toBe(12)

    const res = await call('POST', '/api/tools/password/settings/verifier', {
      body: { cost: 4, password: OLD_PASSWORD },
    })
    expect(res.status).toBe(200)
    const data = (await json<{ data: { applied: string } }>(res)).data
    // Downgrading is milliseconds of work, and "takes effect immediately" is what the reader picked it for.
    expect(data.applied).toBe('immediate')
    expect(verifierCostFromHash(storedHash())).toBe(4)
    expect(storedTarget()).toBe(4)
    expect(
      (await call('POST', '/api/tools/password/vault/unlock', { body: { password: OLD_PASSWORD } })).status,
    ).toBe(200)
  })

  it('refuses a tier it does not know and a wrong master password', async () => {
    await initAt(OLD_HASH)

    const unknown = await call('POST', '/api/tools/password/settings/verifier', {
      body: { cost: 7, password: OLD_PASSWORD },
    })
    expect(unknown.status).toBe(400)

    const wrong = await call('POST', '/api/tools/password/settings/verifier', {
      body: { cost: 12, password: 'not-it' },
    })
    expect(wrong.status).toBe(401)
    expect((await json<{ error: { code: string } }>(wrong)).error.code).toBe('wrong_password')

    // Nothing changed, and the attempt is in the log next to the other refused password checks.
    expect(verifierCostFromHash(storedHash())).toBe(10)
    expect(storedTarget()).toBeNull()
    expect(auditActions()).toContain('verifier_switch_failed')
  })

  it('finishes a drifted tier on the next successful unlock', async () => {
    await initAt(OLD_HASH)
    // A switch that recorded its target but never got to rebuild the digest: the unlock has to
    // repair that instead of leaving the two values disagreeing forever.
    sqlite
      .prepare(
        `INSERT INTO tools_password_settings (user_id, auto_lock_minutes, verifier_cost, verifier_samples, verifier_measured_at, updated_at)
         VALUES (?, 5, 12, '{}', 0, 1)`,
      )
      .run(USER_A)

    const unlock = await call('POST', '/api/tools/password/vault/unlock', {
      body: { password: OLD_PASSWORD },
    })
    expect(unlock.status).toBe(200)
    expect(verifierCostFromHash(storedHash())).toBe(10)

    await flushBackground()
    expect(verifierCostFromHash(storedHash())).toBe(12)
    expect(auditActions()).toContain('verifier_retargeted')
    // The measurement the settings screen shows comes from this deployment's own verify.
    const settings = (await json<{ data: { verifierSamples: Record<string, number>; verifierStoredCost: number } }>(
      await call('GET', '/api/tools/password/settings'),
    )).data
    expect(settings.verifierStoredCost).toBe(12)
    expect(settings.verifierSamples['12']).toBeGreaterThan(0)
  })

  it('puts the target back when the upgrade fails and leaves a record of it', async () => {
    await initAt(OLD_HASH)
    const spy = vi
      .spyOn(PasswordStore.prototype, 'retargetVerifier')
      .mockRejectedValueOnce(new ApiError(500, 'verifier_unusable', 'the rebuilt digest did not verify'))
    try {
      const res = await call('POST', '/api/tools/password/settings/verifier', {
        body: { cost: 12, password: OLD_PASSWORD },
      })
      expect(res.status).toBe(200)
      await flushBackground()

      expect(verifierCostFromHash(storedHash())).toBe(10)
      expect(storedTarget()).toBe(10)
      expect(auditActions()).toContain('verifier_retarget_failed')
    } finally {
      spy.mockRestore()
    }
  })
})

describe('Password Manager Breach Lookup', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('forwards exactly the five-character prefix and returns suffix counts', async () => {
    const requested: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requested.push(String(url))
        return new Response(
          [
            '0018A45C4D1DEF81644B54AB7F969B88D65:1',
            '00D4F6E8FA6EECAD2A3AA415EEC418D38EC:0',
            'not-a-line',
          ].join('\n'),
          { status: 200, headers: { 'content-type': 'text/plain' } },
        )
      }),
    )

    const res = await call('GET', '/api/tools/password/breach?prefix=5baa6')
    expect(res.status).toBe(200)
    const entries = (await json<{ data: Array<{ suffix: string; count: number }> }>(res)).data
    // The padded zero line is dropped; only real hits remain.
    expect(entries).toEqual([{ suffix: '0018A45C4D1DEF81644B54AB7F969B88D65', count: 1 }])
    expect(requested).toEqual(['https://api.pwnedpasswords.com/range/5BAA6'])
  })

  it('refuses anything that is not five hex characters before calling upstream', async () => {
    const fetchSpy = vi.fn(async () => new Response('', { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)

    for (const prefix of ['', '5BAA', '5BAA67', 'ZZZZZ', '5BAA6%20']) {
      const res = await call('GET', `/api/tools/password/breach?prefix=${encodeURIComponent(prefix)}`)
      expect(res.status, prefix).toBe(400)
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('answers 503 and writes no prefix anywhere when the upstream is down', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))))
    const logs: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation((message?: unknown) => {
      logs.push(String(message))
    })
    try {
      const res = await call('GET', '/api/tools/password/breach?prefix=5BAA6')
      expect(res.status).toBe(503)
      expect((await json<{ error: { code: string } }>(res)).error.code).toBe('hibp_unavailable')
    } finally {
      spy.mockRestore()
    }
    // The prefix is a fragment of a password hash: it must not appear in a log line or an audit row.
    expect(logs.join('\n')).not.toContain('5BAA6')
    const audit = (await json<{ data: Array<{ detail: unknown }> }>(
      await call('GET', '/api/tools/password/audit'),
    )).data
    expect(JSON.stringify(audit)).not.toContain('5BAA6')
  })

  it('throttles lookups per account', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))

    for (let attempt = 1; attempt <= 60; attempt += 1) {
      const res = await call('GET', '/api/tools/password/breach?prefix=5BAA6')
      expect(res.status, `attempt ${attempt}`).toBe(200)
    }
    const throttled = await call('GET', '/api/tools/password/breach?prefix=5BAA6')
    expect(throttled.status).toBe(429)
  })
})
