// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/assistant/tools', () => ({
  ToolError: class ToolError extends Error {},
}))

import { SCRIPTSHUB_SCHEMA_STATEMENTS } from '../src/worker/scriptshub/schema'
import { ScriptsHubStore } from '../src/worker/scriptshub/store'
import { SCRIPTSHUB_TOOLS } from '../src/worker/assistant/scriptshub-tools'
import type { ToolContext } from '../src/worker/assistant/tools'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

let sqlite: DatabaseSync
let store: ScriptsHubStore
let ctx: ToolContext

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCRIPTSHUB_SCHEMA_STATEMENTS.join(';'))
  const db = makeD1(sqlite)
  store = new ScriptsHubStore(db, 'user-a')
  ctx = { env: testBindings(db), store: { userId: 'user-a' } } as unknown as ToolContext
})

describe('assistant ScriptsHub publishing', () => {
  it('requires approval before creating a publication and returns a one-time token', async () => {
    const snippet = await store.createSnippet({ title: 'Approved publish', language: 'shell' })
    const tool = SCRIPTSHUB_TOOLS.find((entry) => entry.name === 'scriptshub_publish')
    expect(tool?.permission).toBe('destructive')
    if (!tool || tool.permission !== 'destructive') throw new Error('publish tool is not destructive')

    const prepared = await tool.prepare({
      snippetId: snippet.id,
      fileId: snippet.files[0]!.id,
      path: 'tools/approved.sh',
      visibility: 'token',
    }, ctx)
    expect(prepared.targetLabel).toContain('tools/approved.sh')
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM scriptshub_publications').get()).toEqual({ n: 0 })

    const result = await tool.commit(prepared.targetId, ctx, {
      snippetId: snippet.id,
      fileId: snippet.files[0]!.id,
      path: 'tools/approved.sh',
      visibility: 'token',
    }) as { token: string; tokenHeader: string }
    expect(result.token).toEqual(expect.any(String))
    expect(result.tokenHeader).toBe('X-Scriptshub-Token')
    const detail = await store.getSnippet(snippet.id)
    expect(detail.publications).toHaveLength(1)
    expect(detail.publications[0]!.hasToken).toBe(true)
  })
})
