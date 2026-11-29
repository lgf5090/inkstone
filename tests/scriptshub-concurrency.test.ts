// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCRIPTSHUB_SCHEMA_STATEMENTS } from '../src/worker/scriptshub/schema'
import { ScriptsHubStore } from '../src/worker/scriptshub/store'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let store: ScriptsHubStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCRIPTSHUB_SCHEMA_STATEMENTS.join(';'))
  store = new ScriptsHubStore(makeD1(sqlite), 'user-a')
})

function saveInput(detail: Awaited<ReturnType<ScriptsHubStore['getSnippet']>>, content: string, _expectedRev?: number) {
  return {
    title: detail.title,
    description: detail.description,
    folderId: detail.folderId,
    language: detail.language,
    sourceUrl: detail.sourceUrl,
    notes: detail.notes,
    tags: detail.tags.map((tag) => tag.id),
    files: [{ id: detail.files[0]!.id, name: detail.files[0]!.name, language: detail.files[0]!.language, content }],
    expectedRev: detail.rev,
    expectedRowVersion: detail.rowVersion,
  }
}

describe('optimistic snippet saves', () => {
  it('rejects a stale snapshot with a conflict instead of overwriting the newer save', async () => {
    const created = await store.createSnippet({ title: 'Concurrent', language: 'shell' })
    const first = await store.saveSnippet(created.id, saveInput(created, 'first\n', created.rev))
    await expect(store.saveSnippet(created.id, saveInput(created, 'stale\n', created.rev)))
      .rejects.toMatchObject({ status: 409 })
    const current = await store.getSnippet(created.id)
    expect(current.rev).toBe(first.rev)
    expect(current.files[0]!.content).toBe('first\n')
  })

  it('maps a same-version metadata collision to a conflict and keeps one complete save', async () => {
    const created = await store.createSnippet({ title: 'Metadata collision', language: 'shell' })
    const results = await Promise.allSettled([
      store.saveSnippet(created.id, { ...saveInput(created, ''), notes: 'left' }),
      store.saveSnippet(created.id, { ...saveInput(created, ''), notes: 'right' }),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find((result) => result.status === 'rejected')
    expect(rejected).toMatchObject({ status: 'rejected', reason: { status: 409 } })
    const current = await store.getSnippet(created.id)
    expect(['left', 'right']).toContain(current.notes)
    expect(current.rowVersion).toBe(1)
    expect(current.rev).toBe(created.rev)
  })

  it('maps a same-version revision collision to a conflict and keeps one complete save', async () => {
    const created = await store.createSnippet({ title: 'Collision', language: 'shell' })
    const results = await Promise.allSettled([
      store.saveSnippet(created.id, saveInput(created, 'left\n', created.rev)),
      store.saveSnippet(created.id, saveInput(created, 'right\n', created.rev)),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find((result) => result.status === 'rejected')
    expect(rejected).toMatchObject({ status: 'rejected', reason: { status: 409 } })
    const current = await store.getSnippet(created.id)
    expect(['left\n', 'right\n']).toContain(current.files[0]!.content)
    expect(current.rev).toBe(created.rev + 1)
  })
})
