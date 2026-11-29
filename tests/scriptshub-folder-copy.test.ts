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

describe('folder deletion and copy events', () => {
  it('renames moved children on collision and leaves contiguous sibling positions', async () => {
    const parent = await store.createFolder({ name: 'Parent' })
    const target = await store.createFolder({ name: 'Target' })
    const remove = await store.createFolder({ name: 'Remove', parentId: parent.id })
    const duplicate = await store.createFolder({ name: 'Duplicate', parentId: remove.id })
    await store.createFolder({ name: 'Duplicate', parentId: parent.id })

    await store.deleteFolder(remove.id)
    const folders = await store.listFolders()
    const root = folders.filter((folder) => folder.parentId === parent.id).sort((a, b) => a.position - b.position)
    expect(root.map((folder) => folder.position)).toEqual(root.map((_, index) => index))
    expect(root.map((folder) => folder.name)).toContain('Duplicate')
    expect(root.map((folder) => folder.name)).toContain('Duplicate (2)')
    expect(folders.find((folder) => folder.id === duplicate.id)?.parentId).toBe(parent.id)
    expect(folders.some((folder) => folder.id === target.id)).toBe(true)
  })

  it('rejects copy events for missing snippets and foreign files', async () => {
    const snippet = await store.createSnippet({ title: 'Copy', language: 'shell' })
    await expect(store.recordCopy('00000000000000000000000099', null, 'app')).rejects.toThrow(/not found/i)
    await expect(store.recordCopy(snippet.id, '00000000000000000000000099', 'app')).rejects.toThrow(/does not belong/i)
    await expect(store.recordCopy(snippet.id, snippet.files[0]!.id, 'app')).resolves.toBeUndefined()
  })
})
