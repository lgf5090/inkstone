// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { sensitiveScriptKinds } from '../src/shared/scriptshub/sensitive'
import { SCRIPTSHUB_SCHEMA_STATEMENTS } from '../src/worker/scriptshub/schema'
import { SCHEMA_MIGRATIONS } from '../src/worker/db/schema'
import { ScriptsHubStore } from '../src/worker/scriptshub/store'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let store: ScriptsHubStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCRIPTSHUB_SCHEMA_STATEMENTS.join(';'))
  store = new ScriptsHubStore(makeD1(sqlite), 'user-a')
})

async function save(id: string, fileId: string, content: string, name = 'main.sh') {
  const detail = await store.getSnippet(id)
  return store.saveSnippet(id, {
    title: detail.title,
    description: detail.description,
    folderId: detail.folderId,
    language: detail.language,
    sourceUrl: detail.sourceUrl,
    notes: detail.notes,
    tags: detail.tags.map((tag) => tag.id),
    files: [{ id: fileId, name, language: 'shell', content }],
    expectedRev: detail.rev,
    expectedRowVersion: detail.rowVersion,
  })
}

describe('published script secret scan', () => {
  it('detects credentials without returning their values', () => {
    const content = 'AWS_KEY=AKIA1234567890ABCDEF\npassword="super-secret"\n-----BEGIN PRIVATE KEY-----'
    const kinds = sensitiveScriptKinds(content)
    expect(kinds).toContain('aws-access-key')
    expect(kinds).toContain('credential-assignment')
    expect(kinds).toContain('private-key')
    expect(JSON.stringify(kinds)).not.toContain('AKIA1234567890ABCDEF')
  })

  it('allows ordinary scripts', () => {
    expect(sensitiveScriptKinds('#!/bin/sh\necho hello')).toEqual([])
  })

  it('pauses existing version-enabled publications until history is rescanned', () => {
    const migration = SCHEMA_MIGRATIONS.find((entry) => entry.version === 506)
    expect(migration?.statements).toContain(
      'UPDATE scriptshub_publications SET is_enabled = 0 WHERE is_enabled = 1 AND allow_versions = 1',
    )
  })

  it('refuses to put credentials into an already published file', async () => {
    const created = await store.createSnippet({ title: 'Published', language: 'shell' })
    const fileId = created.files[0]!.id
    await save(created.id, fileId, 'echo safe\n')
    const publication = await store.createPublication(created.id, {
      fileId, path: 'ops/safe.sh', visibility: 'public', allowVersions: false,
    })
    await expect(save(created.id, fileId, 'echo AKIAABCDEFGHIJKLMNOP\n')).rejects.toThrow(/credentials/i)
    expect((await store.getSnippet(created.id)).files[0]!.content).toBe('echo safe\n')
    expect((await store.listPublications()).find((entry) => entry.id === publication.id)?.isEnabled).toBe(true)
  })

  it('allows private secret drafts but refuses to publish or re-enable them', async () => {
    const created = await store.createSnippet({ title: 'Private', language: 'shell' })
    const fileId = created.files[0]!.id
    await save(created.id, fileId, 'echo AKIAABCDEFGHIJKLMNOP\n')
    await expect(store.createPublication(created.id, {
      fileId, path: 'ops/private.sh', visibility: 'public', allowVersions: false,
    })).rejects.toThrow(/credentials/i)
    expect(sqlite.prepare('SELECT content_safe, history_safe FROM scriptshub_snippets WHERE id = ?').get(created.id))
      .toEqual({ content_safe: 0, history_safe: 0 })
  })

  it('applies the same publication boundary to overwrite imports', async () => {
    const created = await store.createSnippet({ title: 'Imported', language: 'shell' })
    const fileId = created.files[0]!.id
    await save(created.id, fileId, 'echo safe\n')
    await store.createPublication(created.id, {
      fileId, path: 'ops/imported.sh', visibility: 'public', allowVersions: false,
    })
    await expect(store.importEntries([{
      title: 'Imported', description: '', tags: [],
      files: [{ name: 'main.sh', language: 'shell', content: 'echo AKIAABCDEFGHIJKLMNOP\n' }],
    }], 'overwrite', null)).rejects.toThrow(/credentials/i)
    expect((await store.getSnippet(created.id)).files[0]!.content).toBe('echo safe\n')
  })

  it('refuses historical access when any retained version contains credentials', async () => {
    const created = await store.createSnippet({ title: 'History', language: 'shell' })
    const fileId = created.files[0]!.id
    await save(created.id, fileId, 'echo AKIAABCDEFGHIJKLMNOP\n')
    await save(created.id, fileId, 'echo clean\n')
    await expect(store.createPublication(created.id, {
      fileId, path: 'ops/history.sh', visibility: 'public', allowVersions: true,
    })).rejects.toThrow(/credentials/i)
    const publication = await store.createPublication(created.id, {
      fileId, path: 'ops/history.sh', visibility: 'public', allowVersions: false,
    })
    await expect(store.updatePublication(publication.id, { allowVersions: true })).rejects.toThrow(/credentials/i)
    expect((await store.listPublications()).find((entry) => entry.id === publication.id)?.allowVersions).toBe(false)
  })
})
