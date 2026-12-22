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
import { capProjectAuditChanges } from '../src/worker/project/audit'

const app = createApp()
let sqlite: DatabaseSync
let env: Env
let token: string

beforeAll(async () => {
  sqlite = new DatabaseSync(':memory:')
  env = testBindings(makeD1(sqlite))
  await app.fetch(new Request('http://localhost/api/health'), env)
  const now = Date.now()
  sqlite.prepare(
    `INSERT INTO users (id, username, password_hash, login, name, role, created_at, last_seen_at)
     VALUES ('alice', 'alice', 'hash', 'alice', 'alice', 'member', ?, ?)`,
  ).run(now, now)
  token = await createSession(env.DB, 'alice')
})

beforeEach(() => {
  sqlite.exec(`DELETE FROM project_activity_changes; DELETE FROM project_activity; DELETE FROM project_card_versions;
    DELETE FROM project_card_values; DELETE FROM project_card_contents; DELETE FROM project_cards; DELETE FROM project_views;
    DELETE FROM project_property_configs; DELETE FROM project_properties; DELETE FROM project_board_members; DELETE FROM project_boards`)
})

async function req(method: string, path: string, body?: unknown, contentType = 'application/json'): Promise<Response> {
  const headers: Record<string, string> = { Cookie: `${LEGACY_SESSION_COOKIE}=${token}` }
  if (method !== 'GET') headers[CLIENT_HEADER] = '1'
  if (body !== undefined) headers['Content-Type'] = contentType
  return app.fetch(new Request(`http://localhost/api/project${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  }), env)
}

async function createBoard(cardProperties: unknown[] = []): Promise<ProjectBoard> {
  const response = await req('POST', '/boards', { title: 'Audit', cardProperties })
  expect(response.status, await response.clone().text()).toBe(201)
  return ((await response.json()) as { board: ProjectBoard }).board
}

interface ActivityBody {
  activity: Array<{ id: string, changes?: Array<{ entityId: string, field: string, oldValue?: unknown, newValue?: unknown }> }>
}

async function activity(boardId: string): Promise<ActivityBody> {
  const response = await req('GET', `/boards/${boardId}/activity`)
  expect(response.status, await response.clone().text()).toBe(200)
  return await response.json() as ActivityBody
}

async function waitForChanges(boardId: string, predicate: (body: ActivityBody) => boolean): Promise<ActivityBody> {
  let last: ActivityBody = { activity: [] }
  for (let attempt = 0; attempt < 100; attempt += 1) {
    last = await activity(boardId)
    if (predicate(last)) return last
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Audit changes did not appear: ${JSON.stringify(last)}`)
}

describe('project audit integrity', () => {
  it('rejects a non-JSON content type instead of letting it bypass the audit snapshot', async () => {
    const board = await createBoard()
    const cardResponse = await req('POST', `/boards/${board.id}/cards`, { title: 'Before' })
    const card = ((await cardResponse.json()) as { card: { id: string } }).card
    const before = sqlite.prepare('SELECT COUNT(*) AS count FROM project_activity_changes').get()
    const bypass = await req('PATCH', `/cards/${card.id}`, JSON.stringify({ title: 'Bypass' }), 'text/plain')
    expect(bypass.status).toBe(415)
    const stored = sqlite.prepare('SELECT title FROM project_cards WHERE id = ?').get(card.id) as { title: string }
    expect(stored.title).toBe('Before')
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM project_activity_changes').get()).toEqual(before)
  })

  it('audits field changes for batches larger than the old 200-operation cutoff', async () => {
    const board = await createBoard()
    const cardId = (index: number) => `c${String(index).padStart(26, '0')}`
    const insert = sqlite.prepare(
      `INSERT INTO project_cards (id, board_id, parent_id, title, icon, is_template, content_order, recurrence, recurrence_source_id,
        created_by, modified_by, create_at, update_at, delete_at) VALUES (?, ?, '', ?, '', 0, '[]', NULL, NULL, 'alice', 'alice', 1, 1, 0)`,
    )
    for (let index = 0; index < 200; index += 1) insert.run(cardId(index), board.id, `Original ${index}`)
    const viewResponse = await req('POST', `/boards/${board.id}/views`, { title: 'Board', viewType: 'board' })
    expect(viewResponse.status, await viewResponse.clone().text()).toBe(201)
    const view = ((await viewResponse.json()) as { view: { id: string } }).view
    const batch = await req('PATCH', `/boards/${board.id}/batch`, {
      cards: Array.from({ length: 200 }, (_, index) => ({ id: cardId(index), patch: { title: `Changed ${index}` } })),
      views: [{ id: view.id, patch: { title: 'Renamed' } }],
    })
    expect(batch.status, await batch.clone().text()).toBe(200)
    const body = await waitForChanges(board.id, (current) => (current.activity[0]?.changes?.length ?? 0) > 0)
    expect(body.activity[0]!.changes!.length).toBeGreaterThan(0)
    const recorded = sqlite.prepare(
      "SELECT COUNT(*) AS count FROM project_activity_changes WHERE field_key = 'title' AND entity_id IN (SELECT id FROM project_cards WHERE board_id = ?)",
    ).get(board.id) as { count: number }
    expect(recorded.count).toBeGreaterThan(0)
  })

  it('stores oversize audit values as valid JSON and still records changes after the truncation point', async () => {
    const board = await createBoard()
    const cardResponse = await req('POST', `/boards/${board.id}/cards`, { title: 'Short' })
    const card = ((await cardResponse.json()) as { card: { id: string } }).card
    const first = 'a'.repeat(2500)
    expect((await req('PATCH', `/cards/${card.id}`, { title: `${first}1` })).status).toBe(200)
    const afterFirst = await waitForChanges(
      board.id,
      (body) => body.activity.flatMap((entry) => entry.changes ?? []).some((change) => change.entityId === card.id && change.field === 'title' && typeof change.newValue === 'object'),
    )
    const truncated = afterFirst.activity.flatMap((entry) => entry.changes ?? []).find((change) => change.entityId === card.id && change.field === 'title' && typeof change.newValue === 'object')!.newValue as { truncated: boolean, length: number, preview: string }
    expect(truncated.truncated).toBe(true)
    expect(truncated.length).toBeGreaterThan(2500)
    expect(truncated.preview.startsWith('"aaaa')).toBe(true)

    expect((await req('PATCH', `/cards/${card.id}`, { title: `${first}2` })).status).toBe(200)
    const afterSecond = await waitForChanges(board.id, (body) => {
      const titles = body.activity.flatMap((entry) => entry.changes ?? []).filter((change) => change.entityId === card.id && change.field === 'title')
      return titles.length >= 2
    })
    const titleChanges = afterSecond.activity.flatMap((entry) => entry.changes ?? []).filter((change) => change.entityId === card.id && change.field === 'title')
    expect(titleChanges.length).toBeGreaterThanOrEqual(2)
  })

  it('caps audit changes with an explicit summary instead of silent truncation', () => {
    const changes = Array.from({ length: 60 }, (_, index) => ({
      entity: 'card' as const,
      entityId: 'c1',
      field: `f${index}`,
      newValue: index,
    }))
    const capped = capProjectAuditChanges(changes)
    expect(capped).toHaveLength(50)
    expect(capped.slice(0, 49).map((change) => change.field)).toEqual(changes.slice(0, 49).map((change) => change.field))
    expect(capped[49]).toEqual({ entity: 'card', entityId: 'c1', field: 'changes_truncated', newValue: { dropped: 11 } })
  })
})