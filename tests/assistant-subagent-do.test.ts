// @vitest-environment node
/**
 * What happens when the sub-agent object refuses a job, and when a job inside it never ends.
 *
 * The row in `chat_subagent_tasks` is the only thing the reader can find afterwards. A start that the
 * object refused used to be read as accepted, leaving that row "running" with nobody running it; a job
 * whose upstream hung held the object's alarm until the platform killed the isolate, which wrote nothing
 * at all. Both cases end with the row finalized and a notification written.
 */
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { AssistantRunner } from '../src/worker/assistant/runner'
import { AssistantStore } from '../src/worker/assistant/store'
import { SUBAGENT_MAX_MS, SubagentRunner } from '../src/worker/assistant/subagent-do'
import type { Env } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const USER = '0123456789abcdefghjkmnpqrs'

let sqlite: DatabaseSync
let env: Env
let store: AssistantStore

function taskRow(id: string): { status: string, error: string | null, finished_at: number | null } {
  return sqlite.prepare('SELECT status, error, finished_at FROM chat_subagent_tasks WHERE id = ?').get(id) as {
    status: string, error: string | null, finished_at: number | null
  }
}

function notificationCount(): number {
  return (sqlite.prepare('SELECT count(*) AS n FROM chat_notifications WHERE user_id = ?').get(USER) as { n: number }).n
}

function subagentNamespace(fetchImpl: ReturnType<typeof vi.fn>): Env['SUBAGENT'] {
  return {
    idFromName: (name: string) => name,
    get: () => ({ fetch: fetchImpl }),
  } as unknown as Env['SUBAGENT']
}

function fakeState(): { state: DurableObjectState, storage: Map<string, unknown> } {
  const storage = new Map<string, unknown>()
  const state = {
    storage: {
      get: async (key: string) => storage.get(key),
      put: async (key: string, value: unknown) => { storage.set(key, value) },
      delete: async (key: string) => storage.delete(key),
      setAlarm: async () => undefined,
    },
  } as unknown as DurableObjectState
  return { state, storage }
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  env = testBindings(makeD1(sqlite))
  store = new AssistantStore(env.DB, USER, env)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('starting an asynchronous sub-agent', () => {
  async function runnerWith(namespace: Env['SUBAGENT'], waits: Promise<unknown>[]): Promise<AssistantRunner> {
    const target: Env = { ...env, SUBAGENT: namespace }
    return new AssistantRunner({
      store,
      env: target,
      ftsEnabled: false,
      origin: 'http://localhost',
      settings: await store.getSettings(),
      executionCtx: { waitUntil: (promise: Promise<unknown>) => { waits.push(promise) } } as unknown as ExecutionContext,
    })
  }

  it('runs the task in-isolate and finalizes its row when the object refuses the start', async () => {
    const fetchMock = vi.fn(async () => new Response('The object is overloaded', { status: 500 }))
    const waits: Promise<unknown>[] = []
    const runner = await runnerWith(subagentNamespace(fetchMock), waits)
    const parent = await store.createConversation('Parent')
    const started = await runner.startAsyncSubagent({ description: 'Read the notes', prompt: 'List them' }, parent.id)
    await Promise.all(waits)

    expect(started.status).toBe('running')
    expect(fetchMock, 'the refused start was not retried in a loop').toHaveBeenCalledTimes(1)
    const row = taskRow(started.taskId)
    expect(row.status, 'the task row was left running after the object refused the job').toBe('error')
    expect(row.error, 'the fallback failure was not recorded on the row').toBeTruthy()
    expect(row.finished_at, 'the task row was never closed').not.toBeNull()
    expect(notificationCount(), 'the reader was never told the task failed').toBe(1)
  })

  it('leaves the task to the object when the start is accepted', async () => {
    const fetchMock = vi.fn(async () => Response.json({ accepted: true }))
    const waits: Promise<unknown>[] = []
    const runner = await runnerWith(subagentNamespace(fetchMock), waits)
    const parent = await store.createConversation('Parent')
    const started = await runner.startAsyncSubagent({ description: 'Read the notes', prompt: 'List them' }, parent.id)
    await Promise.all(waits)

    expect(started.status).toBe('running')
    expect(waits, 'an accepted job was also run in the isolate').toHaveLength(0)
    expect(taskRow(started.taskId).status).toBe('running')
  })
})

describe('a sub-agent job inside its object', () => {
  it('gives the run a wall-clock deadline and closes the row as failed when the run cannot finish', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    const { state, storage } = fakeState()
    const parent = await store.createConversation('Parent')
    const taskId = await store.createSubagentTask({
      parentConversationId: parent.id,
      parentMessageId: null,
      callId: null,
      description: 'Read the notes',
      prompt: 'List them',
      modelId: null,
    })
    const runner = new SubagentRunner(state, env)
    const accepted = await runner.fetch(new Request('https://subagent/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userId: USER,
        taskId,
        description: 'Read the notes',
        prompt: 'List them',
        modelId: null,
        parentConversationId: parent.id,
        origin: 'http://localhost',
      }),
    }))
    expect(accepted.status).toBe(200)

    await runner.alarm()

    expect(timeoutSpy, 'the run was given no deadline signal').toHaveBeenCalledWith(SUBAGENT_MAX_MS)
    const row = taskRow(taskId)
    expect(row.status, 'an unfinished run left the task row running').toBe('error')
    expect(row.error).toBeTruthy()
    expect(row.finished_at).not.toBeNull()
    expect(storage.size, 'the finished job stayed in object storage').toBe(0)
    expect(notificationCount()).toBe(1)
  })
})