// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCRIPTSHUB_SCHEMA_STATEMENTS } from '../src/worker/scriptshub/schema'
import { ScriptsHubStore } from '../src/worker/scriptshub/store'
import { makeD1 } from './doubles/d1-sqlite'

const ME = 'user-a'

let sqlite: DatabaseSync
let store: ScriptsHubStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCRIPTSHUB_SCHEMA_STATEMENTS.join(';'))
  store = new ScriptsHubStore(makeD1(sqlite), ME)
})

describe('saveSnippet file ownership', () => {
  it('replaces a file id that belongs to another snippet instead of colliding', async () => {
    const first = await store.createSnippet({ title: 'First', language: 'shell' })
    const firstFileId = first.files[0]!.id
    const second = await store.createSnippet({ title: 'Second', language: 'shell' })
    const secondFileId = second.files[0]!.id
    const saved = await store.saveSnippet(second.id, {
      title: 'Second',
      description: '',
      folderId: null,
      language: 'shell',
      sourceUrl: '',
      notes: '',
      tags: [],
      files: [
        { id: firstFileId, name: 'borrowed.sh', language: 'shell', content: 'echo borrowed\n' },
        { id: secondFileId, name: 'own.sh', language: 'shell', content: 'echo own\n' },
      ],
    })
    expect(saved.files.find((file) => file.name === 'own.sh')?.id).toBe(secondFileId)
    expect(saved.files.find((file) => file.name === 'borrowed.sh')?.id).not.toBe(firstFileId)
    // The first snippet keeps its own file untouched.
    expect((await store.getSnippet(first.id)).files.map((file) => file.id)).toEqual([firstFileId])
  })

  it('rejects the same owned file id twice in one save', async () => {
    const created = await store.createSnippet({ title: 'Dup', language: 'shell' })
    const fileId = created.files[0]!.id
    await expect(store.saveSnippet(created.id, {
      title: 'Dup', description: '', folderId: null, language: 'shell', sourceUrl: '', notes: '', tags: [],
      files: [
        { id: fileId, name: 'one.sh', language: 'shell', content: 'echo 1\n' },
        { id: fileId, name: 'two.sh', language: 'shell', content: 'echo 2\n' },
      ],
    })).rejects.toMatchObject({ status: 400 })
  })
})