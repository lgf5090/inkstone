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

async function positions() {
  const folders = await store.listFolders()
  return Object.fromEntries(folders.map((folder) => [folder.name, folder.position]))
}

describe('ScriptsHub folder reorder', () => {
  it('applies the requested order and appends omitted siblings in their previous order', async () => {
    const alpha = await store.createFolder({ name: 'alpha' })
    const beta = await store.createFolder({ name: 'beta' })
    const gamma = await store.createFolder({ name: 'gamma' })

    await store.reorderFolders(null, [gamma.id, alpha.id])
    expect(await positions()).toMatchObject({ alpha: 1, beta: 2, gamma: 0 })

    await store.reorderFolders(null, [beta.id])
    expect(await positions()).toMatchObject({ alpha: 2, beta: 0, gamma: 1 })
  })

  it('rejects ids from another parent and duplicate ids', async () => {
    const parent = await store.createFolder({ name: 'parent' })
    const child = await store.createFolder({ name: 'child', parentId: parent.id })
    await expect(store.reorderFolders(null, [child.id])).rejects.toThrow(/not a child/i)
    await expect(store.reorderFolders(null, [parent.id, parent.id])).rejects.toThrow(/unique/i)

    await store.reorderFolders(parent.id, [child.id])
    expect(await positions()).toMatchObject({ parent: 0, child: 0 })
  })
})