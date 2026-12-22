// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCRIPTSHUB_SCHEMA_STATEMENTS } from '../src/worker/scriptshub/schema'
import { ScriptsHubStore } from '../src/worker/scriptshub/store'
import type { ScriptPublicationVisibility } from '../src/shared/scriptshub/types'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let store: ScriptsHubStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCRIPTSHUB_SCHEMA_STATEMENTS.join(';'))
  store = new ScriptsHubStore(makeD1(sqlite), 'user-a')
})

async function publication(visibility: ScriptPublicationVisibility = 'public') {
  const snippet = await store.createSnippet({ title: 'State machine', language: 'shell' })
  return store.createPublication(snippet.id, {
    fileId: snippet.files[0]!.id,
    path: 'tools/state.sh',
    visibility,
  })
}

describe('publication visibility state machine', () => {
  it('rejects an unknown visibility instead of publishing publicly', async () => {
    const snippet = await store.createSnippet({ title: 'Invalid visibility', language: 'shell' })
    await expect(store.createPublication(snippet.id, {
      fileId: snippet.files[0]!.id,
      path: 'tools/invalid.sh',
      visibility: 'tokne' as ScriptPublicationVisibility,
    })).rejects.toThrow(/visibility/i)
    const rows = sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_publications').get() as { n: number }
    expect(rows.n).toBe(0)
  })

  it('mints and returns a token when a public publication becomes token-gated', async () => {
    const created = await publication()
    expect(created).toMatchObject({
      snippetTitle: 'State machine',
      fileName: expect.any(String),
      downloadCount: 0,
      uniqueVisitors: 0,
    })
    const updated = await store.updatePublication(created.id, { visibility: 'token' })
    expect(updated).toMatchObject({ snippetTitle: 'State machine', downloadCount: 0, uniqueVisitors: 0 })
    expect(updated.visibility).toBe('token')
    expect(updated.hasToken).toBe(true)
    expect(updated.token).toEqual(expect.any(String))
    expect(await ScriptsHubStore.tokenMatches(updated.token!, null)).toBe(false)
    const row = sqlite.prepare('SELECT token_hash FROM scriptshub_publications WHERE id = ?').get(created.id) as { token_hash: string }
    expect(await ScriptsHubStore.tokenMatches(updated.token!, row.token_hash)).toBe(true)
  })

  it('keeps the existing token when visibility stays token and clears it when made public', async () => {
    const created = await publication('token')
    const unchanged = await store.updatePublication(created.id, { visibility: 'token' })
    expect(unchanged.token).toBeUndefined()
    expect(unchanged.hasToken).toBe(true)
    const row = sqlite.prepare('SELECT token_hash FROM scriptshub_publications WHERE id = ?').get(created.id) as { token_hash: string }
    expect(await ScriptsHubStore.tokenMatches(created.token!, row.token_hash)).toBe(true)

    const opened = await store.updatePublication(created.id, { visibility: 'public' })
    expect(opened.visibility).toBe('public')
    expect(opened.hasToken).toBe(false)
    const cleared = sqlite.prepare('SELECT token_hash FROM scriptshub_publications WHERE id = ?').get(created.id) as { token_hash: string | null }
    expect(cleared.token_hash).toBeNull()
  })
})
