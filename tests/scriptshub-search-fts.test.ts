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

async function saveContent(content: string) {
  const created = await store.createSnippet({ title: 'Search', language: 'shell' })
  return store.saveSnippet(created.id, {
    title: created.title,
    description: '',
    folderId: null,
    language: 'shell',
    sourceUrl: '',
    notes: '',
    tags: [],
    files: [{ id: created.files[0]!.id, name: 'main.sh', language: 'shell', content }],
  })
}

describe('ScriptsHub file content search', () => {
  it('uses trigram FTS for longer substrings and keeps short-token fallback', async () => {
    const saved = await saveContent('每天备份数据库并同步到远端存储')
    expect((await store.listSnippets({ search: '备份数据库' })).items.map((item) => item.id)).toEqual([saved.id])
    expect((await store.listSnippets({ search: '备份' })).items.map((item) => item.id)).toEqual([saved.id])
  })

  it('keeps the index synchronized when file rows are replaced', async () => {
    const saved = await saveContent('old searchable phrase')
    await store.saveSnippet(saved.id, {
      title: saved.title,
      description: '',
      folderId: null,
      language: 'shell',
      sourceUrl: '',
      notes: '',
      tags: [],
      files: [{ id: saved.files[0]!.id, name: 'main.sh', language: 'shell', content: 'new searchable phrase' }],
    })
    expect((await store.listSnippets({ search: 'old searchable' })).items).toHaveLength(0)
    expect((await store.listSnippets({ search: 'new searchable' })).items).toHaveLength(1)
  })
})
