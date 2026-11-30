// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { BLOG_COMMENT_SCHEMA_STATEMENTS } from '../src/worker/blog/schema'
import { listApprovedComments } from '../src/worker/blog/comments'
import { makeD1 } from './doubles/d1-sqlite'

describe('approved blog comment pagination', () => {
  it('pages root comments and attaches only their approved replies', async () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const statement of BLOG_COMMENT_SCHEMA_STATEMENTS) sqlite.exec(statement)
    const insert = sqlite.prepare(
      `INSERT INTO blog_comments
         (id, user_id, post_id, parent_id, author_name, author_email_hash, author_url, content,
          status, ip_hash, user_agent_hash, created_at, updated_at, deleted_at)
       VALUES (?, 'u1', 'p1', ?, 'Reader', '', '', ?, 'approved', '', '', ?, ?, NULL)`,
    )
    for (let index = 0; index < 25; index += 1) insert.run(`root-${index}`, null, `Root ${index}`, index, index)
    insert.run('reply-0', 'root-0', 'Reply to first', 30, 30)
    insert.run('reply-24', 'root-24', 'Reply to last', 31, 31)
    sqlite.prepare("UPDATE blog_comments SET status = 'pending' WHERE id = 'root-1'").run()
    const db = makeD1(sqlite) as unknown as D1Database

    const first = await listApprovedComments(db, 'u1', 'p1', 1, 20)
    expect(first).toMatchObject({ total: 24, page: 1, limit: 20 })
    expect(first.items).toHaveLength(20)
    expect(first.items[0]?.replies.map((reply) => reply.id)).toEqual(['reply-0'])
    const second = await listApprovedComments(db, 'u1', 'p1', 2, 20)
    expect(second.items).toHaveLength(4)
    expect(second.items.at(-1)?.replies.map((reply) => reply.id)).toEqual(['reply-24'])
  })
})
