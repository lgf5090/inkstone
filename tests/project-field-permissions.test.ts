// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/worker/app'
import { createSession } from '../src/worker/lib/session-store'
import { CLIENT_HEADER, LEGACY_SESSION_COOKIE } from '../src/shared/constants'
import type { Env } from '../src/worker/env'
import type { ProjectBoard, ProjectBoardBundle, ProjectCard } from '../src/shared/project/model'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const app = createApp()
let sqlite: DatabaseSync
let env: Env
const tokens = new Map<string, string>()

const pid = (n: number) => `p${String(n).padStart(26, '0')}`

beforeAll(async () => {
  sqlite = new DatabaseSync(':memory:')
  env = testBindings(makeD1(sqlite))
  await app.fetch(new Request('http://localhost/api/health'), env)
  const now = Date.now()
  for (const account of ['alice', 'bob', 'carol']) {
    sqlite.prepare(
      `INSERT INTO users (id, username, password_hash, login, name, role, created_at, last_seen_at)
       VALUES (?, ?, 'hash', ?, ?, 'member', ?, ?)`,
    ).run(account, account, account, account, now, now)
    tokens.set(account, await createSession(env.DB, account))
  }
})

beforeEach(() => {
  sqlite.exec(`DELETE FROM project_property_configs; DELETE FROM project_properties; DELETE FROM project_board_members;
    DELETE FROM project_boards; DELETE FROM project_cards; DELETE FROM project_card_values`)
})

async function req(account: string, method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { Cookie: `${LEGACY_SESSION_COOKIE}=${tokens.get(account)}` }
  if (method !== 'GET') headers[CLIENT_HEADER] = '1'
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  return app.fetch(new Request(`http://localhost/api/project${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env)
}

async function setup(): Promise<{ board: ProjectBoard, card: ProjectCard }> {
  const created = await req('alice', 'POST', '/boards', {
    title: 'Secrets',
    cardProperties: [
      { id: pid(1), name: 'Public', type: 'text', options: [] },
      {
        id: pid(2), name: 'Salary', type: 'number', options: [],
        config: { viewRoles: ['admin'], editRoles: ['admin'] },
      },
    ],
  })
  const board = ((await created.json()) as { board: ProjectBoard }).board
  for (const [user, role] of [['bob', 'editor'], ['carol', 'viewer']] as const) {
    sqlite.prepare('INSERT INTO project_board_members (board_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, 1, 1)')
      .run(board.id, user, role)
  }
  const cardResponse = await req('alice', 'POST', `/boards/${board.id}/cards`, {
    title: 'Offer', values: { [pid(1)]: 'visible', [pid(2)]: '100' },
  })
  expect(cardResponse.status, await cardResponse.clone().text()).toBe(201)
  const card = ((await cardResponse.json()) as { card: ProjectCard }).card
  return { board, card }
}

async function bundle(account: string, boardId: string): Promise<ProjectBoardBundle> {
  const response = await req(account, 'GET', `/boards/${boardId}/bundle`)
  expect(response.status, await response.clone().text()).toBe(200)
  return (await response.json()) as ProjectBoardBundle
}

describe('field-level permissions', () => {
  it('drops a property and its values from a reader the property hides from', async () => {
    const { board, card } = await setup()
    const asAdmin = await bundle('alice', board.id)
    expect(asAdmin.properties.map((property) => property.id)).toContain(pid(2))
    expect(asAdmin.cards.find((entry) => entry.id === card.id)!.values[pid(2)]).toBe('100')

    const asEditor = await bundle('bob', board.id)
    expect(asEditor.properties.map((property) => property.id)).toEqual([pid(1)])
    expect(asEditor.cards.find((entry) => entry.id === card.id)!.values).toEqual({ [pid(1)]: 'visible' })

    const asViewer = await bundle('carol', board.id)
    expect(asViewer.properties.map((property) => property.id)).toEqual([pid(1)])
  })

  it('redacts direct card, property, search, duplicate and patch responses for restricted readers', async () => {
    const { board, card } = await setup()
    const direct = await req('bob', 'GET', `/cards/${card.id}`)
    expect(direct.status).toBe(200)
    expect(((await direct.json()) as { card: ProjectCard }).card.values).toEqual({ [pid(1)]: 'visible' })

    const properties = await req('bob', 'GET', `/boards/${board.id}/properties`)
    expect(((await properties.json()) as { properties: { id: string }[] }).properties.map((property) => property.id)).toEqual([pid(1)])

    const search = await req('bob', 'GET', '/search?q=100')
    expect(((await search.json()) as { cards: { id: string }[] }).cards.map((entry) => entry.id)).not.toContain(card.id)

    const patched = await req('bob', 'PATCH', `/cards/${card.id}`, { values: { [pid(1)]: 'changed' } })
    expect(patched.status).toBe(200)
    expect(((await patched.json()) as { card: ProjectCard }).card.values).toEqual({ [pid(1)]: 'changed' })

    const duplicated = await req('bob', 'POST', `/cards/${card.id}/duplicate`)
    expect(duplicated.status).toBe(201)
    expect(((await duplicated.json()) as { card: ProjectCard }).card.values).toEqual({ [pid(1)]: 'changed' })
  })

  it('refuses to move a card carrying fields the editor cannot read', async () => {
    const { board, card } = await setup()
    const targetResponse = await req('alice', 'POST', '/boards', { title: 'Target' })
    const targetBoard = ((await targetResponse.json()) as { board: ProjectBoard }).board
    sqlite.prepare('INSERT INTO project_board_members (board_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, 1, 1)')
      .run(targetBoard.id, 'bob', 'editor')
    expect((await req('bob', 'POST', `/cards/${card.id}/move`, { targetBoardId: targetBoard.id })).status).toBe(403)
    const moved = await req('alice', 'POST', `/cards/${card.id}/move`, { targetBoardId: targetBoard.id })
    expect(moved.status).toBe(200)
    const targetBundle = await bundle('alice', targetBoard.id)
    expect(Object.values(targetBundle.cards.find((entry) => entry.id === card.id)!.values)).toContain('100')
  })

  it('refuses a write to a property the role may not edit, through one card and through a batch', async () => {
    const { board, card } = await setup()
    expect((await req('bob', 'PATCH', `/cards/${card.id}`, { values: { [pid(1)]: 'edited' } })).status).toBe(200)
    expect((await req('bob', 'PATCH', `/cards/${card.id}`, { values: { [pid(2)]: '200' } })).status).toBe(403)
    expect((await req('bob', 'PATCH', `/boards/${board.id}/batch`, { cards: [{ id: card.id, patch: { values: { [pid(2)]: '300' } } }] })).status).toBe(403)
    expect((await req('alice', 'PATCH', `/cards/${card.id}`, { values: { [pid(2)]: '400' } })).status).toBe(200)
    expect((await bundle('alice', board.id)).cards.find((entry) => entry.id === card.id)!.values[pid(2)]).toBe('400')
  })

  it('redacts hidden property values from card version snapshots', async () => {
    const { card } = await setup()
    expect((await req('alice', 'PATCH', `/cards/${card.id}`, { values: { [pid(2)]: '999' } })).status).toBe(200)
    const listResponse = await req('bob', 'GET', `/cards/${card.id}/versions`)
    expect(listResponse.status).toBe(200)
    const versionId = ((await listResponse.json()) as { versions: { id: string }[] }).versions[0]!.id
    for (const account of ['bob', 'carol']) {
      const response = await req(account, 'GET', `/cards/${card.id}/versions/${versionId}`)
      expect(response.status).toBe(200)
      const version = ((await response.json()) as { version: { snapshot: { card: { values: Record<string, string> } } } }).version
      expect(version.snapshot.card.values).toEqual({ [pid(1)]: 'visible' })
    }
    const admin = await req('alice', 'GET', `/cards/${card.id}/versions/${versionId}`)
    const adminVersion = ((await admin.json()) as { version: { snapshot: { card: { values: Record<string, string> } } } }).version
    expect(adminVersion.snapshot.card.values[pid(2)]).toBe('100')
  })

  it('restores only the fields the editor may write and keeps hidden values untouched', async () => {
    const { board, card } = await setup()
    expect((await req('alice', 'PATCH', `/cards/${card.id}`, { values: { [pid(2)]: '999' } })).status).toBe(200)
    const versionList = await req('bob', 'GET', `/cards/${card.id}/versions`)
    const versionId = ((await versionList.json()) as { versions: { id: string }[] }).versions[0]!.id
    expect((await req('bob', 'PATCH', `/cards/${card.id}`, { values: { [pid(1)]: 'edited' } })).status).toBe(200)
    const current = await bundle('bob', board.id)
    const currentCard = current.cards.find((entry) => entry.id === card.id)!
    const restored = await req('bob', 'POST', `/cards/${card.id}/versions/${versionId}/restore`, { expectedUpdateAt: currentCard.updateAt })
    expect(restored.status, await restored.clone().text()).toBe(200)
    const restoredCard = ((await restored.json()) as { card: ProjectCard }).card
    expect(restoredCard.values).toEqual({ [pid(1)]: 'visible' })
    const stored = sqlite.prepare('SELECT value FROM project_card_values WHERE card_id = ? AND property_id = ?').get(card.id, pid(2)) as { value: string }
    expect(stored.value).toBe('999')
  })

  it('omits hidden template values when a restricted editor creates a card from a template', async () => {
    const { board, card } = await setup()
    expect((await req('alice', 'POST', `/cards/${card.id}/contents`, { type: 'text', title: 'Template block' })).status).toBe(201)
    const saved = await req('alice', 'POST', `/cards/${card.id}/save-as-template`)
    expect(saved.status, await saved.clone().text()).toBe(200)
    const created = await req('bob', 'POST', `/boards/${board.id}/cards/from-template`, { templateId: card.id })
    expect(created.status, await created.clone().text()).toBe(201)
    const createdCard = ((await created.json()) as { card: ProjectCard }).card
    expect(createdCard.values).toEqual({ [pid(1)]: 'visible' })
    const storedValues = sqlite.prepare('SELECT property_id FROM project_card_values WHERE card_id = ?').all(createdCard.id) as { property_id: string }[]
    expect(storedValues.map((row) => row.property_id)).toEqual([pid(1)])
    const contents = sqlite.prepare('SELECT title FROM project_card_contents WHERE card_id = ? AND delete_at = 0').all(createdCard.id) as { title: string }[]
    expect(contents.map((row) => row.title)).toEqual(['Template block'])
  })

  it('filters the move response by target role and refuses target fields the editor cannot write', async () => {
    const { board, card } = await setup()
    sqlite.prepare('UPDATE project_board_members SET role = ? WHERE board_id = ? AND user_id = ?').run('admin', board.id, 'bob')
    const hideTargetResponse = await req('alice', 'POST', '/boards', {
      title: 'Hidden Target',
      cardProperties: [
        { id: pid(5), name: 'Public', type: 'text', options: [] },
        { id: pid(6), name: 'Salary', type: 'number', options: [], config: { viewRoles: ['admin'] } },
      ],
    })
    const hideTarget = ((await hideTargetResponse.json()) as { board: ProjectBoard }).board
    sqlite.prepare('INSERT INTO project_board_members (board_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, 1, 1)').run(hideTarget.id, 'bob', 'editor')
    const movedResponse = await req('bob', 'POST', `/cards/${card.id}/move`, { targetBoardId: hideTarget.id })
    expect(movedResponse.status, await movedResponse.clone().text()).toBe(200)
    const movedCard = ((await movedResponse.json()) as { card: ProjectCard }).card
    expect(movedCard.values).toEqual({ [pid(5)]: 'visible' })
    const asAdmin = await bundle('alice', hideTarget.id)
    expect(asAdmin.cards.find((entry) => entry.id === card.id)!.values[pid(6)]).toBe('100')

    const locked = await setup()
    sqlite.prepare('UPDATE project_board_members SET role = ? WHERE board_id = ? AND user_id = ?').run('admin', locked.board.id, 'bob')
    const lockedTargetResponse = await req('alice', 'POST', '/boards', {
      title: 'Locked Target',
      cardProperties: [
        { id: pid(7), name: 'Public', type: 'text', options: [] },
        { id: pid(8), name: 'Salary', type: 'number', options: [], config: { editRoles: ['admin'] } },
      ],
    })
    const lockedTarget = ((await lockedTargetResponse.json()) as { board: ProjectBoard }).board
    sqlite.prepare('INSERT INTO project_board_members (board_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, 1, 1)').run(lockedTarget.id, 'bob', 'editor')
    expect((await req('bob', 'POST', `/cards/${locked.card.id}/move`, { targetBoardId: lockedTarget.id })).status).toBe(403)
  })
})
