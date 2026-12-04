// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { initializeDatabase, SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import {
  WEBSSH_AI_SUMMARY_SCHEMA_STATEMENTS,
  WEBSSH_FORWARD_SCHEMA_STATEMENTS,
  WEBSSH_HOST_EGRESS_STATEMENTS,
  WEBSSH_REQUIRED_COLUMNS,
  WEBSSH_REQUIRED_INDEXES,
  WEBSSH_REQUIRED_TABLES,
  WEBSSH_SCHEMA_STATEMENTS,
  WEBSSH_SESSION_REGION_STATEMENTS,
  WEBSSH_SECRET_LIFECYCLE_STATEMENTS,
} from '../src/worker/webssh/schema'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync

function tables(): Set<string> {
  const rows = sqlite.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>
  return new Set(rows.map((row) => row.name))
}

function indexes(): Set<string> {
  const rows = sqlite.prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`).all() as Array<{ name: string }>
  return new Set(rows.map((row) => row.name))
}

function columns(table: string): Set<string> {
  const rows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  return new Set(rows.map((row) => row.name))
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  await initializeDatabase(testBindings(makeD1(sqlite)))
})

describe('the WebSSH tables', () => {
  it('are owned by migration 298 and not duplicated in the boot statements', () => {
    const migration = SCHEMA_MIGRATIONS.find((candidate) => candidate.version === 298)
    expect(migration?.statements).toEqual(WEBSSH_SCHEMA_STATEMENTS)
    for (const statement of WEBSSH_SCHEMA_STATEMENTS) {
      expect(SCHEMA_STATEMENTS.some((candidate) => candidate.includes(statement.slice(0, 60)))).toBe(false)
    }
  })

  it('are extended by migration 304 with the forward rule table', () => {
    const migration = SCHEMA_MIGRATIONS.find((candidate) => candidate.version === 304)
    expect(migration?.statements).toEqual(WEBSSH_FORWARD_SCHEMA_STATEMENTS)
  })

  it('create every declared table', () => {
    const present = tables()
    for (const table of WEBSSH_REQUIRED_TABLES) expect(present.has(table)).toBe(true)
    expect(WEBSSH_REQUIRED_TABLES).toHaveLength(17)
  })

  it('own the AI handoff table in migration 313, not in the boot statements', () => {
    const migration = SCHEMA_MIGRATIONS.find((candidate) => candidate.version === 313)
    expect(migration?.statements).toEqual(WEBSSH_AI_SUMMARY_SCHEMA_STATEMENTS)
    for (const statement of WEBSSH_AI_SUMMARY_SCHEMA_STATEMENTS) {
      expect(SCHEMA_STATEMENTS.some((candidate) => candidate.includes(statement.slice(0, 60)))).toBe(false)
    }
  })

  it('create every declared index', () => {
    const present = indexes()
    for (const index of WEBSSH_REQUIRED_INDEXES) expect(present.has(index)).toBe(true)
  })

  it('carry every column the boot checks for', () => {
    for (const [table, required] of Object.entries(WEBSSH_REQUIRED_COLUMNS)) {
      const present = columns(table)
      for (const column of required) expect(present.has(column), `${table}.${column}`).toBe(true)
    }
  })

  it('scope every tenant-owned table to a user', () => {
    for (const table of WEBSSH_REQUIRED_TABLES) {
      expect(columns(table).has('user_id'), table).toBe(true)
    }
  })

  it('keeps two accounts from reading the same host rows', () => {
    const insert = sqlite.prepare(
      `INSERT INTO webssh_hosts (
         user_id, id, name, name_folded, host, port, username, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 22, 'root', 1, 1)`,
    )
    insert.run('user-a', 'host-a', 'Alpha', 'alpha', 'alpha.example.com')
    insert.run('user-b', 'host-b', 'Beta', 'beta', 'beta.example.com')
    const count = (userId: string) => sqlite
      .prepare(`SELECT COUNT(*) AS n FROM webssh_hosts WHERE user_id = ?`)
      .get(userId) as { n: number }
    expect(count('user-a').n).toBe(1)
    expect(count('user-b').n).toBe(1)
    const ids = sqlite
      .prepare(`SELECT id FROM webssh_hosts WHERE user_id = ? ORDER BY id`)
      .all('user-a') as Array<{ id: string }>
    expect(ids.map((row) => row.id)).toEqual(['host-a'])
  })

  it('extends hosts and sessions with egress placements in migrations 318 and 319', () => {
    expect(SCHEMA_MIGRATIONS.find((migration) => migration.version === 318)?.statements)
      .toEqual(WEBSSH_HOST_EGRESS_STATEMENTS)
    expect(SCHEMA_MIGRATIONS.find((migration) => migration.version === 319)?.statements)
      .toEqual(WEBSSH_SESSION_REGION_STATEMENTS)
  })

  it('cleans soft-deleted secrets and enforces one active trusted host key', () => {
    sqlite.prepare(
      `INSERT INTO webssh_credentials (user_id, id, label, password_ciphertext, created_at, updated_at, deleted_at)
       VALUES ('user-a', 'credential-a', 'old', 'v1.secret', 1, 1, 2)`,
    ).run()
    sqlite.prepare(
      `INSERT INTO webssh_keys
         (user_id, id, label, algorithm, public_key, fingerprint, private_key_ciphertext, passphrase_ciphertext,
          created_at, updated_at, deleted_at)
       VALUES ('user-a', 'key-a', 'old', 'ssh-ed25519', '', 'SHA256:old', 'v1.private', 'v1.pass', 1, 1, 2)`,
    ).run()
    const insertTrusted = sqlite.prepare(
      `INSERT INTO webssh_host_keys
         (user_id, host_id, algorithm, fingerprint, first_seen_at, last_seen_at, trusted_at)
       VALUES ('user-a', 'host-a', 'ssh-ed25519', ?, 1, 1, ?)`,
    )
    sqlite.exec('DROP INDEX IF EXISTS idx_webssh_host_keys_one_trusted')
    insertTrusted.run('SHA256:one', 1)
    insertTrusted.run('SHA256:two', 2)
    for (const statement of WEBSSH_SECRET_LIFECYCLE_STATEMENTS) sqlite.exec(statement)
    expect(sqlite.prepare('SELECT password_ciphertext FROM webssh_credentials WHERE id = ?').get('credential-a'))
      .toEqual({ password_ciphertext: '' })
    expect(sqlite.prepare('SELECT private_key_ciphertext, passphrase_ciphertext, fingerprint FROM webssh_keys WHERE id = ?').get('key-a'))
      .toEqual({ private_key_ciphertext: '', passphrase_ciphertext: '', fingerprint: 'deleted:key-a' })
    expect(sqlite.prepare(
      `SELECT COUNT(*) AS count FROM webssh_host_keys
        WHERE user_id = 'user-a' AND host_id = 'host-a' AND trusted_at IS NOT NULL AND revoked_at IS NULL`,
    ).get()).toEqual({ count: 1 })
    expect(() => sqlite.prepare(
      `INSERT INTO webssh_host_keys
         (user_id, host_id, algorithm, fingerprint, first_seen_at, last_seen_at, trusted_at)
       VALUES ('user-a', 'host-a', 'ssh-ed25519', 'SHA256:three', 1, 1, 3)`,
    ).run()).toThrow()
  })

  it('keeps the numbered ledger unique and every lane migration represented once', () => {
    const versions = SCHEMA_MIGRATIONS.map((migration) => migration.version)
    expect(new Set(versions).size).toBe(versions.length)
    // Mainline migrations stay on their published numbers; chat reliability appends 542–551 after them.
    // The project tables append 385–396 after this lane's own block; later migrations add assistant,
    // email, query indexes, properties, webhooks, task reminders, attachment encryption, CloudDrive remediation, all-day to-dos, calendar reliability, subscription remediation, project collaboration, server-side RSS reading, reader sync/storage, imgbed production hardening, ScriptsHub remediation, Memos remediation, Blog remediation and the Xget cache counters through 573.
    expect(Math.max(...versions)).toBe(573)
    const laneVersions = versions.filter((version) => version >= 298 && version <= 317)
    expect(Math.max(...laneVersions)).toBe(317)
    expect(versions.filter((version) => version === 298)).toHaveLength(1)
    for (const version of [301, 304, 313, 314, 315, 316, 317, 318, 319, 320, 321, 322, 323, 324, 325, 326, 327, 328, 329, 340, 350, 360, 380, 381, 382, 383, 384, 511, 520, 521, 522, 535, 536, 537, 538, 539, 540, 541, 542, 543, 544, 545, 546, 547, 548, 549, 550, 551, 552, 553, 554, 555, 556, 557, 558, 559, 560, 561, 562, 563, 564, 565, 566, 567, 568, 569, 570, 571, 572, 573]) {

      expect(versions.filter((entry) => entry === version)).toHaveLength(1)
    }
  })
})
