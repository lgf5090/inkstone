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

describe('folder and tag conflicts across every rename and move', () => {
  it('rejects moving a folder into a parent that already has a same-named folder', async () => {
    const docs = await store.createFolder({ name: 'Docs', parentId: null })
    const archive = await store.createFolder({ name: 'Archive', parentId: null })
    const nested = await store.createFolder({ name: 'Reports', parentId: null })
    await store.createFolder({ name: 'Reports', parentId: archive.id })
    await expect(store.updateFolder(nested.id, { parentId: archive.id })).rejects.toMatchObject({ status: 409 })
    await expect(store.updateFolder(nested.id, { parentId: docs.id })).resolves.toMatchObject({ parentId: docs.id })
  })

  it('rejects moving a tag under a parent that already has the same tag name', async () => {
    const ops = await store.createTag({ name: 'Ops', parentId: null })
    const prod = await store.createTag({ name: 'Prod', parentId: null })
    const staging = await store.createTag({ name: 'Staging', parentId: null })
    await store.createTag({ name: 'Staging', parentId: prod.id })
    await expect(store.updateTag(staging.id, { parentId: prod.id })).rejects.toMatchObject({ status: 409 })
    await expect(store.updateTag(staging.id, { parentId: ops.id })).resolves.toMatchObject({ parentId: ops.id })
  })

  it('renames a child tag that would collide when its parent is deleted', async () => {
    const root = await store.createTag({ name: 'Runtime', parentId: null })
    const parent = await store.createTag({ name: 'Node', parentId: null })
    const child = await store.createTag({ name: 'Tools', parentId: parent.id })
    const sibling = await store.createTag({ name: 'tools', parentId: null })
    await store.deleteTag(parent.id)
    const tags = await store.listTags()
    const moved = tags.find((tag) => tag.id === child.id)
    expect(moved?.parentId).toBeNull()
    expect(moved?.name).toBe('Tools (2)')
    expect(tags.find((tag) => tag.id === sibling.id)?.name).toBe('tools')
    expect(tags.find((tag) => tag.id === root.id)?.name).toBe('Runtime')
  })

  it('keeps the first child name and numbers the later duplicate', async () => {
    const parent = await store.createTag({ name: 'Cloud', parentId: null })
    const first = await store.createTag({ name: 'Aws', parentId: parent.id })
    const second = await store.createTag({ name: 'GCP', parentId: parent.id })
    // A tag outside the parent already owns the name GCP's target slot.
    await store.createTag({ name: 'GCP', parentId: null })
    await store.deleteTag(parent.id)
    const tags = await store.listTags()
    expect(tags.find((tag) => tag.id === first.id)).toMatchObject({ parentId: null, name: 'Aws' })
    expect(tags.find((tag) => tag.id === second.id)).toMatchObject({ parentId: null, name: 'GCP (2)' })
  })
})