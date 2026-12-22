// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { unzipSync } from 'fflate'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/worker/app'
import { createSession } from '../src/worker/lib/session-store'
import { CLIENT_HEADER, LEGACY_SESSION_COOKIE } from '../src/shared/constants'
import type { Env } from '../src/worker/env'
import type { ProjectBoard, ProjectBoardBundle, ProjectCard, ProjectShare } from '../src/shared/project/model'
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
  for (const account of ['alice', 'bob']) {
    sqlite.prepare(
      `INSERT INTO users (id, username, password_hash, login, name, role, created_at, last_seen_at)
       VALUES (?, ?, 'hash', ?, ?, 'member', ?, ?)`,
    ).run(account, account, account, account, now, now)
    tokens.set(account, await createSession(env.DB, account))
  }
})

beforeEach(() => {
  sqlite.exec(`DELETE FROM project_shares; DELETE FROM project_sprint_cards; DELETE FROM project_sprints;
    DELETE FROM project_card_relations; DELETE FROM project_property_configs; DELETE FROM project_properties;
    DELETE FROM project_board_members; DELETE FROM project_boards; DELETE FROM project_cards; DELETE FROM project_card_values;
    DELETE FROM project_card_contents; DELETE FROM project_comments; DELETE FROM project_views; DELETE FROM login_attempts`)
})

async function req(account: string | null, method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = {}
  if (account) headers.Cookie = `${LEGACY_SESSION_COOKIE}=${tokens.get(account)}`
  if (method !== 'GET') headers[CLIENT_HEADER] = '1'
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  return app.fetch(new Request(`http://localhost/api/project${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env)
}

async function createBoard(account: string, body: Record<string, unknown>): Promise<ProjectBoard> {
  const response = await req(account, 'POST', '/boards', body)
  expect(response.status, await response.clone().text()).toBe(201)
  return ((await response.json()) as { board: ProjectBoard }).board
}

async function createCard(account: string, boardId: string, values: Record<string, string>): Promise<ProjectCard> {
  const response = await req(account, 'POST', `/boards/${boardId}/cards`, { title: 'Linked', values })
  expect(response.status, await response.clone().text()).toBe(201)
  return ((await response.json()) as { card: ProjectCard }).card
}

async function propertyRevision(boardId: string): Promise<number> {
  const response = await req('alice', 'GET', `/boards/${boardId}`)
  expect(response.status).toBe(200)
  return ((await response.json()) as { propertyRevision: number }).propertyRevision
}

interface HiddenRelationSetup {
  boardA: ProjectBoard
  boardB: ProjectBoard
  relationId: string
  target: ProjectCard
  source: ProjectCard
}

async function setupHiddenRelation(): Promise<HiddenRelationSetup> {
  const boardB = await createBoard('alice', { title: 'Private Targets' })
  const target = await createCard('alice', boardB.id, {})
  const boardA = await createBoard('alice', { title: 'Sources' })
  const relationId = pid(1)
  const patched = await req('alice', 'PATCH', `/boards/${boardA.id}`, {
    updatedCardProperties: [{ id: relationId, name: 'Link', type: 'relation', options: [], config: { targetBoardId: boardB.id } }],
    propertyRevision: await propertyRevision(boardA.id),
  })
  expect(patched.status, await patched.clone().text()).toBe(200)
  sqlite.prepare('INSERT INTO project_board_members (board_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, 1, 1)')
    .run(boardA.id, 'bob', 'editor')
  const source = await createCard('alice', boardA.id, { [relationId]: JSON.stringify([target.id]) })
  return { boardA, boardB, relationId, target, source }
}

function archiveText(bytes: Uint8Array): string {
  const files = unzipSync(bytes)
  const decoder = new TextDecoder()
  return Object.entries(files)
    .filter(([name]) => /\.(json|csv|md|txt)$/.test(name))
    .map(([, data]) => decoder.decode(data))
    .join('\n')
}

describe('cross-board relation redaction on every bundle reader', () => {
  it('redacts bundle, card list and single-card reads', async () => {
    const { boardA, relationId, source } = await setupHiddenRelation()
    const bundle = ((await (await req('bob', 'GET', `/boards/${boardA.id}/bundle`)).json()) as ProjectBoardBundle)
    expect(bundle.cards.find((entry) => entry.id === source.id)!.values[relationId]).toBe('')
    const single = ((await (await req('bob', 'GET', `/boards/${boardA.id}/cards/${source.id}`)).json()) as { card: ProjectCard }).card
    expect(single.values[relationId]).toBe('')
    const page = ((await (await req('bob', 'GET', `/boards/${boardA.id}/cards`)).json()) as ProjectBoardBundle)
    expect(page.cards.find((entry) => entry.id === source.id)!.values[relationId]).toBe('')
  })

  it('redacts markdown and csv exports', async () => {
    const { boardA, target } = await setupHiddenRelation()
    const markdown = await req('bob', 'GET', `/boards/${boardA.id}/markdown`)
    expect(markdown.status).toBe(200)
    expect(await markdown.text()).not.toContain(target.id)
    const csv = await req('bob', 'GET', `/boards/${boardA.id}/csv`)
    expect(csv.status).toBe(200)
    expect(await csv.text()).not.toContain(target.id)
  })

  it('does not copy hidden relation ids when a viewer duplicates the board', async () => {
    const { boardA, target } = await setupHiddenRelation()
    sqlite.prepare('UPDATE project_board_members SET role = ? WHERE board_id = ? AND user_id = ?').run('viewer', boardA.id, 'bob')
    const duplicated = await req('bob', 'POST', `/boards/${boardA.id}/duplicate`)
    expect(duplicated.status, await duplicated.clone().text()).toBe(201)
    const copy = ((await duplicated.json()) as { board: ProjectBoard }).board
    const values = sqlite.prepare(
      'SELECT value FROM project_card_values WHERE card_id IN (SELECT id FROM project_cards WHERE board_id = ?)',
    ).all(copy.id) as { value: string }[]
    expect(values.some((row) => row.value.includes(target.id))).toBe(false)
  })

  it('redacts board archive, sprint detail and account export', async () => {
    const { boardA, relationId, target, source } = await setupHiddenRelation()
    const archive = await req('bob', 'GET', `/boards/${boardA.id}/archive`)
    expect(archive.status, await archive.clone().text()).toBe(200)
    expect(archiveText(new Uint8Array(await archive.arrayBuffer()))).not.toContain(target.id)

    const sprintResponse = await req('alice', 'POST', `/boards/${boardA.id}/sprints`, {
      name: 'Sprint', goal: 'Ship', startAt: 1, endAt: 1 + 86_400_000,
    })
    const sprint = ((await sprintResponse.json()) as { sprint: { id: string } }).sprint
    expect((await req('alice', 'PUT', `/boards/${boardA.id}/sprints/${sprint.id}/cards/${source.id}`)).status).toBe(200)
    const detail = await req('bob', 'GET', `/boards/${boardA.id}/sprints/${sprint.id}`)
    expect(detail.status).toBe(200)
    const detailBody = ((await detail.json()) as { cards: ProjectCard[] })
    expect(detailBody.cards.find((entry) => entry.id === source.id)!.values[relationId]).toBe('')

    const account = await req('bob', 'GET', '/export')
    expect(account.status, await account.clone().text()).toBe(200)
    expect(archiveText(new Uint8Array(await account.arrayBuffer()))).not.toContain(target.id)
  })

  it('redacts cross-board relation values from public share reads', async () => {
    const { boardA, relationId, source } = await setupHiddenRelation()
    const shareResponse = await req('alice', 'PUT', `/boards/${boardA.id}/share`, {})
    expect(shareResponse.status).toBe(200)
    const share = ((await shareResponse.json()) as { share: ProjectShare }).share
    const read = await req(null, 'POST', `/public/${share.slug}`, {})
    expect(read.status, await read.clone().text()).toBe(200)
    const bundle = ((await read.json()) as ProjectBoardBundle)
    expect(bundle.cards.find((entry) => entry.id === source.id)!.values[relationId]).toBe('')
  })
})