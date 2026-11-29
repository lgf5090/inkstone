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

describe('overwrite import', () => {
  it('preserves existing file ids and publications when imported names match', async () => {
    const created = await store.createSnippet({ title: 'Overwrite me', language: 'shell' })
    const first = created.files[0]!
    const saved = await store.saveSnippet(created.id, {
      title: created.title,
      description: '',
      folderId: null,
      language: 'shell',
      sourceUrl: '',
      notes: '',
      tags: [],
      files: [
        { id: first.id, name: 'main.sh', language: 'shell', content: 'echo old\n' },
        { name: 'helper.sh', language: 'shell', content: 'echo helper\n' },
      ],
    })
    await store.createPublication(saved.id, { fileId: saved.files[0]!.id, path: 'tools/main.sh', visibility: 'public' })
    await store.createPublication(saved.id, { fileId: saved.files[1]!.id, path: 'tools/helper.sh', visibility: 'public' })

    const result = await store.importEntries([{
      title: 'Overwrite me',
      description: 'replacement',
      tags: [],
      files: [
        { name: 'MAIN.SH', language: 'shell', content: 'echo new\n' },
        { name: 'helper.sh', language: 'shell', content: 'echo helper new\n' },
      ],
    }], 'overwrite', null)

    const detail = await store.getSnippet(saved.id)
    expect(result.overwritten).toBe(1)
    expect(detail.files.map((file) => file.id)).toEqual(saved.files.map((file) => file.id))
    expect(detail.publications.map((entry) => entry.path).sort()).toEqual(['tools/helper.sh', 'tools/main.sh'])
    expect(detail.files[0]!.content).toBe('echo new\n')
  })
})
