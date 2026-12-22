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

describe('shortlinkActive on publication summaries', () => {
  it('turns off when paused, expired, token gated or the slug is cleared', async () => {
    const created = await store.createSnippet({ title: 'Deploy', language: 'shell' })
    const fileId = created.files[0]!.id
    const publication = await store.createPublication(created.id, { fileId, path: 'ops/deploy.sh', visibility: 'public' })
    await store.setShortSlug(publication.id, 'deploy-abc')

    expect((await store.publicationById(publication.id))?.shortlinkActive).toBe(true)
    expect((await store.publicationsForSnippet(created.id))[0]?.shortlinkActive).toBe(true)

    expect((await store.updatePublication(publication.id, { isEnabled: false })).shortlinkActive).toBe(false)
    expect((await store.updatePublication(publication.id, { isEnabled: true })).shortlinkActive).toBe(true)

    sqlite.prepare('UPDATE scriptshub_publications SET expires_at = ? WHERE id = ?').run(Date.now() - 1_000, publication.id)
    expect((await store.publicationById(publication.id))?.shortlinkActive).toBe(false)

    sqlite.prepare('UPDATE scriptshub_publications SET expires_at = NULL WHERE id = ?').run(publication.id)
    expect((await store.updatePublication(publication.id, { visibility: 'token' })).shortlinkActive).toBe(false)

    await store.setShortSlug(publication.id, null)
    const cleared = await store.publicationById(publication.id)
    expect(cleared?.shortSlug).toBeNull()
    expect(cleared?.shortlinkActive).toBe(false)
  })

  it('omits publications of snippets in the trash from the management list', async () => {
    const created = await store.createSnippet({ title: 'Trash me', language: 'shell' })
    const publication = await store.createPublication(created.id, { fileId: created.files[0]!.id, path: 'ops/trash.sh', visibility: 'public' })
    expect((await store.listPublications()).map((entry) => entry.id)).toContain(publication.id)
    await store.deleteSnippet(created.id)
    expect((await store.listPublications()).map((entry) => entry.id)).not.toContain(publication.id)
  })
})