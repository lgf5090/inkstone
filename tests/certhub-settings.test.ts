import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createOrderSchema, settingsSchema } from '../src/shared/development/certhub/validation'
import { CERTHUB_LIMITS } from '../src/shared/development/certhub/limits'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { readSettings, updateSettings } from '../src/worker/development/certhub/store'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database
const USER = 'user-settings'

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

afterEach(() => sqlite.close())

describe('certhub settings and validation', () => {
  it('persists a first settings update even before a settings row exists', async () => {
    await updateSettings(db, USER, { default_ca: 'zerossl', max_active_certs: 12 })
    const settings = await readSettings(db, USER)
    expect(settings.defaultCa).toBe('zerossl')
    expect(settings.maxActiveCerts).toBe(12)
  })

  it('validates deployment webhook URL and secret settings', () => {
    expect(settingsSchema.safeParse({ deployWebhookUrl: 'https://hooks.example.com/certhub' }).success).toBe(true)
    expect(settingsSchema.safeParse({ deployWebhookUrl: '' }).success).toBe(true)
    expect(settingsSchema.safeParse({ deployWebhookUrl: 'http://hooks.example.com/certhub' }).success).toBe(false)
    expect(settingsSchema.safeParse({ deployWebhookUrl: 'https://127.0.0.1/hook' }).success).toBe(false)
    expect(settingsSchema.safeParse({ deployWebhookSecret: 'short' }).success).toBe(false)
    expect(settingsSchema.safeParse({ deployWebhookSecret: 'a'.repeat(16) }).success).toBe(true)
  })

  it('accepts orders up to the admin domain ceiling so runtime config decides the limit', () => {
    const domains = Array.from({ length: 30 }, (_, index) => ({ name: `d${index}.example.com` }))
    const parsed = createOrderSchema.safeParse({ domains })
    expect(parsed.success).toBe(true)
    const tooMany = Array.from({ length: CERTHUB_LIMITS.maxDomainsPerOrderCeiling + 1 }, (_, index) => ({
      name: `d${index}.example.com`,
    }))
    expect(createOrderSchema.safeParse({ domains: tooMany }).success).toBe(false)
  })
})