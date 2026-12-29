// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicStore } from '../src/worker/music/store'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import { SCHEMA_MIGRATIONS_7 } from '../src/worker/db/schema-migrations-7'

describe('music history local day convention', () => {
  it('records the client timezone offset and summarizes by the caller local day', async () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
    for (const migration of SCHEMA_MIGRATIONS_7) {
      for (const statement of migration.statements) {
        try { sqlite.exec(statement) } catch { /* schema may already contain the column */ }
      }
    }
    const db = makeD1(sqlite)
    const store = new MusicStore(db, 'u1')
    const track = await store.upsertTrack({ provider: 'upload', providerId: 'p1', title: 'Song', format: 'mp3', size: 1 })
    const playedAt = Date.UTC(2026, 0, 1, 16, 30)
    await store.recordHistory({ trackId: track.id, playedAt, durationPlayed: 30000, timezoneOffset: 480 })
    const row = await db.prepare('SELECT day, timezone_offset FROM music_history WHERE user_id = ?1').bind('u1').first<{ day: string; timezone_offset: number }>()
    expect(row).toEqual({ day: '2026-01-02', timezone_offset: 480 })
    const summary = await store.historySummary(480)
    expect(summary.days[0]?.date).toBe('2026-01-02')
    expect(summary.totalPlays).toBe(1)
    expect(SCHEMA_MIGRATIONS_7.some((migration) => migration.statements.some((statement) => statement.includes('timezone_offset')))).toBe(true)
    expect(testBindings(db)).toBeTruthy()
    sqlite.close()
  })
})