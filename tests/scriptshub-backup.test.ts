// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import type { ExecutionContext } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BACKUP_SCRIPTSHUB_NAME, parseMarkdownBackupManifest } from '../src/shared/backup-format'
import { createZip } from '../src/shared/zip'
import { SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { transferRoutes } from '../src/worker/routes/transfer'
import { buildJsonExport, buildSnapshot, materializeSnapshot } from '../src/worker/backup/snapshot'
import {
  SCRIPTSHUB_BACKUP_VERSION,
  applyBackupScriptsHub,
  readBackupScriptsHub,
} from '../src/worker/scriptshub/backup'
import type { AppBindings, Env } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'

const USER = 'user-alice'
const OTHER = 'user-bob'
const FOLDER = '00000000000000000000000001'
const TAG = '00000000000000000000000002'
const SNIPPET = '00000000000000000000000003'
const FILE = '00000000000000000000000004'
const REVISION = '00000000000000000000000005'
const PUBLICATION = '00000000000000000000000006'
const ASSET = '00000000000000000000000007'
const OLD = '00000000000000000000000008'
const TABLES = [
  'scriptshub_folders', 'scriptshub_tags', 'scriptshub_snippets', 'scriptshub_files',
  'scriptshub_snippet_tags', 'scriptshub_revisions', 'scriptshub_publications', 'scriptshub_assets',
] as const

const mocks = vi.hoisted(() => ({ userId: 'user-alice' }))
vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', mocks.userId)
    await next()
  },
}))
vi.mock('../src/worker/lib/lease', () => ({
  acquireLease: vi.fn(async () => Object.assign(async () => {}, { renew: async () => true })),
}))

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('*', async (c, next) => {
  c.set('database', { ftsEnabled: false })
  await next()
})
app.route('/api', transferRoutes)

let sqlite: DatabaseSync
let bucket: TestR2Bucket
let env: Env

function account(id: string): void {
  sqlite.prepare(`INSERT INTO users (id, username, password_hash, login, name, role, settings, created_at, last_seen_at)
    VALUES (?, ?, 'h', ?, '', 'member', '{}', 1, 1)`).run(id, id, id)
}

function insert(table: string, values: Record<string, string | number | null>): void {
  const columns = Object.keys(values)
  sqlite.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
    .run(...columns.map((column) => values[column]))
}

async function seed(): Promise<void> {
  insert('scriptshub_folders', { user_id: USER, id: FOLDER, name: 'Ops', position: 0, created_at: 1, updated_at: 2 })
  insert('scriptshub_tags', { user_id: USER, id: TAG, name: 'shell', created_at: 1, updated_at: 2 })
  insert('scriptshub_snippets', {
    user_id: USER, id: SNIPPET, title: 'Disk usage', description: 'Inspect disks', folder_id: FOLDER,
    language: 'shell', source_url: 'https://example.com/script', notes: 'Run as root', is_favorite: 1,
    is_pinned: 1, is_deprecated: 0, copy_count: 4, download_count: 3, rev: 2, row_version: 2,
    file_count: 1, char_count: 5, preview: 'df -h', created_at: 1, updated_at: 2, last_used_at: 3,
  })
  insert('scriptshub_files', {
    user_id: USER, id: FILE, snippet_id: SNIPPET, name: 'disk.sh', language: 'shell', content: 'df -h',
    position: 0, created_at: 1, updated_at: 2,
  })
  insert('scriptshub_snippet_tags', { user_id: USER, snippet_id: SNIPPET, tag_id: TAG })
  insert('scriptshub_revisions', {
    user_id: USER, snippet_id: SNIPPET, version: 1, title: 'Disk usage', description: 'Inspect disks',
    files_json: JSON.stringify([{ id: FILE, name: 'disk.sh', language: 'shell', content: 'df -h' }]),
    file_count: 1, char_count: 5, diff_stat: '+df -h', source: 'save', is_protected: 1, created_at: 1,
  })
  insert('scriptshub_publications', {
    user_id: USER, id: PUBLICATION, snippet_id: SNIPPET, file_id: FILE, path: 'ops/disk.sh', is_enabled: 1,
    visibility: 'token', allow_versions: 1, token_hash: 'never-export-this-token-hash', expires_at: null,
    short_slug: 'disk', created_at: 1, updated_at: 2, last_served_at: 3,
  })
  const bytes = new TextEncoder().encode('asset bytes')
  const key = `scriptshub/files/${USER}/${ASSET}.txt`
  await bucket.put(key, bytes)
  insert('scriptshub_assets', {
    user_id: USER, id: ASSET, snippet_id: SNIPPET, file_name: 'proof.txt', content_type: 'text/plain',
    byte_size: bytes.length, r2_key: key, created_at: 1,
  })
  insert('scriptshub_events', { user_id: USER, id: REVISION, kind: 'view', status: 200, at: 1 })
  insert('scriptshub_copy_events', { user_id: USER, id: REVISION, snippet_id: SNIPPET, at: 1 })
  insert('scriptshub_snippets', {
    user_id: USER, id: OLD, title: 'Old snippet', created_at: 1, updated_at: 1,
  })
}

function rows(table: string, userId = USER): Array<Record<string, unknown>> {
  return sqlite.prepare(`SELECT * FROM ${table} WHERE user_id = ? ORDER BY rowid`).all(userId) as Array<Record<string, unknown>>
}

function clear(): void {
  for (const table of TABLES) sqlite.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(USER)
}

async function snapshotText(): Promise<string> {
  const text = await readBackupScriptsHub(env, USER)
  if (text === null) throw new Error('Expected a ScriptsHub backup')
  return text
}

async function request(form: FormData, bindings: AppBindings['Bindings'] = env): Promise<Response> {
  const tasks: Promise<unknown>[] = []
  const ctx: ExecutionContext = { waitUntil: (task) => { tasks.push(task) }, passThroughOnException: () => {}, props: {} }
  const response = await app.request('/api/import', { method: 'POST', body: form as BodyInit }, bindings, ctx)
  await Promise.all(tasks)
  return response
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  const migration = SCHEMA_MIGRATIONS.find((entry) => entry.version === 483)
  expect(migration, 'migration 483 must create the restore staging table').toBeDefined()
  for (const statement of migration!.statements) sqlite.exec(statement)
  account(USER)
  account(OTHER)
  bucket = testR2Bucket()
  env = testBindings(makeD1(sqlite), { FILES: bucket })
  mocks.userId = USER
})

describe('ScriptsHub backup documents', () => {
  it('round-trips every owned table, embeds asset bytes and excludes events', async () => {
    await seed()
    const before = Object.fromEntries(TABLES.map((table) => [table, rows(table)]))
    const text = await snapshotText()
    const document = JSON.parse(text) as {
      format: string; version: number; tables: Record<string, Array<Record<string, unknown>>>; missingAssets: string[]
    }
    expect(document.format).toBe('inkstone-scriptshub-backup')
    expect(document.version).toBe(SCRIPTSHUB_BACKUP_VERSION)
    expect(Object.keys(document.tables).sort()).toEqual([...TABLES].sort())
    expect(document.tables.scriptshub_assets[0]).toMatchObject({ id: ASSET, data: expect.any(String) })
    expect(text).not.toContain('never-export-this-token-hash')
    expect(document.missingAssets).toEqual([])

    clear()
    const summary = await applyBackupScriptsHub(env, USER, text)
    expect(summary.missingAssets).toEqual([])
    expect(rows('scriptshub_snippets')).toEqual(before.scriptshub_snippets)
    expect(rows('scriptshub_files')).toEqual(before.scriptshub_files)
    expect(rows('scriptshub_revisions')).toEqual(before.scriptshub_revisions)
    expect(rows('scriptshub_snippet_tags')).toEqual(before.scriptshub_snippet_tags)
    expect(rows('scriptshub_folders')).toEqual(before.scriptshub_folders)
    expect(rows('scriptshub_tags')).toEqual(before.scriptshub_tags)
    expect(rows('scriptshub_publications')[0]).toMatchObject({
      id: PUBLICATION, is_enabled: 0, token_hash: null, short_slug: null,
    })
    const restoredAsset = rows('scriptshub_assets')[0]!
    expect(restoredAsset).toMatchObject({ id: ASSET, byte_size: 11, r2_key: `scriptshub/files/${USER}/${ASSET}.txt` })
    expect(new TextDecoder().decode(await (await bucket.get(String(restoredAsset.r2_key)))!.arrayBuffer())).toBe('asset bytes')
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_restore_stage').get()).toEqual({ n: 0 })
  })

  it('recomputes revision statistics from the snapshot instead of trusting the archive', async () => {
    await seed()
    const document = JSON.parse(await snapshotText()) as { tables: { scriptshub_revisions: Array<Record<string, unknown>> } }
    document.tables.scriptshub_revisions[0]!.file_count = 32
    document.tables.scriptshub_revisions[0]!.char_count = 999999
    clear()
    await applyBackupScriptsHub(env, USER, document)
    expect(rows('scriptshub_revisions')[0]).toMatchObject({ file_count: 1, char_count: 5 })
  })

  it('round-trips protected history beyond the ordinary revision cap', async () => {
    await seed()
    const insert = sqlite.prepare(`INSERT INTO scriptshub_revisions
      (user_id, snippet_id, version, title, description, files_json, file_count, char_count, diff_stat, source, is_protected, created_at)
      VALUES (?, ?, ?, 'Disk usage', '', ?, 1, 5, '{}', 'save', 1, ?)`)
    for (let version = 2; version <= 101; version += 1) {
      insert.run(USER, SNIPPET, version, JSON.stringify([{ id: FILE, name: 'disk.sh', language: 'shell', content: 'df -h' }]), version)
    }
    const text = await snapshotText()
    clear()
    await applyBackupScriptsHub(env, USER, text)
    expect(rows('scriptshub_revisions')).toHaveLength(101)
    expect(rows('scriptshub_revisions').every((revision) => revision.is_protected === 1)).toBe(true)
  })

  it('lists missing attachment bytes without inventing an asset', async () => {
    await seed()
    const key = String(rows('scriptshub_assets')[0]!.r2_key)
    await bucket.delete(key)
    const text = await snapshotText()
    const document = JSON.parse(text) as { missingAssets: string[] }
    expect(document.missingAssets).toEqual([ASSET])
    clear()
    const summary = await applyBackupScriptsHub(env, USER, text)
    expect(summary.missingAssets).toEqual([ASSET])
    expect(rows('scriptshub_assets')).toEqual([])
  })

  it('enforces the 40 MB attachment budget and names every omitted asset', async () => {
    await seed()
    const large = new Uint8Array(31 * 1024 * 1024)
    for (let index = 0; index < 2; index += 1) {
      const id = `0000000000000000000000001${index}`
      const key = `scriptshub/files/${USER}/${id}.bin`
      await bucket.put(key, large)
      insert('scriptshub_assets', {
        user_id: USER, id, snippet_id: SNIPPET, file_name: `${id}.bin`, content_type: 'application/octet-stream',
        byte_size: large.length, r2_key: key, created_at: 1,
      })
    }
    const text = await snapshotText()
    const document = JSON.parse(text) as { tables: { scriptshub_assets: Array<{ id: string; data?: string }> }; missingAssets: string[] }
    expect(document.tables.scriptshub_assets.filter((asset) => asset.data !== undefined)).toHaveLength(2)
    expect(document.missingAssets).toHaveLength(1)
  })

  it.each([
    ['bad JSON', 'not json'],
    ['wrong version', JSON.stringify({ format: 'inkstone-scriptshub-backup', version: 99, tables: {} })],
    ['missing tables', JSON.stringify({ format: 'inkstone-scriptshub-backup', version: 1 })],
  ])('rejects %s before touching existing data', async (_label, text) => {
    await seed()
    const before = rows('scriptshub_snippets')
    await expect(applyBackupScriptsHub(env, USER, text)).rejects.toThrow()
    expect(rows('scriptshub_snippets')).toEqual(before)
  })

  it('rejects dangling references, invalid ids and forged asset bytes', async () => {
    await seed()
    const original = JSON.parse(await snapshotText()) as { tables: Record<string, Array<Record<string, unknown>>> }
    for (const mutate of [
      (doc: typeof original) => { doc.tables.scriptshub_files![0]!.snippet_id = OLD + 'x' },
      (doc: typeof original) => { doc.tables.scriptshub_files![0]!.id = '../escape' },
      (doc: typeof original) => { doc.tables.scriptshub_assets![0]!.data = 'not base64' },
      (doc: typeof original) => { doc.tables.scriptshub_publications![0]!.file_id = FOLDER },
    ]) {
      const document = structuredClone(original)
      mutate(document)
      const before = rows('scriptshub_snippets')
      await expect(applyBackupScriptsHub(env, USER, JSON.stringify(document))).rejects.toThrow()
      expect(rows('scriptshub_snippets')).toEqual(before)
    }
  })

  it('removes an earlier R2 write when a later asset upload fails', async () => {
    await seed()
    const secondId = '00000000000000000000000009'
    const secondBytes = new TextEncoder().encode('second asset')
    const secondKey = `scriptshub/files/${USER}/${secondId}.txt`
    await bucket.put(secondKey, secondBytes)
    insert('scriptshub_assets', {
      user_id: USER, id: secondId, snippet_id: SNIPPET, file_name: 'second.txt', content_type: 'text/plain',
      byte_size: secondBytes.length, r2_key: secondKey, created_at: 1,
    })
    const text = await snapshotText()
    const firstKey = `scriptshub/files/${USER}/${ASSET}.txt`
    clear()
    await bucket.delete([firstKey, secondKey])
    const originalPut = bucket.put.bind(bucket)
    let writes = 0
    bucket.put = async (...args: Parameters<typeof bucket.put>) => {
      writes += 1
      if (writes === 2) throw new Error('injected second asset failure')
      return originalPut(...args)
    }
    await expect(applyBackupScriptsHub(env, USER, text)).rejects.toThrow(/injected second/)
    expect(await bucket.get(firstKey)).toBeNull()
    expect(rows('scriptshub_assets')).toEqual([])
  })

  it('keeps all old rows when the final D1 batch fails', async () => {
    await seed()
    const text = await snapshotText()
    const before = Object.fromEntries(TABLES.map((table) => [table, rows(table)]))
    const db = makeD1(sqlite)
    const batch = db.batch.bind(db)
    let finalBatchSeen = false
    db.batch = async (statements) => {
      if (statements.length === 16) {
        finalBatchSeen = true
        throw new Error('injected final batch failure')
      }
      return batch(statements)
    }
    await expect(applyBackupScriptsHub({ ...env, DB: db }, USER, text)).rejects.toThrow(/injected/)
    expect(finalBatchSeen).toBe(true)
    expect(Object.fromEntries(TABLES.map((table) => [table, rows(table)]))).toEqual(before)
  })
})

describe('ScriptsHub in whole-site exports', () => {
  it('carries scriptshub.json and restores a ZIP through the transfer route', async () => {
    await seed()
    const files = await materializeSnapshot(await buildSnapshot(env, USER))
    const section = files.find((file) => file.path === BACKUP_SCRIPTSHUB_NAME)
    expect(section).toBeDefined()
    const manifest = parseMarkdownBackupManifest(JSON.parse(new TextDecoder().decode(
      files.find((file) => file.path === 'manifest.json')!.body,
    )))
    expect(manifest?.scriptshub).toMatchObject({ path: BACKUP_SCRIPTSHUB_NAME, bytes: section!.body.byteLength })

    const zip = createZip(files.map((file) => ({ path: file.path, data: file.body })))
    clear()
    const form = new FormData()
    form.append('file', new File([new Uint8Array(zip).buffer], 'backup.zip', { type: 'application/zip' }))
    const response = await request(form)
    expect(response.status).toBe(200)
    expect(rows('scriptshub_snippets').map((row) => row.id)).toEqual([SNIPPET, OLD])
    expect(rows('scriptshub_publications')[0]).toMatchObject({ is_enabled: 0, token_hash: null, short_slug: null })
  })

  it('carries ScriptsHub in JSON ExportBundle and restores it through the transfer route', async () => {
    await seed()
    const bytes = await buildJsonExport(env, USER)
    const bundle = JSON.parse(new TextDecoder().decode(bytes)) as { scriptshub?: { tables: Record<string, unknown[]> } }
    expect(bundle.scriptshub?.tables.scriptshub_snippets).toHaveLength(2)
    clear()
    const form = new FormData()
    form.append('file', new File([new Uint8Array(bytes).buffer], 'inkstone-export.json', { type: 'application/json' }))
    const response = await request(form)
    expect(response.status).toBe(200)
    expect(rows('scriptshub_snippets').map((row) => row.id)).toEqual([SNIPPET, OLD])
    expect(rows('scriptshub_assets')).toHaveLength(1)
  })

  it('omits the optional sections for an account with no ScriptsHub data', async () => {
    const files = await materializeSnapshot(await buildSnapshot(env, USER))
    expect(files.some((file) => file.path === BACKUP_SCRIPTSHUB_NAME)).toBe(false)
    const bundle = JSON.parse(new TextDecoder().decode(await buildJsonExport(env, USER))) as { scriptshub?: unknown }
    expect(bundle.scriptshub).toBeUndefined()
  })
})
