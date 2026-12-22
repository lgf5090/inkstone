// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { CHANNEL_KINDS } from '@shared/subscriptions/model'
import { listChannelsWithConfig, saveChannel } from '../src/worker/subscriptions/settings'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

function setup(): { env: ReturnType<typeof testBindings>; db: D1Database; probe: { maxInFlight: number; delayDecrypt: boolean } } {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const secrets = new Set<string>()
  const probe = { maxInFlight: 0, delayDecrypt: false }
  let inFlight = 0
  const vault = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (url: string, init: { body: string }) => {
        const body = JSON.parse(init.body) as { value?: unknown; ciphertext?: string }
        if (url.endsWith('/encrypt')) {
          const ciphertext = Buffer.from(JSON.stringify(body.value)).toString('base64')
          secrets.add(ciphertext)
          return Response.json({ ciphertext })
        }
        if (probe.delayDecrypt) {
          inFlight++
          probe.maxInFlight = Math.max(probe.maxInFlight, inFlight)
          await new Promise((resolve) => setTimeout(resolve, 10))
          inFlight--
        }
        const stored = body.ciphertext ?? ''
        if (!secrets.has(stored)) return new Response('no', { status: 422 })
        return Response.json({ value: JSON.parse(Buffer.from(stored, 'base64').toString('utf8')) })
      },
    }),
  } as unknown as DurableObjectNamespace
  return { env: testBindings(db, { CREDENTIAL_VAULT: vault }), db, probe }
}

describe('the configured channel list', () => {
  it('decrypts configured channels in parallel and keeps the declared order', async () => {
    const { env, db, probe } = setup()
    await saveChannel(env, db, 'u1', 'telegram', { enabled: true, config: { botToken: 'token-value', chatId: '42' } })
    await saveChannel(env, db, 'u1', 'gotify', { enabled: true, config: { serverUrl: 'https://gotify.example.com', appToken: 'app-token' } })
    probe.delayDecrypt = true
    const states = await listChannelsWithConfig(env, db, 'u1')
    expect(probe.maxInFlight).toBeGreaterThanOrEqual(2)
    expect(states.map((state) => state.kind)).toEqual([...CHANNEL_KINDS])
    const telegram = states.find((state) => state.kind === 'telegram')
    expect(telegram?.configured).toBe(true)
    expect(telegram?.config.chatId).toBe('42')
    expect(telegram?.config.botToken).not.toBe('token-value')
    expect(states.find((state) => state.kind === 'gotify')?.configured).toBe(true)
  })
})