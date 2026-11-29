// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { parseScriptImport, serializeScriptExport } from '../src/shared/scriptshub/import'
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

describe('ScriptsHub generic import/export fidelity', () => {
  it('atomically restores folder paths, metadata and all 32 files', async () => {
    const parent = await store.createFolder({ name: 'Ops' })
    const child = await store.createFolder({ name: 'Production', parentId: parent.id })
    const created = await store.createSnippet({ title: 'Backup', description: 'Nightly', folderId: child.id })
    await store.updateSnippet(created.id, {
      sourceUrl: 'https://example.com/backup',
      notes: 'Verify before restoring',
      isFavorite: true,
      isPinned: true,
      isDeprecated: true,
    })
    const files = Array.from({ length: 32 }, (_, index) => ({
      name: `file-${index}.sh`, language: 'shell' as const, content: `echo ${index}\n`,
    }))
    await store.saveSnippet(created.id, {
      title: created.title,
      description: created.description,
      folderId: child.id,
      language: 'shell',
      sourceUrl: 'https://example.com/backup',
      notes: 'Verify before restoring',
      tags: [],
      files,
    })

    const exported = await store.exportEntries()
    expect(exported[0]).toMatchObject({
      folder: 'Ops/Production',
      sourceUrl: 'https://example.com/backup',
      notes: 'Verify before restoring',
      isFavorite: true,
      isPinned: true,
      isDeprecated: true,
    })
    const entries = parseScriptImport('generic', JSON.parse(serializeScriptExport(exported)))
    const restoredStore = new ScriptsHubStore(makeD1(sqlite), 'user-b')
    const result = await restoredStore.importEntries(entries, 'skip', null)
    const restored = (await restoredStore.listSnippets({ limit: 10, offset: 0 })).items[0]!
    const detail = await restoredStore.getSnippet(restored.id)

    expect(result.created).toBe(1)
    expect(detail.folderId).not.toBeNull()
    expect((await restoredStore.listFolders()).find((folder) => folder.id === detail.folderId)?.name).toBe('Production')
    expect(detail).toMatchObject({
      sourceUrl: 'https://example.com/backup',
      notes: 'Verify before restoring',
      isFavorite: true,
      isPinned: true,
      isDeprecated: true,
    })
    expect(detail.files.map((file) => ({ name: file.name, language: file.language, content: file.content }))).toEqual(files)
  })

  it('does not leave folders or snippets behind when a later entry is invalid', async () => {
    const invalidStore = new ScriptsHubStore(makeD1(sqlite), 'user-c')
    await expect(invalidStore.importEntries([
      {
        title: 'Good', description: '', tags: [], folder: 'Atomic/Child',
        files: [{ name: 'good.sh', language: 'shell', content: 'echo good' }],
      },
      {
        title: 'Bad', description: '', tags: [], folder: 'Atomic/Child',
        files: [
          { name: 'same.sh', language: 'shell', content: 'echo one' },
          { name: 'SAME.SH', language: 'shell', content: 'echo two' },
        ],
      },
    ], 'skip', null)).rejects.toThrow(/cannot share a name/i)

    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_folders WHERE user_id = ?').get('user-c')).toEqual({ n: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_snippets WHERE user_id = ?').get('user-c')).toEqual({ n: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_files WHERE user_id = ?').get('user-c')).toEqual({ n: 0 })
  })
})
