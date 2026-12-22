// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/worker/app'
import { createSession } from '../src/worker/lib/session-store'
import { CLIENT_HEADER, LEGACY_SESSION_COOKIE } from '../src/shared/constants'
import type { Env } from '../src/worker/env'
import type { ProjectBoard } from '../src/shared/project/model'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const app = createApp()
let sqlite: DatabaseSync
let env: Env
let token = ''

beforeAll(async () => {
  sqlite = new DatabaseSync(':memory:')
  env = testBindings(makeD1(sqlite, { maxBoundParameters: 100 }))
  await app.fetch(new Request('http://localhost/api/health'), env)
  const now = Date.now()
  sqlite.prepare(
    `INSERT INTO users (id, username, password_hash, login, name, role, created_at, last_seen_at)
     VALUES ('alice', 'alice', 'hash', 'alice', 'alice', 'member', ?, ?)`,
  ).run(now, now)
  token = await createSession(env.DB, 'alice')
})

beforeEach(() => {
  sqlite.exec(`DELETE FROM project_properties; DELETE FROM project_board_members; DELETE FROM project_boards;
    DELETE FROM project_cards; DELETE FROM project_card_values; DELETE FROM project_views;
    DELETE FROM project_card_contents; DELETE FROM project_comments; DELETE FROM project_card_versions;
    DELETE FROM project_activity; DELETE FROM project_activity_changes; DELETE FROM project_write_receipts;
    DELETE FROM project_automations; DELETE FROM project_todo_links; DELETE FROM project_card_relations`)
})

const pid = (n: number) => `p${String(n).padStart(26, '0')}`

function countingDb(inner: D1Database): { db: D1Database, counter: { queries: number } } {
  const counter = { queries: 0 }
  const nativeStatements = new WeakMap<D1PreparedStatement, D1PreparedStatement>()
  const wrap = (native: D1PreparedStatement): D1PreparedStatement => {
    const wrapped = {
      bind(...values: unknown[]) {
        return wrap(native.bind(...values))
      },
      async first<T = unknown>(): Promise<T | null> {
        counter.queries += 1
        return native.first<T>()
      },
      async all<T = unknown>(): Promise<D1Result<T>> {
        counter.queries += 1
        return native.all<T>()
      },
      async run<T = unknown>(): Promise<D1Result<T>> {
        counter.queries += 1
        return native.run<T>()
      },
      async raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]> {
        counter.queries += 1
        return native.raw<T>(options)
      },
    } as unknown as D1PreparedStatement
    nativeStatements.set(wrapped, native)
    return wrapped
  }
  const db = {
    prepare: (sql: string) => wrap(inner.prepare(sql)),
    batch: async <T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> => {
      counter.queries += 1
      return inner.batch<T>(statements.map((statement) => nativeStatements.get(statement) ?? statement))
    },
    exec: async (sql: string) => {
      counter.queries += 1
      return inner.exec(sql)
    },
    dump: async () => {
      counter.queries += 1
      return inner.dump()
    },
  } as unknown as D1Database
  return { db, counter }
}

async function request(targetEnv: Env, method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { Cookie: `${LEGACY_SESSION_COOKIE}=${token}` }
  if (method !== 'GET') headers[CLIENT_HEADER] = '1'
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  return app.fetch(new Request(`http://localhost/api/project${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  }), targetEnv)
}

describe('project D1 query budget', () => {
  it('applies a 200-card batch patch without per-card query amplification', async () => {
    const boardResponse = await request(env, 'POST', '/boards', {
      title: 'Scale', cardProperties: [{ id: pid(1), name: 'Note', type: 'text', options: [] }, { id: pid(2), name: 'Tag', type: 'text', options: [] }],
    })
    expect(boardResponse.status).toBe(201)
    const board = ((await boardResponse.json()) as { board: ProjectBoard }).board
    const now = Date.now()
    const insertCard = sqlite.prepare(
      `INSERT INTO project_cards (id, board_id, parent_id, title, icon, is_template, content_order, content_order_revision, recurrence,
        recurrence_source_id, completed_at, created_by, modified_by, create_at, update_at, delete_at)
       VALUES (?, ?, '', ?, '', 0, '[]', 0, NULL, NULL, NULL, 'alice', 'alice', ?, ?, 0)`,
    )
    const insertValue = sqlite.prepare('INSERT INTO project_card_values (card_id, property_id, value, updated_at) VALUES (?, ?, ?, ?)')
    const cardIds: string[] = []
    for (let index = 0; index < 200; index += 1) {
      const id = `c${String(index).padStart(26, '0')}`
      cardIds.push(id)
      insertCard.run(id, board.id, `Card ${index}`, now + index, now + index)
      insertValue.run(id, pid(1), `before-${index}`, now)
    }
    const updates = cardIds.map((id, index) => ({
      id,
      patch: { title: `Renamed ${index}`, values: { [pid(1)]: `after-${index}` } },
    }))

    const { db, counter } = countingDb(env.DB)
    const countedEnv = testBindings(db)
    const patchResponse = await request(countedEnv, 'PATCH', `/boards/${board.id}/batch`, { cards: updates })
    expect(patchResponse.status, await patchResponse.clone().text()).toBe(200)
    expect(counter.queries).toBeLessThan(150)

    const titles = sqlite.prepare('SELECT COUNT(*) AS n FROM project_cards WHERE board_id = ? AND title LIKE ?')
      .get(board.id, 'Renamed %') as { n: number }
    expect(titles.n).toBe(200)
    const values = sqlite.prepare('SELECT COUNT(*) AS n FROM project_card_values WHERE property_id = ? AND value LIKE ?')
      .get(pid(1), 'after-%') as { n: number }
    expect(values.n).toBe(200)
    const snapshots = sqlite.prepare('SELECT COUNT(*) AS n FROM project_card_versions WHERE board_id = ?').get(board.id) as { n: number }
    expect(snapshots.n).toBe(200)
  })

  it('resolves many cross-board rollup targets in grouped board reads', async () => {
    const sourceResponse = await request(env, 'POST', '/boards', {
      title: 'Source', cardProperties: [
        { id: pid(2), name: 'Links', type: 'relation', options: [] },
        { id: pid(3), name: 'Total', type: 'rollup', options: [] },
      ],
    })
    expect(sourceResponse.status).toBe(201)
    const sourceBoard = ((await sourceResponse.json()) as { board: ProjectBoard }).board
    const targetResponse = await request(env, 'POST', '/boards', {
      title: 'Targets', cardProperties: [{ id: pid(1), name: 'Score', type: 'number', options: [] }],
    })
    expect(targetResponse.status).toBe(201)
    const targetBoard = ((await targetResponse.json()) as { board: ProjectBoard }).board
    const now = Date.now()
    const setConfig = sqlite.prepare(
      `INSERT INTO project_property_configs (board_id, property_id, config, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(board_id, property_id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at`,
    )
    setConfig.run(sourceBoard.id, pid(2), JSON.stringify({ targetBoardId: targetBoard.id, multiple: true }), now)
    setConfig.run(sourceBoard.id, pid(3), JSON.stringify({ rollup: { relationPropertyId: pid(2), targetPropertyId: pid(1), aggregation: 'sum' } }), now)
    const insertCard = sqlite.prepare(
      `INSERT INTO project_cards (id, board_id, parent_id, title, icon, is_template, content_order, content_order_revision, recurrence,
        recurrence_source_id, completed_at, created_by, modified_by, create_at, update_at, delete_at)
       VALUES (?, ?, '', ?, '', 0, '[]', 0, NULL, NULL, NULL, 'alice', 'alice', ?, ?, 0)`,
    )
    const insertValue = sqlite.prepare('INSERT INTO project_card_values (card_id, property_id, value, updated_at) VALUES (?, ?, ?, ?)')
    const insertEdge = sqlite.prepare('INSERT INTO project_card_relations (board_id, from_card_id, to_card_id, property_id, created_at) VALUES (?, ?, ?, ?, ?)')
    const sourceId = `c${'s'.repeat(26)}`
    insertCard.run(sourceId, sourceBoard.id, 'Source', now, now)
    const targetIds: string[] = []
    for (let index = 0; index < 60; index += 1) {
      const id = `c${String(index).padStart(26, '0')}`
      targetIds.push(id)
      insertCard.run(id, targetBoard.id, `Target ${index}`, now + index + 1, now + index + 1)
      insertValue.run(id, pid(1), String(index + 1), now)
      insertEdge.run(sourceBoard.id, sourceId, id, pid(2), now)
    }
    insertValue.run(sourceId, pid(2), JSON.stringify(targetIds), now)

    const { db, counter } = countingDb(env.DB)
    const bundleResponse = await request(testBindings(db), 'GET', `/boards/${sourceBoard.id}/bundle`)
    expect(bundleResponse.status).toBe(200)
    const bundle = await bundleResponse.json() as { cards: Array<{ id: string, values: Record<string, string> }>, rollupTruncated?: boolean }
    const source = bundle.cards.find((card) => card.id === sourceId)
    expect(source?.values[pid(3)]).toBe(String((60 * 61) / 2))
    expect(bundle.rollupTruncated).toBeUndefined()
    expect(counter.queries).toBeLessThan(80)
  })
})