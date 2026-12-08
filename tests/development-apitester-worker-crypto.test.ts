// @vitest-environment node
// The worker-side sealing layer around the shared credential vault: what goes in comes out, and the
// workspace / history / ticket id is part of the AAD, so a blob cannot be opened under another id.
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { newApiTesterId } from '../src/shared/development/api-tester/ids'
import { HISTORY_ENTRY_MAX_BYTES } from '../src/shared/development/api-tester/limits'
import {
  openHistory,
  openState,
  openWsTicket,
  sealHistory,
  sealState,
  sealWsTicket,
} from '../src/worker/development/api-tester/crypto'
import { CredentialVault } from '../src/worker/durable/credential-vault'
import type { Env } from '../src/worker/env'
import { testBindings, testDurableObjectNamespace } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const vaultStorage = new Map<string, unknown>()

function vaultState(): DurableObjectState {
  return {
    storage: {
      async get(key: string) {
        return vaultStorage.get(key)
      },
      async put(key: string, value: unknown) {
        vaultStorage.set(key, value)
      },
    },
    async blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> {
      return await fn()
    },
  } as unknown as DurableObjectState
}

let sqlite: DatabaseSync
let env: Env

beforeEach(() => {
  vaultStorage.clear()
  sqlite = new DatabaseSync(':memory:')
  const vault = new CredentialVault(vaultState())
  env = testBindings(makeD1(sqlite), {
    CREDENTIAL_VAULT: testDurableObjectNamespace((request) => vault.fetch(request)),
  })
})

afterEach(() => {
  sqlite.close()
})

describe('API Tester worker crypto', () => {
  it('round-trips a workspace state and refuses it under another workspace id', async () => {
    const workspaceId = newApiTesterId()
    const data = { version: 1, nodes: [{ id: 'n1', name: 'probe' }] }
    const { ciphertext, gzipBytes } = await sealState(env, workspaceId, data)
    expect(ciphertext.length).toBeGreaterThan(0)
    expect(gzipBytes).toBeGreaterThan(0)

    await expect(openState(env, workspaceId, ciphertext)).resolves.toEqual(data)
    await expect(openState(env, newApiTesterId(), ciphertext)).rejects.toMatchObject({ status: 502 })
  })

  it('refuses a history entry past its ceiling and round-trips one under it', async () => {
    const historyId = newApiTesterId()
    const entry = { url: 'https://api.example.com', body: 'x'.repeat(1024) }
    const ciphertext = await sealHistory(env, historyId, entry)
    await expect(openHistory(env, historyId, ciphertext)).resolves.toEqual(entry)

    const tooLarge = { body: 'x'.repeat(HISTORY_ENTRY_MAX_BYTES + 1) }
    await expect(sealHistory(env, historyId, tooLarge)).rejects.toMatchObject({ status: 413 })
  })

  it('round-trips a WebSocket ticket and refuses another ticket id', async () => {
    const ticketId = newApiTesterId()
    const payload = { url: 'wss://api.example.com/socket', headers: [] }
    const ciphertext = await sealWsTicket(env, ticketId, payload)
    await expect(openWsTicket(env, ticketId, ciphertext)).resolves.toEqual(payload)
    await expect(openWsTicket(env, newApiTesterId(), ciphertext)).rejects.toMatchObject({ status: 502 })
  })

  it('answers 502 for a corrupted blob instead of throwing a raw decode error', async () => {
    const workspaceId = newApiTesterId()
    await expect(openState(env, workspaceId, 'not-a-ciphertext')).rejects.toMatchObject({ status: 502 })
    await expect(openHistory(env, newApiTesterId(), 'v1~broken')).rejects.toMatchObject({ status: 502 })
  })
})
