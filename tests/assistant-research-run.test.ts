import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { AssistantStore } from '../src/worker/assistant/store'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const USER = '0123456789abcdefghjkmnpqrs'
const OTHER = '0123456789abcdefghjkmnpqrst'
const run = {
  id: 'research-1', topic: 'Cross-device research', conversationId: 'c1', questions: ['One?'],
  findings: [''], report: '', noteId: null, failedStep: null, error: null, updatedAt: 10,
}

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  const env = testBindings(makeD1(sqlite))
  return { sqlite, env }
}

describe('research run persistence', () => {
  it('stores one current run per account and deletes it', async () => {
    const { env } = setup()
    const store = new AssistantStore(env.DB, USER, env)
    expect(await store.getResearchRun()).toBeNull()
    await store.saveResearchRun(run)
    expect(await store.getResearchRun()).toEqual(run)
    await store.saveResearchRun({ ...run, id: 'research-2', updatedAt: 20 })
    expect((await store.getResearchRun())?.id).toBe('research-2')
    await store.deleteResearchRun()
    expect(await store.getResearchRun()).toBeNull()
  })

  it('keeps another account out and rejects malformed input', async () => {
    const { env } = setup()
    const store = new AssistantStore(env.DB, USER, env)
    const other = new AssistantStore(env.DB, OTHER, env)
    await store.saveResearchRun(run)
    expect(await other.getResearchRun()).toBeNull()
    await expect(store.saveResearchRun({ ...run, topic: '' })).rejects.toThrow('Invalid research run')
  })
})
