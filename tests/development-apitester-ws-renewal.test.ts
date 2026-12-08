// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { WS_IDLE_TIMEOUT_MS } from '../src/shared/development/api-tester/limits'
import { renewSession } from '../src/worker/development/api-tester/ws'
import { makeD1 } from './doubles/d1-sqlite'
import { DatabaseSync } from 'node:sqlite'
import { DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS, DEVELOPMENT_APITESTER_WS_SESSION_SCHEMA_STATEMENTS } from '../src/worker/development/api-tester/schema'

const USER = 'user-renew'
const SESSION = '01m99dahkt0sam38qx3kvew1s1'

function seed(expiresAt: number) {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS) sqlite.exec(statement)
  for (const statement of DEVELOPMENT_APITESTER_WS_SESSION_SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite
    .prepare('INSERT INTO development_apitester_ws_sessions (id, user_id, expires_at) VALUES (?, ?, ?)')
    .run(SESSION, USER, expiresAt)
  return { sqlite, db: makeD1(sqlite) }
}

function expiryOf(sqlite: DatabaseSync): number {
  const row = sqlite
    .prepare('SELECT expires_at FROM development_apitester_ws_sessions WHERE id = ?')
    .get(SESSION) as { expires_at: number } | undefined
  return Number(row?.expires_at ?? 0)
}

describe('renewing a live WebSocket session', () => {
  it('pushes the row past the idle window so the cap keeps counting it', async () => {
    const stale = Date.now() - 1
    const { sqlite, db } = seed(stale)

    const renewedAt = await renewSession(db, USER, SESSION, 0)

    expect(renewedAt).toBeGreaterThan(0)
    expect(expiryOf(sqlite)).toBeGreaterThan(Date.now())
    expect(expiryOf(sqlite)).toBeLessThanOrEqual(Date.now() + WS_IDLE_TIMEOUT_MS)
    sqlite.close()
  })

  it('writes nothing inside the throttle window', async () => {
    const { sqlite, db } = seed(Date.now() + 1_000)
    const justNow = Date.now()

    const renewedAt = await renewSession(db, USER, SESSION, justNow)

    expect(renewedAt).toBe(justNow)
    expect(expiryOf(sqlite)).toBeLessThan(Date.now() + WS_IDLE_TIMEOUT_MS)
    sqlite.close()
  })

  it('leaves another reader row alone', async () => {
    const { sqlite, db } = seed(Date.now() + 1_000)
    sqlite
      .prepare('INSERT INTO development_apitester_ws_sessions (id, user_id, expires_at) VALUES (?, ?, ?)')
      .run('01m99dahkt0sam38qx3kvew1s2', 'someone-else', 1)

    await renewSession(db, USER, SESSION, 0)

    const other = sqlite
      .prepare('SELECT expires_at FROM development_apitester_ws_sessions WHERE id = ?')
      .get('01m99dahkt0sam38qx3kvew1s2') as { expires_at: number }
    expect(other.expires_at).toBe(1)
    sqlite.close()
  })
})
