// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse, errorLogContext } from '../src/worker/lib/errors'
import type { AppBindings } from '../src/worker/env'
import { subscriptionRoutes } from '../src/worker/routes/subscriptions'
import { enabledChannels } from '../src/worker/subscriptions/settings'
import { BULK_LIMIT, NAME_MAX, TREND_MONTHS } from '../src/shared/subscriptions/model'
import { formatDateInputInTimezone, parseDateInputInTimezone } from '../src/shared/subscriptions/time'
import { makeD1 } from './doubles/d1-sqlite'

const ALICE = 'user-alice'
const BOB = 'user-bob'

const mocks = vi.hoisted(() => ({ userId: '' }))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', mocks.userId)
    await next()
  },
}))

/**
 * A stand-in for the credential vault: base64 in, base64 out.
 *
 * The real one encrypts; what the routes depend on is only that a value survives the round trip and
 * that the stored form is not the plaintext, which is what this proves without a Durable Object.
 */
const secrets = new Map<string, string>()
const vault = {
  idFromName: (name: string) => name,
  get: () => ({
    fetch: async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { scope: string; value?: unknown; ciphertext?: string }
      if (url.endsWith('/encrypt')) {
        const ciphertext = Buffer.from(JSON.stringify(body.value)).toString('base64')
        secrets.set(ciphertext, body.scope)
        return Response.json({ ciphertext })
      }
      const stored = body.ciphertext ?? ''
      if (!secrets.has(stored)) return new Response('no', { status: 422 })
      return Response.json({ value: JSON.parse(Buffer.from(stored, 'base64').toString('utf8')) })
    },
  }),
}

let sqlite: DatabaseSync
let db: D1Database

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.route('/api/subscriptions', subscriptionRoutes)

function env() {
  return { DB: db, CREDENTIAL_VAULT: vault } as unknown as AppBindings['Bindings']
}

async function send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const init: RequestInit = { method, headers }
  if (body !== undefined) {
    init.headers = { ...init.headers, 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return app.request(`/api/subscriptions${path === '/' ? '' : path}`, init, env())
}

async function json<T>(response: Response): Promise<T> {
  return await response.json() as T
}

function instrumentDb(inner: D1Database) {
  const stats = { queries: 0, batches: 0 }
  let inBatch = false
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => new Proxy(statement, {
    get(target, prop) {
      if (prop === 'bind') {
        return (...args: unknown[]) => {
          const bound = (target as { bind: (...values: unknown[]) => D1PreparedStatement }).bind(...args)
          return wrap(bound)
        }
      }
      if (prop === 'first' || prop === 'all' || prop === 'run' || prop === 'raw') {
        return (...args: unknown[]) => {
          if (!inBatch) stats.queries++
          const method = (target as unknown as Record<string, (...values: unknown[]) => unknown>)[prop as string]!
          return method.apply(target, args)
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value
    },
  })
  const database = new Proxy(inner, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql: string) => wrap(target.prepare(sql))
      }
      if (prop === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          stats.batches++
          inBatch = true
          try {
            return await target.batch(statements)
          } finally {
            inBatch = false
          }
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value
    },
  })
  return { db: database, stats }
}

const DAY = 86_400_000

function inDays(days: number): string {
  return formatDateInputInTimezone(Date.now() + days * DAY, 'Asia/Shanghai')
}

async function create(overrides: Record<string, unknown> = {}) {
  const response = await send('POST', '/', {
    name: 'Netflix',
    customType: 'streaming',
    category: 'family',
    amount: 60,
    currency: 'CNY',
    expiryDate: inDays(20),
    periodValue: 1,
    periodUnit: 'month',
    ...overrides,
  })
  expect(response.status).toBe(201)
  return await json<any>(response)
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  secrets.clear()
  mocks.userId = ALICE
})

describe('creating a subscription', () => {
  it('stores it with the preset rules and an opening receipt', async () => {
    const detail = await create()
    expect(detail.item.name).toBe('Netflix')
    expect(detail.item.amount).toBe(60)
    expect(detail.rules).toHaveLength(4)
    expect(detail.payments).toHaveLength(1)
    expect(detail.payments[0].kind).toBe('initial')
    expect(detail.payments[0].amount).toBe(60)
    expect(detail.item.paymentCount).toBe(1)
    expect(detail.item.paidByCurrency).toEqual([{ currency: 'CNY', amount: 60 }])
    expect(detail.item.daysRemaining).toBeGreaterThanOrEqual(19)
  })

  it('stores plan metadata and uses the intro price for the opening receipt', async () => {
    const detail = await create({ paymentMethod: 'Card', managementUrl: 'https://example.com/manage', pausedUntil: inDays(5), fixedTerm: true, introPrice: 9 })
    expect(detail.item).toMatchObject({ paymentMethod: 'Card', managementUrl: 'https://example.com/manage', fixedTerm: true, introPrice: 9 })
    expect(detail.item.pausedUntil).not.toBeNull()
    expect(detail.payments[0].amount).toBe(9)
  })

  it('refuses non-web management URLs', async () => {
    const response = await send('POST', '/', { name: 'Bad link', expiryDate: inDays(3), managementUrl: 'javascript:alert(1)' })
    expect(response.status).toBe(400)
  })

  it('reads a bare expiry date in the account timezone', async () => {
    await send('PUT', '/settings', { timezone: 'Asia/Shanghai' })
    const detail = await create({ expiryDate: '2027-12-21' })
    expect(detail.item.expiryDate).toBe('2027-12-20T16:00:00.000Z')
  })

  it('rolls a past expiry forward instead of storing it', async () => {
    const detail = await create({ expiryDate: inDays(-45) })
    expect(Date.parse(detail.item.expiryDate)).toBeGreaterThan(Date.now())
  })

  it('refuses a nameless subscription', async () => {
    const response = await send('POST', '/', { name: '  ', expiryDate: inDays(3) })
    expect(response.status).toBe(400)
  })

  it('refuses dates that are not strict calendar days', async () => {
    for (const expiryDate of ['2026-1-1', 'Dec 1 2026', '2026-02-30']) {
      const response = await send('POST', '/', { name: 'Bad date', expiryDate })
      expect(response.status).toBe(400)
    }
  })

  it('refuses a period past the cap instead of clamping it', async () => {
    const response = await send('POST', '/', { name: 'Long cycle', expiryDate: inDays(5), periodValue: 9999 })
    expect(response.status).toBe(400)
  })

  it('accepts a zero amount and keeps the amount error accurate', async () => {
    const detail = await create({ amount: 0 })
    expect(detail.item.amount).toBe(0)
    const response = await send('POST', '/', { name: 'Too much', expiryDate: inDays(5), amount: 2_000_000_000 })
    expect(response.status).toBe(400)
  })

  it('refuses an unknown currency', async () => {
    const response = await send('POST', '/', { name: 'X', expiryDate: inDays(3), currency: 'BTC' })
    expect(response.status).toBe(400)
  })

  it('refuses a lunar date outside the table', async () => {
    const response = await send('POST', '/', {
      name: 'Old',
      expiryDate: '1850-01-01',
      useLunar: true,
      periodValue: 1,
      periodUnit: 'year',
    })
    expect(response.status).toBe(400)
  })
})

describe('the bundle', () => {
  it('answers with items, labels, settings, channels and the overview', async () => {
    await create()
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.items).toHaveLength(1)
    expect(bundle.categories).toEqual([{ name: 'family', icon: '', color: '' }])
    expect(bundle.types).toEqual([{ name: 'streaming', icon: '', color: '' }])
    expect(bundle.settings.timezone).toBe('Asia/Shanghai')
    // Named rather than counted: a settings screen that lost a row, or gained one the sweep cannot send
    // to, is the thing a reader notices, and a count answers neither.
    expect(bundle.channels.map((channel: { kind: string }) => channel.kind)).toEqual([
      'inapp', 'telegram', 'notifyx', 'webhook', 'wechatbot', 'email', 'bark', 'gotify', 'serverchan', 'pushplus',
    ])
    expect(bundle.channels.every((channel: any) => channel.configured === false)).toBe(true)
    expect(bundle.overview.active.total).toBe(1)
    expect(bundle.overview.months).toHaveLength(TREND_MONTHS)
    // One charged day — the opening receipt — and the window's own calendar day is what the unit tests
    // over `dailySpend` pin, so this only checks the field is wired and converted.
    expect(bundle.overview.daily).toEqual([{ date: expect.any(String), amount: 60 }])
    expect(bundle.overview.timezone).toBe('Asia/Shanghai')
  })

  it('refreshes only the dashboard through its own endpoint', async () => {
    await create({ amount: 120 })
    const response = await json<any>(await send('GET', '/overview'))
    expect(response.overview.active.total).toBe(1)
    expect(response.overview.monthly.amount).toBe(120)
    expect(response.overview.timezone).toBe('Asia/Shanghai')
    expect(response.items).toBeUndefined()
  })

  it('does not report a multi-period renewal as a price rise', async () => {
    const created = await create({ amount: 10, periodValue: 1, periodUnit: 'month' })
    const renewed = await send('POST', `/${created.item.id}/renew`, { paymentDate: inDays(1), periodMultiplier: 3 })
    expect(renewed.status).toBe(200)
    const body = await json<any>(await send('GET', '/overview'))
    expect(body.overview.priceChanges).toEqual([])
  })

  it('counts the month the receipt was written in', async () => {
    await create({ amount: 120 })
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.overview.monthly.amount).toBe(120)
    expect(bundle.overview.yearly.amount).toBe(120)
  })

  it('carries the yearly ceiling into the overview the dashboard reads', async () => {
    await create({ amount: 3000 })
    await send('PUT', '/settings', { budgetYearly: 2400 })
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.overview.yearlyBudget.limit).toBe(2400)
    expect(bundle.overview.yearlyBudget.amount).toBe(3000)
    expect(bundle.overview.yearlyBudget.over).toBe(true)
    // A year already past its ceiling has no room left to spread over the months.
    expect(bundle.overview.yearlyBudget.perMonthLeft).toBeNull()
    // The month is a separate question: the same receipt is that month's whole spend, and no ceiling
    // was set for it.
    expect(bundle.overview.budget.over).toBe(false)
  })

  it('lists every ceiling the account set, including the category that has spent nothing', async () => {
    await create({ amount: 300 })
    await send('PUT', '/settings', { budgetCategories: { family: 500, books: 100 } })
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.overview.categoryBudgets).toEqual([
      { label: 'family', limit: 500, amount: 300, over: false },
      { label: 'books', limit: 100, amount: 0, over: false },
    ])
  })
})

describe('updating', () => {
  it('does not rewrite the opening receipt when the plan price changes', async () => {
    const created = await create()
    const detail = await json<any>(await send('PUT', `/${created.item.id}`, {
      name: 'Netflix',
      amount: 88,
      expiryDate: formatDateInputInTimezone(created.item.expiryDate, 'Asia/Shanghai'),
    }))
    expect(detail.item.amount).toBe(88)
    expect(detail.payments).toHaveLength(1)
    expect(detail.payments[0].amount).toBe(60)
  })

  it('keeps an expired subscription expired when only its metadata is edited', async () => {
    const created = await create()
    const past = inDays(-5)
    const pastMs = parseDateInputInTimezone(past, 'Asia/Shanghai').getTime()
    sqlite.prepare('UPDATE sub_item SET expiry_date = ? WHERE id = ?').run(pastMs, created.item.id)
    const detail = await json<any>(await send('PUT', `/${created.item.id}`, {
      name: 'Netflix renamed',
      amount: 60,
      expiryDate: past,
    }))
    expect(detail.item.expiryDate).toBe(new Date(pastMs).toISOString())
    expect(detail.payments).toHaveLength(1)
  })

  it('toggles the subscription off without touching its dates', async () => {
    const created = await create()
    const detail = await json<any>(await send('POST', `/${created.item.id}/toggle`, { isActive: false }))
    expect(detail.item.isActive).toBe(false)
    expect(detail.item.expiryDate).toBe(created.item.expiryDate)
  })

  /**
   * Deletion is two steps now, and this is the test that says which one destroys what.
   *
   * It used to assert that one `DELETE` cleared `sub_payment` too — which is precisely the behaviour the
   * trash exists to remove, since a mis-tap was erasing years of receipts with the row.
   */
  it('trashes the subscription, and only a purge takes the receipts with it', async () => {
    const created = await create({ amount: 60 })
    expect((await send('DELETE', `/${created.item.id}`)).status).toBe(200)
    const before = sqlite.prepare(`SELECT COUNT(*) AS count FROM sub_payment`).get() as { count: number }
    expect(before.count).toBe(1)

    expect((await send('DELETE', `/${created.item.id}/purge`)).status).toBe(200)
    expect((await send('GET', `/${created.item.id}`)).status).toBe(404)
    const after = sqlite.prepare(`SELECT COUNT(*) AS count FROM sub_payment`).get() as { count: number }
    expect(after.count).toBe(0)
  })
})

describe('renewing', () => {
  it('extends from the current expiry in cycle mode', async () => {
    const created = await create()
    const detail = await json<any>(await send('POST', `/${created.item.id}/renew`, { periodMultiplier: 2 }))
    const before = Date.parse(created.item.expiryDate)
    const after = Date.parse(detail.item.expiryDate)
    expect(after).toBeGreaterThan(before)
    expect(detail.payments).toHaveLength(2)
    expect(detail.payments[0].kind).toBe('manual')
    expect(detail.payments[0].amount).toBe(120)
    expect(detail.payments[0].periodCount).toBe(2)
  })

  it('starts a fresh term from the payment date in reset mode', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-31T04:00:00.000Z'))
    try {
      const created = await create({ subscriptionMode: 'reset', expiryDate: inDays(40) })
      const detail = await json<any>(await send('POST', `/${created.item.id}/renew`, {}))
      const localDay = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(detail.item.expiryDate))
      expect(localDay).toBe('2026-02-28')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('payment history', () => {
  it('reverts the expiry date when a receipt is removed', async () => {
    const created = await create()
    const renewed = await json<any>(await send('POST', `/${created.item.id}/renew`, {}))
    const manual = renewed.payments.find((payment: any) => payment.kind === 'manual')
    const reverted = await json<any>(await send('DELETE', `/${created.item.id}/payments/${manual.id}`))
    expect(Date.parse(reverted.item.expiryDate)).toBe(Date.parse(created.item.expiryDate))
    expect(reverted.payments).toHaveLength(1)
  })

  it('edits a receipt without moving the expiry date', async () => {
    const created = await create()
    const initial = created.payments[0]
    const detail = await json<any>(await send('PUT', `/${created.item.id}/payments/${initial.id}`, { amount: 42 }))
    expect(detail.payments[0].amount).toBe(42)
    expect(detail.item.expiryDate).toBe(created.item.expiryDate)
  })
})

describe('reminder rules', () => {
  it('applies the preset over whatever was there', async () => {
    const created = await create()
    await send('PUT', `/${created.item.id}/reminders`, { rules: [{ type: 'on_expiry', value: 0, unit: 'days' }] })
    const after = await json<any>(await send('POST', `/${created.item.id}/reminders`, { preset: true }))
    expect(after.rules).toHaveLength(4)
    expect(after.rules.map((rule: any) => rule.value)).toEqual([7, 3, 1, 0])
  })

  it('reports the next reminder', async () => {
    const created = await create({ expiryDate: inDays(10) })
    const answer = await json<any>(await send('GET', `/${created.item.id}/next-reminder`))
    expect(answer.nextReminder).not.toBeNull()
    expect(answer.allUpcoming.length).toBeGreaterThan(0)
  })

  it('refuses a rule that does not exist', async () => {
    const created = await create()
    expect((await send('DELETE', `/${created.item.id}/reminders/nope`)).status).toBe(404)
  })

  it('refuses malformed rule lists instead of normalising them', async () => {
    const created = await create()
    for (const rules of [
      [null],
      [42],
      [{ type: 'bogus', value: 1, unit: 'days' }],
      [{ type: 'before_expiry', value: -1, unit: 'days' }],
      [{ type: 'before_expiry', value: 1, unit: 'weeks' }],
    ]) {
      const response = await send('PUT', `/${created.item.id}/reminders`, { rules })
      expect(response.status).toBe(400)
    }
    const detail = await json<any>(await send('GET', `/${created.item.id}`))
    expect(detail.rules).toHaveLength(4)
  })

  it('refuses more rules than the cap instead of truncating them', async () => {
    const created = await create()
    const rules = Array.from({ length: 13 }, (_, index) => ({ type: 'before_expiry', value: index + 1, unit: 'days' }))
    expect((await send('PUT', `/${created.item.id}/reminders`, { rules })).status).toBe(400)
    expect((await send('PUT', `/${created.item.id}/reminders`, { rules: rules.slice(0, 10) })).status).toBe(200)
    expect((await send('POST', `/${created.item.id}/reminders`, { type: 'on_expiry', value: 0, unit: 'days' })).status).toBe(409)
  })

  it('separates a missing subscription from a full rule list', async () => {
    const missing = await send('POST', '/sub-missing/reminders', { type: 'on_expiry', value: 0, unit: 'days' })
    expect(missing.status).toBe(404)
  })

  it('refuses an invalid rule on the single-rule endpoints', async () => {
    const created = await create()
    expect((await send('POST', `/${created.item.id}/reminders`, { type: 'bogus' })).status).toBe(400)
    const [rule] = (await json<any>(await send('GET', `/${created.item.id}/reminders`))).rules
    expect((await send('PUT', `/${created.item.id}/reminders/${rule.id}`, { value: -3 })).status).toBe(400)
  })
})

describe('settings', () => {
  it('saves a time zone and normalises the hours', async () => {
    const answer = await json<any>(await send('PUT', '/settings', {
      timezone: 'Europe/London',
      notificationHours: ['8', '20', '8'],
    }))
    expect(answer.settings.timezone).toBe('Europe/London')
    expect(answer.settings.notificationHours).toEqual(['08', '20'])
  })

  it('saves and reads the digest schedule without changing ordinary reminder hours', async () => {
    const saved = await json<any>(await send('PUT', '/settings', { digest: 'weekly', digestHour: '9', notificationHours: ['08', '20'] }))
    expect(saved.settings).toMatchObject({ digest: 'weekly', digestHour: 9, notificationHours: ['08', '20'] })
    expect((await json<any>(await send('GET', '/settings'))).settings).toMatchObject({ digest: 'weekly', digestHour: 9 })
  })

  it('refuses a digest frequency or hour the scheduler cannot honour', async () => {
    expect((await send('PUT', '/settings', { digest: 'monthly' })).status).toBe(400)
    expect((await send('PUT', '/settings', { digestHour: 24 })).status).toBe(400)
  })

  it('refuses notification hours that cannot match the scheduler', async () => {
    const response = await send('PUT', '/settings', { notificationHours: ['08:00'] })
    expect(response.status).toBe(400)
  })

  it('refuses a time zone that does not exist', async () => {
    expect((await send('PUT', '/settings', { timezone: 'Mars/Olympus' })).status).toBe(400)
  })

  it('keeps the month and the year apart, and reads back what the account set', async () => {
    const saved = await json<any>(await send('PUT', '/settings', { budgetMonthly: 200, budgetYearly: 2400 }))
    expect(saved.settings.budgetMonthly).toBe(200)
    expect(saved.settings.budgetYearly).toBe(2400)
    const read = await json<any>(await send('GET', '/settings'))
    expect(read.settings.budgetYearly, 'the yearly ceiling survives the round trip').toBe(2400)
    // A row that already exists is written by the update clause, not by the insert values — and a column
    // left out of that clause keeps whatever the first save put in it, quietly, forever.
    expect((await json<any>(await send('PUT', '/settings', { budgetYearly: 900 }))).settings.budgetYearly).toBe(900)
    expect((await json<any>(await send('GET', '/settings'))).settings.budgetYearly).toBe(900)
    // One ceiling named in a save must not be read as the other one being given up.
    const half = await json<any>(await send('PUT', '/settings', { budgetMonthly: null }))
    expect(half.settings.budgetMonthly).toBeNull()
    expect(half.settings.budgetYearly).toBe(900)
  })

  it('saves the category ceilings as the whole map the editor shows', async () => {
    const saved = await json<any>(await send('PUT', '/settings', { budgetCategories: { streaming: 600, books: 200 } }))
    expect(saved.settings.budgetCategories).toEqual({ streaming: 600, books: 200 })
    // A second save is the map again rather than a merge: leaving a name out is the reader removing its ceiling.
    const changed = await json<any>(await send('PUT', '/settings', { budgetCategories: { streaming: 900 } }))
    expect(changed.settings.budgetCategories).toEqual({ streaming: 900 })
    expect((await json<any>(await send('GET', '/settings'))).settings.budgetCategories).toEqual({ streaming: 900 })
    expect((await json<any>(await send('PUT', '/settings', { budgetCategories: {} }))).settings.budgetCategories).toEqual({})
  })

  it('refuses a ceiling the app could not enforce with', async () => {
    expect((await send('PUT', '/settings', { budgetCategories: { streaming: 'cheap' } })).status).toBe(400)
    expect((await send('PUT', '/settings', { budgetCategories: 'streaming:600' })).status).toBe(400)
    // The account keeps what it had rather than half-adopting what did not land.
    expect((await json<any>(await send('GET', '/settings'))).settings.budgetCategories).toEqual({})
  })

  it('rotates an inbound token and never stores it in the clear', async () => {
    const first = await json<any>(await send('POST', '/inbound-token'))
    expect(first.token).toHaveLength(20)
    const row = sqlite.prepare(`SELECT inbound_token_hash, inbound_token_hint FROM sub_settings`).get() as {
      inbound_token_hash: string
      inbound_token_hint: string
    }
    expect(row.inbound_token_hash).not.toBe(first.token)
    expect(row.inbound_token_hint).toBe(first.token.slice(-4))
  })
})

describe('channels', () => {
  it('stores a configuration encrypted and reports only a hint', async () => {
    const saved = await json<any>(await send('PUT', '/channels/telegram', {
      enabled: true,
      config: { botToken: 'secret-token-1234', chatId: '42' },
    }))
    expect(saved.channel.enabled).toBe(true)
    expect(saved.channel.configured).toBe(true)
    expect(saved.channel.hint).toBe('••••1234')

    const listed = await json<any>(await send('GET', '/channels'))
    const telegram = listed.channels.find((channel: any) => channel.kind === 'telegram')
    expect(JSON.stringify(listed)).not.toContain('secret-token-1234')
    expect(telegram.configured).toBe(true)

    const row = sqlite.prepare(`SELECT config_ciphertext FROM sub_channel WHERE kind = 'telegram'`).get() as {
      config_ciphertext: string
    }
    expect(row.config_ciphertext).not.toContain('secret-token-1234')
  })

  it('keeps a stored secret when the form leaves it blank', async () => {
    await send('PUT', '/channels/telegram', { config: { botToken: 'secret-token-1234', chatId: '42' } })
    const second = await send('PUT', '/channels/telegram', { config: { botToken: '', chatId: '43' } })
    expect(second.status).toBe(200)
    const stored = await json<any>(await send('GET', '/channels'))
    expect(stored.channels.find((channel: any) => channel.kind === 'telegram').hint).toBe('••••1234')
    const decrypted = secrets.size
    expect(decrypted).toBeGreaterThan(0)
  })

  it('refuses a channel missing a required field', async () => {
    expect((await send('PUT', '/channels/webhook', { config: { url: '' } })).status).toBe(400)
  })

  it('refuses a field that is not a URL', async () => {
    expect((await send('PUT', '/channels/webhook', { config: { url: 'not-a-url' } })).status).toBe(400)
  })

  it('returns safe editable configuration without exposing secrets', async () => {
    await send('PUT', '/channels/telegram', { config: { botToken: 'secret-token-value', chatId: '42' } })
    const response = await send('GET', '/channels')
    const body = await json<any>(response)
    const telegram = body.channels.find((channel: any) => channel.kind === 'telegram')
    expect(telegram.config).toEqual({ botToken: '', chatId: '42' })
    expect(telegram.configuredFields).toEqual(['botToken'])
    expect(JSON.stringify(body)).not.toContain('secret-token-value')
  })

  it('clears one optional field without storing an empty vault value', async () => {
    await send('PUT', '/channels/pushplus', { config: { token: 'secret-token-value', topic: 'daily' } })
    const cleared = await send('PUT', '/channels/pushplus', { config: { topic: '' } })
    expect(cleared.status).toBe(200)
    const body = await json<any>(await send('GET', '/channels'))
    const pushplus = body.channels.find((channel: any) => channel.kind === 'pushplus')
    expect(pushplus.config.topic).toBeUndefined()
    expect(pushplus.configuredFields).toEqual(['token'])
  })

  it('clears a channel without deleting its row', async () => {
    await send('PUT', '/channels/telegram', { config: { botToken: 'x'.repeat(12), chatId: '42' } })
    const after = await json<any>(await send('DELETE', '/channels/telegram'))
    expect(after.channels.find((channel: any) => channel.kind === 'telegram').configured).toBe(false)
  })

  it('turns the in-app channel on when there is no vault to ask', async () => {
    // Nothing about this channel is a credential, so a deployment that cannot encrypt must still be able to
    // deliver into the reader's own inbox. A kind that does hold a token must still refuse — that is the
    // other half of the same rule, and the reason this is not simply "skip the vault".
    const noVault = { DB: db } as unknown as AppBindings['Bindings']
    const response = await app.request('/api/subscriptions/channels/inapp', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    }, noVault)
    expect(response.status).toBe(200)
    const saved = await json<{ channel: { enabled: boolean, configured: boolean, hint: string } }>(response)
    expect(saved.channel.enabled).toBe(true)
    expect(saved.channel.configured).toBe(true)
    expect(saved.channel.hint).toBe('')

    const telegram = await app.request('/api/subscriptions/channels/telegram', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, config: { botToken: 'x'.repeat(12), chatId: '42' } }),
    }, noVault)
    expect(telegram.status).not.toBe(200)
  })

  it('hands the sweep an in-app channel that has nothing to decrypt', async () => {
    await send('PUT', '/channels/inapp', { enabled: true })
    const noVault = { DB: db } as unknown as AppBindings['Bindings']
    const channels = await enabledChannels(noVault, db, mocks.userId)
    expect(channels.map((channel) => channel.kind)).toContain('inapp')
    // A row that was never saved is not a channel that can send, and an account's rows stay its own.
    const other = await enabledChannels(noVault, db, BOB)
    expect(other).toEqual([])
  })
})

describe('bulk actions', () => {
  it('changes every subscription the call names', async () => {
    const first = await create({ name: 'First' })
    const second = await create({ name: 'Second' })
    const response = await send('POST', '/bulk', { action: 'deactivate', ids: [first.item.id, second.item.id] })
    expect(response.status).toBe(200)
    expect((await json<any>(response)).changed).toBe(2)
  })

  it('rewrites the category of one plan, and of several, with the timestamp still a timestamp', async () => {
    const before = Date.now()
    const only = await create({ name: 'Only', category: '旧分类' })
    const manyFirst = await create({ name: 'Many first', category: '旧分类' })
    const manySecond = await create({ name: 'Many second', category: '旧分类' })

    const single = await send('POST', '/bulk', { action: 'set_category', ids: [only.item.id, 'missing-id'], category: ' 影音 ' })
    expect(single.status).toBe(200)
    expect((await json<any>(single)).changed).toBe(1)
    const onlyDetail = await json<any>(await send('GET', `/${only.item.id}`))
    expect(onlyDetail.item.category).toBe('影音')
    expect(onlyDetail.item.updatedAt).not.toBe(only.item.id)
    expect(onlyDetail.item.updatedAt).not.toBe('影音')
    expect(Date.parse(onlyDetail.item.updatedAt)).toBeGreaterThanOrEqual(before)

    const several = await send('POST', '/bulk', { action: 'set_category', ids: [manyFirst.item.id, manySecond.item.id], category: '影音' })
    expect(several.status).toBe(200)
    expect((await json<any>(several)).changed).toBe(2)
    const bundle = await json<any>(await send('GET', '/'))
    const byName = new Map<string, any>(bundle.items.map((item: any) => [item.name, item]))
    expect(byName.get('Many first')?.category).toBe('影音')
    expect(byName.get('Many second')?.category).toBe('影音')
    expect(Date.parse(byName.get('Many first')?.updatedAt ?? '')).toBeGreaterThanOrEqual(before)
  })

  it('refuses a list past the cap instead of quietly doing the first two hundred', async () => {
    const ids = Array.from({ length: BULK_LIMIT + 1 }, (_, index) => `sub-${index}`)
    const response = await send('POST', '/bulk', { action: 'deactivate', ids })
    expect(response.status).toBe(400)
    expect((await json<any>(response)).error.message).toContain(String(BULK_LIMIT))
  })
})

describe('importing rows', () => {
  it('stores fifty rows with a handful of D1 round trips and full receipts and rules', async () => {
    const instrumented = instrumentDb(db)
    db = instrumented.db
    const rows = Array.from({ length: 50 }, (_, index) => ({
      name: `Plan ${index + 1}`,
      customType: index % 2 === 0 ? '流媒体' : '工具',
      category: `分类${index % 3}`,
      amount: 10 + index,
      currency: 'CNY',
      expiryDate: inDays(10 + index),
      periodValue: 1,
      periodUnit: 'month',
    }))
    const response = await send('POST', '/import', { rows }, { 'CF-Connecting-IP': '203.0.113.9' })
    expect(response.status).toBe(200)
    const result = await json<{ created: number; skipped: unknown[] }>(response)
    expect(result).toEqual({ created: 50, skipped: [] })
    expect(instrumented.stats.batches).toBeLessThanOrEqual(6)
    expect(instrumented.stats.queries).toBeLessThanOrEqual(8)

    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.items).toHaveLength(50)
    expect(bundle.items.every((item: any) => item.paymentCount === 1 && item.reminderRules.length === 4)).toBe(true)
    expect(bundle.types.map((label: any) => label.name).sort()).toEqual(['工具', '流媒体'])
    expect(bundle.categories.map((label: any) => label.name).sort()).toEqual(['分类0', '分类1', '分类2'])
  })

  it('keeps the good rows of a mixed file and names each rejected line', async () => {
    const rows: unknown[] = [
      { name: 'Good one', amount: 10, currency: 'CNY', expiryDate: inDays(10) },
      { name: '', amount: 10, currency: 'CNY', expiryDate: inDays(10) },
      'not a row',
      { name: 'Good two', amount: 20, currency: 'CNY', expiryDate: inDays(12), customType: 'AI', category: '工具' },
      { name: 'Bad date', amount: 5, currency: 'CNY', expiryDate: '2026-13-45' },
      { name: 'x'.repeat(200), amount: 5, currency: 'CNY', expiryDate: inDays(5) },
      { name: 'Good three', amount: 30, currency: 'CNY', expiryDate: inDays(14), useLunar: true, category: '娱乐' },
    ]
    const response = await send('POST', '/import', { rows }, { 'CF-Connecting-IP': '203.0.113.10' })
    expect(response.status).toBe(200)
    const result = await json<any>(response)
    expect(result.created).toBe(3)
    expect(result.skipped).toEqual([
      { row: 2, reason: 'A name is required' },
      { row: 3, reason: 'Not a row' },
      { row: 5, reason: 'Expiry date is not a date' },
      { row: 6, reason: `Name is longer than ${NAME_MAX} characters` },
    ])
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.items.map((item: any) => item.name).sort()).toEqual(['Good one', 'Good three', 'Good two'])
    expect(bundle.items.every((item: any) => item.paymentCount === 1 && item.reminderRules.length === 4)).toBe(true)
  })

  it('rolls back a failed chunk, reports its lines, and still writes later chunks', async () => {
    sqlite.exec(`CREATE TRIGGER fail_one BEFORE INSERT ON sub_item WHEN NEW.name = 'Boom' BEGIN SELECT RAISE(ABORT, 'boom'); END`)
    const rows = Array.from({ length: 22 }, (_, index) => ({
      name: index === 4 ? 'Boom' : `Plan ${index + 1}`,
      amount: 10,
      currency: 'CNY',
      expiryDate: inDays(10),
      periodValue: 1,
      periodUnit: 'month',
    }))
    const response = await send('POST', '/import', { rows }, { 'CF-Connecting-IP': '203.0.113.11' })
    expect(response.status).toBe(200)
    const result = await json<any>(response)
    expect(result.created).toBe(7)
    expect(result.skipped.map((entry: any) => entry.row)).toEqual(Array.from({ length: 15 }, (_, index) => index + 1))
    expect(result.skipped.every((entry: any) => entry.reason === 'The row could not be saved')).toBe(true)
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.items.map((item: any) => item.name).sort()).toEqual(
      Array.from({ length: 7 }, (_, index) => `Plan ${index + 16}`).sort(),
    )
  })
})

describe('safe subscription errors', () => {
  it('removes upstream URLs, credentials, SQL, and stack detail from log context', () => {
    const context = errorLogContext(new Error('https://api.example.com/path?token=secret authorization=Bearer abc SELECT * FROM users\n at handler'))
    expect(context.message).toContain('[url]')
    expect(context.message).toContain('[redacted]')
    expect(context.message).toContain('[sql]')
    expect(context.message).not.toContain('secret')
    expect(context.message).not.toContain('users')
    expect(context.message).not.toContain('handler')
  })
})

describe('the rate table behind the dashboard', () => {
  /**
   * Which of the two ways the numbers came in is asserted as a set rather than a value because the suite
   * does not stand between this test and the currency service: an account read with the network up answers
   * `feed`, one read with it down answers `approximate`, and both are honest answers.
   */
  it('says where the totals got their rates, and which currency they are added up in', async () => {
    const bundle = await json<any>(await send('GET', '/'))
    expect(['feed', 'approximate']).toContain(bundle.overview.rates.source)
    expect(bundle.overview.rates.base).toBe('CNY')
    expect(bundle.overview.rates.basePriced).toBe(true)
    expect(bundle.overview.rates.unpriced).toEqual([])
  })

  it('shares one upstream refresh across overlapping requests', async () => {
    const originalFetch = globalThis.fetch
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    vi.stubGlobal('fetch', async () => {
      calls++
      await gate
      return Response.json({ rates: { USD: 7 } })
    })
    try {
      const first = send('POST', '/rates/refresh')
      const second = send('POST', '/rates/refresh')
      release()
      expect((await first).status).toBe(200)
      expect((await second).status).toBe(200)
      expect(calls).toBe(1)
    } finally {
      vi.unstubAllGlobals()
      globalThis.fetch = originalFetch
    }
  })

  it('limits repeated import work per account and caller', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await send('POST', '/import', { rows: [] }, { 'CF-Connecting-IP': '203.0.113.8' })).status).toBe(200)
    }
    const limited = await send('POST', '/import', { rows: [] }, { 'CF-Connecting-IP': '203.0.113.8' })
    expect(limited.status).toBe(429)
    expect((await json<any>(limited)).error.code).toBe('too_many_attempts')
  })

  it('forgets the cached day when asked and answers with what it holds now', async () => {
    const response = await send('POST', '/rates/refresh')
    expect(response.status).toBe(200)
    const body = await json<{ source: string, at: number | null }>(response)
    expect(['feed', 'approximate']).toContain(body.source)
  })
})

describe('what has been paid on one plan', () => {
  /**
   * The case a single total got wrong: a reader who pays one bill in dollars and the next in yuan has
   * paid two things, and `¥120` or `$120` would each be a number the account never spent.
   */
  it('records a refund as negative income without moving the expiry', async () => {
    const created = await create({ amount: 60 })
    const expiry = created.item.expiryDate
    const response = await send('POST', `/${created.item.id}/refunds`, { date: '2026-11-26', amount: 20, note: 'partial refund' })
    expect(response.status).toBe(201)
    const detail = await json<any>(response)
    expect(detail.payments.find((payment: { kind: string }) => payment.kind === 'refund')).toMatchObject({ kind: 'refund', amount: -20, currency: 'CNY' })
    expect(detail.item.expiryDate).toBe(expiry)
    expect(detail.item.paidByCurrency).toEqual([{ currency: 'CNY', amount: 40 }])
    expect(detail.yearlySpend[0].amount).toBe(40)
  })

  it('refuses a refund without a positive amount', async () => {
    const created = await create()
    expect((await send('POST', `/${created.item.id}/refunds`, { date: '2026-11-26', amount: 0 })).status).toBe(400)
  })

  it('keeps receipts in different currencies apart rather than adding them', async () => {
    const created = await create({ amount: 60, currency: 'CNY' })
    await send('PUT', `/${created.item.id}/payments/${created.payments[0].id}`, { currency: 'USD' })
    await send('POST', `/${created.item.id}/renew`, { amount: 60 })

    const detail = await json<any>(await send('GET', `/${created.item.id}`))
    expect(detail.item.paymentCount).toBe(2)
    expect(detail.item.paidByCurrency).toHaveLength(2)
    expect(detail.item.paidByCurrency).toEqual(
      expect.arrayContaining([{ currency: 'USD', amount: 60 }, { currency: 'CNY', amount: 60 }]),
    )
  })
})

describe('one account cannot see another', () => {
  it('answers 404 for somebody else id', async () => {
    const created = await create()
    mocks.userId = BOB
    expect((await send('GET', `/${created.item.id}`)).status).toBe(404)
    expect((await send('PUT', `/${created.item.id}`, { name: 'Mine now', expiryDate: inDays(3) })).status).toBe(404)
    expect((await send('DELETE', `/${created.item.id}`)).status).toBe(404)
    expect((await send('POST', `/${created.item.id}/renew`, {})).status).toBe(404)
    expect((await send('GET', `/${created.item.id}/payments`)).status).toBe(404)
  })

  it('gives each account its own list', async () => {
    await create()
    mocks.userId = BOB
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.items).toEqual([])
  })
})

describe('logs', () => {
  it('starts empty and answers a filter', async () => {
    const notify = await json<any>(await send('GET', '/logs/notify?status=failed&limit=5'))
    expect(notify.logs).toEqual([])
    const schedule = await json<any>(await send('GET', '/logs/schedule?limit=5'))
    expect(schedule.logs).toEqual([])
  })

  it('returns up to 500 notification rows with their rule and title intact', async () => {
    const detail = await create()
    const insert = sqlite.prepare(`INSERT INTO sub_notify_log
      (user_id, id, subscription_id, rule_id, channel, status, title, body, error, detail, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const now = Date.now()
    for (let index = 0; index < 250; index += 1) {
      insert.run(ALICE, `log-${index}`, detail.item.id, `rule-${index}`, 'telegram', 'success', `Title ${index}`, 'Body', '', 'token=***', now - index * 1000)
    }
    const response = await json<any>(await send('GET', '/logs/notify?limit=500'))
    expect(response.logs).toHaveLength(250)
    expect(response.logs[0]).toMatchObject({ ruleId: 'rule-0', title: 'Title 0', detail: 'token=***' })
  })

  it('returns scheduler timezone, hour window, and detail for diagnosis', async () => {
    const now = Date.now()
    sqlite.prepare(`INSERT INTO sub_schedule_log
      (user_id, id, started_at, finished_at, timezone, hour, hours, in_window, checked_count, matched_count,
       deduped_count, sent_count, renewed_count, status, reason, detail)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      ALICE, 'schedule-1', now, now + 1000, 'Asia/Shanghai', '09', JSON.stringify(['08', '09']), 1,
      8, 2, 1, 1, 0, 'ok', 'Sweep complete', 'Checked two rules',
    )
    const response = await json<any>(await send('GET', '/logs/schedule?limit=500'))
    expect(response.logs[0]).toMatchObject({
      timezone: 'Asia/Shanghai', hour: '09', hours: ['08', '09'], inWindow: true, detail: 'Checked two rules',
    })
  })

  it('keeps the overview scheduler history to bounded summaries without detail', async () => {
    const now = Date.now()
    const insert = sqlite.prepare(`INSERT INTO sub_schedule_log
      (user_id, id, started_at, finished_at, timezone, hour, hours, in_window, checked_count, matched_count,
       deduped_count, sent_count, renewed_count, status, reason, detail)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (let index = 0; index < 10; index += 1) {
      insert.run(ALICE, `schedule-${index}`, now - index * 60_000, now, 'Asia/Shanghai', '09', '[]', 1, 3, 1, 0, 1, 0, 'ok', `${index}:${'r'.repeat(499)}`, 'd'.repeat(4000))
    }
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.overview.history).toHaveLength(8)
    expect(bundle.overview.scheduler).toEqual(expect.objectContaining({ id: 'schedule-0', sentCount: 1, inWindow: true }))
    expect(bundle.overview.history[0].detail).toBeUndefined()
    expect(bundle.overview.history[0].timezone).toBeUndefined()
    expect(bundle.overview.history[0].reason).toHaveLength(160)
  })
})

describe('the label registry', () => {
  /**
   * The bug this exists for: the reference project stored the whole composite string as one category,
   * so a two-tag value came back as a single suggestion while the filter rail had split it into two rows.
   * The registry has to learn the tokens, because that is what every consumer matches on.
   */
  it('registers each category token rather than the whole string', async () => {
    await create({ category: 'video / music' })
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.categories.map((entry: any) => entry.name)).toEqual(['music', 'video'])
  })

  it('never splits a type, which is one label and not a pile of tags', async () => {
    await create({ customType: 'video/music' })
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.types.map((entry: any) => entry.name)).toEqual(['video/music'])
  })

  it('keeps a face the reader chose', async () => {
    await create()
    const styled = await json<any>(await send('PUT', '/labels/category/style', {
      name: 'family',
      icon: 'lucide:Home',
      color: '#059669',
    }))
    expect(styled.label).toEqual({ name: 'family', icon: 'lucide:Home', color: '#059669' })
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.categories).toEqual([{ name: 'family', icon: 'lucide:Home', color: '#059669' }])
  })

  it('refuses an icon outside the offered set and a colour outside the palette', async () => {
    await create()
    expect((await send('PUT', '/labels/category/style', { name: 'family', icon: 'lucide:NotAnIcon' })).status).toBe(400)
    expect((await send('PUT', '/labels/category/style', { name: 'family', color: '#123456' })).status).toBe(400)
    expect((await send('PUT', '/labels/category/style', { name: 'family', icon: 'Home' })).status).toBe(400)
    expect((await send('PUT', '/labels/category/style', { name: 'family' })).status).toBe(400)
  })

  /**
   * The axis nobody mentions is the axis nobody wants touched.
   *
   * A picker that sent the *resolved* icon alongside a colour change would store the default as a
   * decision, and from that moment a preset change could never reach the label again — the reader would
   * be stuck with whatever the app guessed on the day they only wanted a different colour.
   */
  it('changes one axis without disturbing the other', async () => {
    await create()
    await send('PUT', '/labels/category/style', { name: 'family', icon: 'lucide:Home' })
    const recoloured = await json<any>(await send('PUT', '/labels/category/style', { name: 'family', color: '#059669' }))
    expect(recoloured.label).toEqual({ name: 'family', icon: 'lucide:Home', color: '#059669' })
    const repainted = await json<any>(await send('PUT', '/labels/category/style', { name: 'family', icon: 'lucide:User' }))
    expect(repainted.label).toEqual({ name: 'family', icon: 'lucide:User', color: '#059669' })
  })

  it('clears one axis on request without clearing the other', async () => {
    await create()
    await send('PUT', '/labels/category/style', { name: 'family', icon: 'lucide:Home', color: '#059669' })
    const cleared = await json<any>(await send('PUT', '/labels/category/style', { name: 'family', icon: null }))
    expect(cleared.label).toEqual({ name: 'family', icon: '', color: '#059669' })
  })

  it('carries a rename into the subscriptions that used the old name', async () => {
    const created = await create({ category: 'video / music' })
    const after = await json<any>(await send('PUT', '/labels/category/rename', { name: 'video', to: 'film' }))
    expect(after.labels.map((entry: any) => entry.name)).toEqual(['film', 'music'])
    const detail = await json<any>(await send('GET', `/${created.item.id}`))
    expect(detail.item.category).toBe('film/music')
  })

  it('leaves the subscription text alone when a name is removed', async () => {
    const created = await create()
    const after = await json<any>(await send('DELETE', '/labels/category?name=family'))
    expect(after.labels).toEqual([])
    const detail = await json<any>(await send('GET', `/${created.item.id}`))
    expect(detail.item.category).toBe('family')
  })

  it('refuses a rename onto a name already taken', async () => {
    await create({ category: 'family' })
    await send('POST', '/labels/category', { name: 'work' })
    const response = await send('PUT', '/labels/category/rename', { name: 'work', to: 'family' })
    expect(response.status).toBe(400)
  })

  it('is nobody else\'s registry', async () => {
    await create()
    mocks.userId = BOB
    expect((await json<any>(await send('GET', '/labels/category'))).labels).toEqual([])
    expect((await send('DELETE', '/labels/category?name=family')).status).toBe(200)
    mocks.userId = ALICE
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.categories.map((entry: any) => entry.name)).toEqual(['family'])
  })
})

describe('the trash', () => {
  it('moves a subscription out of the list without losing its history', async () => {
    const created = await create({ amount: 60 })
    expect((await send('DELETE', `/${created.item.id}`)).status).toBe(200)

    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.items).toHaveLength(0)
    expect(bundle.trashCount).toBe(1)
    expect(bundle.overview.active.total).toBe(0)
    // The headline is the reason the row is worth keeping: six months of receipts, still there.
    expect(bundle.overview.monthly.amount).toBeGreaterThan(0)

    const trashed = await json<any>(await send('GET', '/trash'))
    expect(trashed.items).toHaveLength(1)
    expect(trashed.items[0].deletedAt).toBeTruthy()
    const detail = await json<any>(await send('GET', `/${created.item.id}`))
    expect(detail.payments).toHaveLength(1)
    expect(detail.rules.length).toBeGreaterThan(0)
  })

  it('restores a subscription with its receipts intact', async () => {
    const created = await create({ amount: 60 })
    await send('DELETE', `/${created.item.id}`)
    const restored = await json<any>(await send('POST', `/${created.item.id}/restore`))
    expect(restored.item.deletedAt).toBeNull()
    expect(restored.payments).toHaveLength(1)

    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.items).toHaveLength(1)
    expect(bundle.trashCount).toBe(0)
  })

  it('refuses to restore something that is not in the trash', async () => {
    const created = await create()
    expect((await send('POST', `/${created.item.id}/restore`)).status).toBe(404)
  })

  it('erases a subscription and everything under it only when told to', async () => {
    const created = await create({ amount: 60 })
    await send('DELETE', `/${created.item.id}`)
    expect((await send('DELETE', `/${created.item.id}/purge`)).status).toBe(200)

    const trashed = await json<any>(await send('GET', '/trash'))
    expect(trashed.items).toHaveLength(0)
    // The receipts went with it, so the money total went too.
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.overview.monthly.amount).toBe(0)
    expect((await send('GET', `/${created.item.id}`)).status).toBe(404)
  })

  it('refuses to purge a live subscription and leaves it alone', async () => {
    const created = await create({ name: 'Still live' })
    const refused = await send('DELETE', `/${created.item.id}/purge`)
    expect(refused.status).toBe(404)
    expect((await json<any>(refused)).error.message).toBe('Only trashed subscriptions can be purged')
    expect((await send('GET', `/${created.item.id}`)).status).toBe(200)
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.items.map((item: any) => item.name)).toContain('Still live')
  })

  it('empties the trash in one go', async () => {
    const first = await create({ name: 'One' })
    const second = await create({ name: 'Two' })
    await send('DELETE', `/${first.item.id}`)
    await send('DELETE', `/${second.item.id}`)
    const emptied = await json<any>(await send('POST', '/trash/empty'))
    expect(emptied.purged).toBe(2)
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.trashCount).toBe(0)
    expect(bundle.items).toHaveLength(0)
  })

  it('keeps another account out of the trash', async () => {
    const created = await create()
    await send('DELETE', `/${created.item.id}`)
    mocks.userId = BOB
    expect((await json<any>(await send('GET', '/trash'))).items).toEqual([])
    expect((await send('POST', `/${created.item.id}/restore`)).status).toBe(404)
    expect((await send('DELETE', `/${created.item.id}/purge`)).status).toBe(404)
    mocks.userId = ALICE
    const bundle = await json<any>(await send('GET', '/'))
    expect(bundle.trashCount).toBe(1)
  })
})

describe('the global search over subscriptions', () => {
  it('finds a plan by name, type, category or note, whatever case it was typed in', async () => {
    await create({ name: 'Netflix', customType: 'streaming', category: 'family', notes: 'shared with 弟弟' })
    for (const q of ['netfl', 'STREAMING', 'FAMILY', '弟弟']) {
      const answer = await json<any>(await send('GET', `/search?q=${encodeURIComponent(q)}`))
      expect(answer.items.map((item: any) => item.name), `"${q}" should have matched`).toEqual(['Netflix'])
    }
  })

  it('treats LIKE wildcards literally and folds non-ASCII case', async () => {
    await create({ name: '100% Plan' })
    await create({ name: '1000 Plan' })
    await create({ name: 'a_b' })
    await create({ name: 'axb' })
    await create({ name: 'C:\\temp' })
    await create({ name: 'C: temp' })
    await create({ name: 'Café Ünïque' })
    const found = async (q: string) => {
      const answer = await json<any>(await send('GET', `/search?q=${encodeURIComponent(q)}`))
      return answer.items.map((item: any) => item.name)
    }
    expect(await found('100%')).toEqual(['100% Plan'])
    expect(await found('a_b')).toEqual(['a_b'])
    expect(await found('\\temp')).toEqual(['C:\\temp'])
    expect(await found('üNÏQUE')).toEqual(['Café Ünïque'])
  })

  it('answers nothing for an empty query, because the reader has not asked yet', async () => {
    await create()
    const answer = await json<any>(await send('GET', '/search?q='))
    expect(answer.items).toEqual([])
  })

  it('keeps a trashed plan out of the results', async () => {
    const created = await create({ name: 'Figma' })
    await send('DELETE', `/${created.item.id}`)
    const answer = await json<any>(await send('GET', '/search?q=figma'))
    expect(answer.items).toEqual([])
  })

  it('orders soonest first and stops at the limit, under a path that the id route would otherwise take', async () => {
    await create({ name: 'Far Plan', expiryDate: inDays(200) })
    await create({ name: 'Soon Plan', expiryDate: inDays(2) })
    await create({ name: 'Middle Plan', expiryDate: inDays(30) })
    const answer = await json<any>(await send('GET', '/search?q=plan&limit=2'))
    expect(answer.items.map((item: any) => item.name)).toEqual(['Soon Plan', 'Middle Plan'])
  })
})
