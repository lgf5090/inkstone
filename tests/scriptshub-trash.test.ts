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

describe('ScriptsHub trash', () => {
  it('soft-deletes, restores, and only purges related rows on permanent deletion', async () => {
    const created = await store.createSnippet({ title: 'Trash me', language: 'shell' })
    const saved = await store.saveSnippet(created.id, {
      title: created.title,
      description: '',
      folderId: null,
      language: 'shell',
      sourceUrl: '',
      notes: '',
      tags: [],
      files: [{ id: created.files[0]!.id, name: 'main.sh', language: 'shell', content: 'echo ok' }],
    })
    await store.createPublication(saved.id, { fileId: saved.files[0]!.id, path: 'tools/trash.sh', visibility: 'public' })
    sqlite.prepare(`INSERT INTO scriptshub_assets (user_id, id, snippet_id, file_name, content_type, byte_size, r2_key, created_at)
      VALUES ('user-a', '00000000000000000000000009', ?, 'asset.txt', 'text/plain', 1, 'key', 1)`).run(saved.id)

    await store.deleteSnippet(saved.id)
    expect((await store.listSnippets({ quick: 'all' })).items).toHaveLength(0)
    expect((await store.listSnippets({ quick: 'trash' })).items.map((item) => item.id)).toEqual([saved.id])
    const trashed = await store.getSnippet(saved.id)
    expect(trashed.deletedAt).not.toBeNull()
    expect(trashed.files).toHaveLength(1)
    expect(trashed.publications[0]!.isEnabled).toBe(false)
    expect((await store.overview()).counts.trash).toBe(1)

    await store.restoreSnippet(saved.id)
    const restored = await store.getSnippet(saved.id)
    expect(restored.deletedAt).toBeNull()
    expect(restored.publications[0]!.isEnabled).toBe(false)
    expect((await store.listSnippets({ quick: 'all' })).items).toHaveLength(1)

    await store.deleteSnippet(saved.id)
    await store.purgeSnippet(saved.id)
    await expect(store.getSnippet(saved.id)).rejects.toThrow(/not found/i)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_files').get()).toEqual({ n: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_revisions').get()).toEqual({ n: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_assets').get()).toEqual({ n: 0 })
  })

  it('skips snippets already in the trash during batch tagging', async () => {
    const tag = await store.createTag({ name: 'ops' })
    const active = await store.createSnippet({ title: 'Active', language: 'shell' })
    const trashed = await store.createSnippet({ title: 'Trashed', language: 'shell' })
    await store.deleteSnippet(trashed.id)

    const result = await store.batch({ action: 'tag', ids: [active.id, trashed.id], tagIds: [tag.id] })
    expect(result).toEqual({ affected: 1, skipped: 1 })
    expect((await store.getSnippet(active.id)).tags.map((entry) => entry.id)).toEqual([tag.id])
    expect((await store.getSnippet(trashed.id)).tags).toEqual([])
  })
})
