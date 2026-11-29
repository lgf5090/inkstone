// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'

const USER = '0123456789abcdefghjkmnpqrs'

describe('conversation list index', () => {
  it('matches the active-list filter and keyset order', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(SCHEMA_STATEMENTS.join(';'))
    db.prepare(`WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM seq WHERE x < 10000)
      INSERT INTO chat_conversations (user_id, id, title, pinned, archived, ephemeral, created_at, updated_at)
      SELECT ?, printf('%026d', x), 'Thread ' || x, x % 2, x % 3 = 0, 0, x, x FROM seq`).run(USER)
    const plan = db.prepare(`EXPLAIN QUERY PLAN
      SELECT id FROM chat_conversations c
       WHERE user_id = ? AND ephemeral = 0 AND archived = 0
       ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT 100`).all(USER) as { detail: string }[]
    expect(plan.map((row) => row.detail).join(' ')).toContain('idx_chat_conversations_active')
    expect(db.prepare(`SELECT id FROM chat_conversations c
       WHERE user_id = ? AND ephemeral = 0 AND archived = 0
       ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT 100`).all(USER)).toHaveLength(100)
    db.close()
  })
})
