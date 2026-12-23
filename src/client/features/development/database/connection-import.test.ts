import { describe, expect, it } from 'vitest'
import { parseConnectionExport } from './connection-import'

describe('parseConnectionExport', () => {
  it('parses DBeaver data-sources.json and classifies drivers', () => {
    const parsed = parseConnectionExport(JSON.stringify({
      connections: {
        one: { name: 'prod-turso', driver: 'libsql_jdbc', configuration: { url: 'jdbc:libsql://db.turso.io', password: 'secret-token' } },
        two: { name: 'local', driver: 'sqlite_jdbc', configuration: { url: 'jdbc:sqlite:/tmp/app.db' } },
        three: { name: 'pg', driver: 'postgres-jdbc', configuration: { host: 'db.local', port: '5432', database: 'main', password: 'pw' } },
        four: { name: 'no-token', driver: 'libsql_jdbc', configuration: { url: 'libsql://db.turso.io' } },
      },
    }))
    expect(parsed.format).toBe('dbeaver')
    expect(parsed.entries).toHaveLength(4)
    expect(parsed.entries[0]).toMatchObject({ kind: 'turso', url: 'libsql://db.turso.io', token: 'secret-token' })
    expect(parsed.entries[1]).toMatchObject({ kind: 'unsupported', reason: 'sqlite_local' })
    expect(parsed.entries[2]).toMatchObject({ kind: 'unsupported', reason: 'unsupported_driver' })
    expect(parsed.entries[3]).toMatchObject({ kind: 'unsupported', reason: 'missing_token' })
  })

  it('parses Navicat XML connections and marks non-Turso drivers unsupported', () => {
    const parsed = parseConnectionExport('<Connections><Connection ConnectionName="mysql &amp; prod" ConnType="MySQL" Host="127.0.0.1" /><Connection ConnectionName="local" ConnType="SQLite" Database="/tmp/a.db" /></Connections>')
    expect(parsed.format).toBe('navicat')
    expect(parsed.entries).toHaveLength(2)
    expect(parsed.entries[0]).toMatchObject({ name: 'mysql & prod', kind: 'unsupported', reason: 'unsupported_driver' })
    expect(parsed.entries[1]).toMatchObject({ kind: 'unsupported', reason: 'sqlite_local' })
  })

  it('returns no entries for malformed input', () => {
    expect(parseConnectionExport('').entries).toEqual([])
    expect(parseConnectionExport('{broken').entries).toEqual([])
    expect(parseConnectionExport('hello').format).toBe('unknown')
  })
})