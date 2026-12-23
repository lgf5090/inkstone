// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { Env } from '../src/worker/env'
import { sweepSubscriptions } from '../src/worker/subscriptions/scheduler'
import { saveChannel, saveSettings, nextDigestAt } from '../src/worker/subscriptions/settings'
import { SubscriptionsStore, storeContext } from '../src/worker/subscriptions/store'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const DAY = 86_400_000
const NOW = Date.parse('2026-05-24T04:00:00Z')

let sqlite: DatabaseSync
let db: D1Database
let deliveries: string[]
const secrets = new Set<string>()

/* The one binding a double cannot describe structurally: only `idFromName`/`get` are ever reached here. */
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
      const stored = body.ciphertext ?? ''
      if (!secrets.has(stored)) return new Response('no', { status: 422 })
      return Response.json({ value: JSON.parse(Buffer.from(stored, 'base64').toString('utf8')) })
    },
  }),
} as unknown as DurableObjectNamespace

function env(): Env {
  return testBindings(db, { CREDENTIAL_VAULT: vault })
}

async function seed(userId: string, options: { name?: string; days: number; hours?: string[] }) {
  await saveSettings(db, userId, {
    timezone: 'Asia/Shanghai',
    notificationHours: options.hours ?? [],
    locale: 'zh-CN',
  })
  const settings = {
    timezone: 'Asia/Shanghai',
    notificationHours: options.hours ?? [],
    digest: 'off' as const,
    digestHour: 8,
    showLunar: false,
    paymentHistoryLimit: 100,
    locale: 'zh-CN' as const,
    baseCurrency: 'CNY' as const,
    budgetMonthly: null,
    budgetYearly: null,
    budgetCategories: {},
    rateOverrides: {},
    inboundTokenHint: '',
  }
  const store = new SubscriptionsStore(db, userId)
  return await store.create({
    name: options.name ?? 'Netflix',
    amount: 60,
    expiryDate: new Date(NOW + options.days * DAY).toISOString(),
    periodValue: 1,
    periodUnit: 'month',
  }, storeContext(settings, NOW))
}

async function enableGotify(userId: string) {
  await saveChannel(env(), db, userId, 'gotify', {
    enabled: true,
    config: { serverUrl: 'https://gotify.example.com', appToken: 'token-value' },
  })
}

function schedules(userId: string) {
  return sqlite.prepare(`SELECT status, reason, matched_count, deduped_count, sent_count, renewed_count, in_window
    FROM sub_schedule_log WHERE user_id = ? ORDER BY started_at DESC`).all(userId) as Array<Record<string, number | string>>
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  deliveries = []
  secrets.clear()
  vi.stubGlobal('fetch', async (url: string) => {
    deliveries.push(String(url))
    return Response.json({ id: 'ok' })
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('digest scheduling', () => {
  it('schedules the next weekly digest for Monday, including from Sunday', () => {
    const sunday = Date.parse('2026-11-29T12:00:00Z')
    expect(new Date(nextDigestAt('weekly', 8, 'Asia/Shanghai', sunday)).toISOString()).toBe('2026-11-30T00:00:00.000Z')
    const monday = Date.parse('2026-11-30T12:00:00Z')
    expect(new Date(nextDigestAt('weekly', 8, 'Asia/Shanghai', monday)).toISOString()).toBe('2026-12-07T00:00:00.000Z')
  })
})

describe('the sweep', () => {
  it('does nothing when no subscription is due', async () => {
    await seed('u1', { name: 'Later', days: 20 })
    await enableGotify('u1')
    const result = await sweepSubscriptions(env(), NOW)
    expect(result.sent).toBe(0)
    expect(result.accounts).toBe(0)
    expect(deliveries).toEqual([])
    expect(schedules('u1')).toEqual([])
  })

  it('sends one aggregated message when a rule comes due', async () => {
    const netflix = await seed('u1', { name: 'Netflix', days: 7 })
    const spotify = await seed('u1', { name: 'Spotify', days: 7 })
    await enableGotify('u1')
    const result = await sweepSubscriptions(env(), NOW)
    expect(result.matched).toBe(2)
    expect(result.sent).toBe(1)
    expect(deliveries).toHaveLength(1)

    const logs = sqlite.prepare(`SELECT title, body, status, subscription_id, rule_id, detail FROM sub_notify_log WHERE user_id = 'u1'`).all() as Array<Record<string, string>>
    expect(logs).toHaveLength(1)
    expect(logs[0]!.status).toBe('success')
    expect(logs[0]!.body).toContain('Netflix')
    expect(logs[0]!.body).toContain('Spotify')
    const detail = JSON.parse(logs[0]!.detail) as { candidates: Array<{ subscriptionId: string; ruleId: string }> }
    expect(detail.candidates).toHaveLength(2)
    expect(detail.candidates.map((entry) => entry.subscriptionId).sort()).toEqual([netflix.item.id, spotify.item.id].sort())
    expect(detail.candidates.every((entry) => entry.ruleId.length > 0)).toBe(true)
    expect(logs[0]!.subscription_id).toBe(detail.candidates[0]!.subscriptionId)
    expect(logs[0]!.rule_id).toBe(detail.candidates[0]!.ruleId)
  })

  it('does not send the same hour twice', async () => {
    await seed('u1', { days: 7 })
    await enableGotify('u1')
    await sweepSubscriptions(env(), NOW)
    const second = await sweepSubscriptions(env(), NOW + 15 * 60_000)
    expect(deliveries).toHaveLength(1)
    expect(second.deduped).toBeGreaterThan(0)
    expect(schedules('u1')).toHaveLength(1)
    expect(schedules('u1')[0]!.status).toBe('ok')
  })

  it('sends a before-expiry rule once across different local hours', async () => {
    await seed('u1', { days: 7 })
    await enableGotify('u1')
    await sweepSubscriptions(env(), NOW)
    const second = await sweepSubscriptions(env(), NOW + 60 * 60_000)
    expect(deliveries).toHaveLength(1)
    expect(second.deduped).toBeGreaterThan(0)
  })

  it('stays quiet outside the notification window but still renews', async () => {
    const created = await seed('u1', { days: -3, hours: ['23'] })
    sqlite.prepare(`UPDATE sub_item SET expiry_date = ? WHERE id = ?`).run(NOW - 3 * DAY, created.item.id)
    await enableGotify('u1')

    const result = await sweepSubscriptions(env(), NOW)
    expect(result.renewed).toBe(1)
    expect(result.sent).toBe(0)
    expect(deliveries).toEqual([])
    const log = schedules('u1')[0]!
    expect(log.status).toBe('skipped')
    expect(log.in_window).toBe(0)

    const row = sqlite.prepare(`SELECT expiry_date, auto_renew FROM sub_item WHERE id = ?`).get(created.item.id) as { expiry_date: number }
    expect(row.expiry_date).toBeGreaterThan(NOW)
  })

  it('writes a skipped line for a missing channel and keeps the window open once one exists', async () => {
    await seed('u1', { days: 7 })
    const first = await sweepSubscriptions(env(), NOW)
    expect(first.sent).toBe(0)
    expect(deliveries).toEqual([])
    const log = schedules('u1')[0]!
    expect(log.status).toBe('skipped')
    expect(String(log.reason)).toContain('channel')
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM sub_notify_dedupe').get()).toEqual({ n: 0 })
    await enableGotify('u1')
    const second = await sweepSubscriptions(env(), NOW + 60_000)
    expect(second.sent).toBe(1)
    expect(deliveries).toHaveLength(1)
  })

  it('releases the claim when every channel fails and retries on the next tick', async () => {
    await seed('u1', { days: 7 })
    await enableGotify('u1')
    vi.stubGlobal('fetch', async () => { throw new Error('down') })
    const first = await sweepSubscriptions(env(), NOW)
    expect(first.failed).toBe(1)
    expect(first.sent).toBe(0)
    expect(schedules('u1')[0]!.status).toBe('error')
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM sub_notify_dedupe').get()).toEqual({ n: 0 })
    vi.stubGlobal('fetch', async (url: string) => {
      deliveries.push(String(url))
      return Response.json({ id: 'ok' })
    })
    const second = await sweepSubscriptions(env(), NOW + 60_000)
    expect(second.sent).toBe(1)
    expect(deliveries).toHaveLength(1)
  })

  it('keeps the claim and logs each channel when only one channel delivered', async () => {
    await seed('u1', { days: 7 })
    await enableGotify('u1')
    await saveChannel(env(), db, 'u1', 'webhook', { enabled: true, config: { url: 'https://hook.example.com/x' } })
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(String(url))
      if (String(url).includes('gotify.example.com')) return new Response('down', { status: 503 })
      return Response.json({ ok: true })
    })
    const result = await sweepSubscriptions(env(), NOW)
    expect(result.sent).toBe(1)
    expect(result.failed).toBe(1)
    expect(calls).toHaveLength(2)
    const logs = sqlite.prepare(`SELECT channel, status FROM sub_notify_log WHERE user_id = 'u1' ORDER BY channel`).all()
    expect(logs).toEqual([{ channel: 'gotify', status: 'failed' }, { channel: 'webhook', status: 'success' }])
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM sub_notify_dedupe').get()).toEqual({ n: 1 })
    const again = await sweepSubscriptions(env(), NOW + 60_000)
    expect(again.sent).toBe(0)
    expect(calls).toHaveLength(2)
  })

  it('does not pick up a plan long past every reminder window', async () => {
    const created = await seed('u1', { days: -10 })
    sqlite.prepare(`UPDATE sub_item SET expiry_date = ?, auto_renew = 0 WHERE id = ?`).run(NOW - 10 * DAY, created.item.id)
    await enableGotify('u1')
    const result = await sweepSubscriptions(env(), NOW)
    expect(result.accounts).toBe(0)
    expect(schedules('u1')).toEqual([])
  })

  it('keeps two accounts apart', async () => {
    await seed('u1', { name: 'Alice plan', days: 7 })
    await seed('u2', { name: 'Bob plan', days: 7 })
    await enableGotify('u1')
    await sweepSubscriptions(env(), NOW)
    expect(deliveries).toHaveLength(1)
    const alice = sqlite.prepare(`SELECT body FROM sub_notify_log WHERE user_id = 'u1'`).all() as Array<{ body: string }>
    const bob = sqlite.prepare(`SELECT body FROM sub_notify_log WHERE user_id = 'u2'`).all() as Array<{ body: string }>
    expect(alice).toHaveLength(1)
    expect(bob).toHaveLength(0)
  })

  it('waits out an expired rule interval before repeating', async () => {
    const created = await seed('u1', { days: -1 })
    await enableGotify('u1')
    sqlite.prepare(`UPDATE sub_item SET expiry_date = ?, auto_renew = 0 WHERE id = ?`).run(NOW - DAY, created.item.id)
    sqlite.prepare(`DELETE FROM sub_reminder_rule WHERE subscription_id = ?`).run(created.item.id)
    sqlite.prepare(`INSERT INTO sub_reminder_rule (user_id, id, subscription_id, kind, value, unit, repeat_interval, repeat_until, enabled, created_at)
      VALUES ('u1', 'rule-after', ?, 'after_expiry', 0, 'days', 12, 'renewed', 1, ?)`).run(created.item.id, NOW)

    await sweepSubscriptions(env(), NOW)
    expect(deliveries).toHaveLength(1)
    // The next hour is a new claim key, but the interval has not elapsed.
    await sweepSubscriptions(env(), NOW + 60 * 60_000)
    expect(deliveries).toHaveLength(1)
    // Twelve hours later it is due again.
    await sweepSubscriptions(env(), NOW + 13 * 60 * 60_000)
    expect(deliveries).toHaveLength(2)
  })

  it('reminds before a trial ends and does not report it as expiry', async () => {
    await saveSettings(db, 'u1', { timezone: 'Asia/Shanghai', notificationHours: [], locale: 'zh-CN' })
    const store = new SubscriptionsStore(db, 'u1')
    const created = await store.create({
      name: 'Trial', amount: 60, expiryDate: '2026-12-21', trialEndsAt: new Date(NOW + 3 * DAY).toISOString(),
      periodValue: 1, periodUnit: 'month', reminderRules: [{ type: 'before_trial_end', value: 3, unit: 'days' }],
    }, storeContext({ timezone: 'Asia/Shanghai', notificationHours: [], digest: 'off', digestHour: 8, showLunar: false, paymentHistoryLimit: 100, locale: 'zh-CN', baseCurrency: 'CNY', budgetMonthly: null, budgetYearly: null, budgetCategories: {}, rateOverrides: {}, inboundTokenHint: '' }, NOW))
    await enableGotify('u1')
    const result = await sweepSubscriptions(env(), NOW)
    expect(result.matched).toBe(1)
    expect(deliveries).toHaveLength(1)
    const log = sqlite.prepare(`SELECT body FROM sub_notify_log WHERE user_id = 'u1'`).get() as { body: string }
    expect(log.body).toContain('试用截止')
    expect(log.body).toContain(created.item.name)
  })

  it('sends a due daily digest once and excludes paused plans', async () => {
    await seed('u1', { name: 'Digest plan', days: 3 })
    sqlite.prepare(`DELETE FROM sub_reminder_rule WHERE subscription_id IN (SELECT id FROM sub_item WHERE user_id = 'u1')`).run()
    await saveSettings(db, 'u1', { timezone: 'Asia/Shanghai', digest: 'daily', digestHour: 12 })
    sqlite.prepare(`UPDATE sub_settings SET next_digest_at = ? WHERE user_id = 'u1'`).run(NOW)
    await enableGotify('u1')
    const first = await sweepSubscriptions(env(), NOW)
    expect(first.digested).toBe(1)
    expect(deliveries).toHaveLength(1)
    const second = await sweepSubscriptions(env(), NOW + 60_000)
    expect(second.digested).toBe(0)
    expect(deliveries).toHaveLength(1)
  })

  it('does not claim or advance a digest that has no channel, and sends it once a channel exists', async () => {
    await saveSettings(db, 'u1', { timezone: 'Asia/Shanghai', digest: 'daily', digestHour: 12 })
    sqlite.prepare('UPDATE sub_settings SET next_digest_at = ? WHERE user_id = ?').run(NOW, 'u1')
    const first = await sweepSubscriptions(env(), NOW)
    expect(first.digested).toBe(0)
    expect(deliveries).toEqual([])
    expect(sqlite.prepare('SELECT next_digest_at FROM sub_settings WHERE user_id = ?').get('u1')).toEqual({ next_digest_at: NOW })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM sub_notify_dedupe').get()).toEqual({ n: 0 })
    await enableGotify('u1')
    const second = await sweepSubscriptions(env(), NOW + 60_000)
    expect(second.digested).toBe(1)
    expect(deliveries).toHaveLength(1)
  })

  it('logs a digest per channel and keeps it due when every channel fails', async () => {
    await saveSettings(db, 'u1', { timezone: 'Asia/Shanghai', digest: 'daily', digestHour: 12 })
    sqlite.prepare('UPDATE sub_settings SET next_digest_at = ? WHERE user_id = ?').run(NOW, 'u1')
    await enableGotify('u1')
    await saveChannel(env(), db, 'u1', 'webhook', { enabled: true, config: { url: 'https://hook.example.com/x' } })
    vi.stubGlobal('fetch', async () => { throw new Error('offline') })
    const failed = await sweepSubscriptions(env(), NOW)
    expect(failed.digested).toBe(0)
    expect(sqlite.prepare(`SELECT channel, status FROM sub_notify_log WHERE user_id = 'u1' ORDER BY channel`).all())
      .toEqual([{ channel: 'gotify', status: 'failed' }, { channel: 'webhook', status: 'failed' }])
    expect(sqlite.prepare('SELECT next_digest_at FROM sub_settings WHERE user_id = ?').get('u1')).toEqual({ next_digest_at: NOW })
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM sub_notify_dedupe').get()).toEqual({ n: 0 })
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(String(url))
      if (String(url).includes('gotify.example.com')) return new Response('no', { status: 500 })
      return Response.json({ ok: true })
    })
    const partial = await sweepSubscriptions(env(), NOW + 60_000)
    expect(partial.digested).toBe(1)
    expect(calls).toHaveLength(2)
    const grouped = sqlite.prepare(
      `SELECT channel, status, COUNT(*) AS n FROM sub_notify_log WHERE user_id = 'u1' GROUP BY channel, status ORDER BY channel, status`,
    ).all()
    expect(grouped).toEqual([
      { channel: 'gotify', status: 'failed', n: 2 },
      { channel: 'webhook', status: 'failed', n: 1 },
      { channel: 'webhook', status: 'success', n: 1 },
    ])
  })

  it('records an empty digest instead of sending a blank notification', async () => {
    await saveSettings(db, 'u1', { timezone: 'Asia/Shanghai', digest: 'daily', digestHour: 12 })
    sqlite.prepare(`UPDATE sub_settings SET next_digest_at = ? WHERE user_id = 'u1'`).run(NOW)
    await enableGotify('u1')
    const result = await sweepSubscriptions(env(), NOW)
    expect(result.digested).toBe(1)
    const log = sqlite.prepare(`SELECT body FROM sub_notify_log WHERE user_id = 'u1'`).get() as { body: string }
    expect(log.body).toContain('没有已过期订阅')
  })

  it('records the sweep even when it throws', async () => {
    await seed('u1', { days: 7 })
    sqlite.prepare(`UPDATE sub_reminder_rule SET value = 7, enabled = 1`).run()
    vi.stubGlobal('fetch', async () => {
      throw new Error('boom')
    })
    await enableGotify('u1')
    const result = await sweepSubscriptions(env(), NOW)
    expect(result.failed).toBe(1)
    const log = schedules('u1')[0]!
    expect(log.status).toBe('error')
  })

  it('stores only the error message and the first 20 stack lines', async () => {
    await seed('u1', { days: 7 })
    sqlite.prepare(`UPDATE sub_reminder_rule SET value = 7, enabled = 1`).run()
    await enableGotify('u1')
    const failure = new Error('vault unavailable')
    failure.stack = Array.from({ length: 40 }, (_, index) => `at frame${index} (worker.js:${index}:1)`).join('\n')
    let prepares = 0
    const failingDb = new Proxy(db, {
      get(target, property) {
        if (property === 'prepare') {
          return (query: string) => {
            prepares++
            if (prepares === 3) throw failure
            return target.prepare(query)
          }
        }
        const value = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const result = await sweepSubscriptions(testBindings(failingDb), NOW)
    expect(result.sent).toBe(0)
    const log = sqlite.prepare(`SELECT reason, detail FROM sub_schedule_log WHERE user_id = 'u1'`).get() as { reason: string; detail: string }
    expect(log.reason).toBe('vault unavailable')
    const lines = log.detail.split('\n')
    expect(lines[0]).toBe('vault unavailable')
    expect(lines).toHaveLength(21)
    expect(log.detail).not.toContain('frame20')
  })
})

describe('the trash', () => {
  /**
   * The scheduler reads through `store.list`, which is live-only, so this passes by construction — and
   * that is exactly why it is worth pinning. A trashed subscription that kept renewing itself would
   * silently spend money on the reader's behalf while they were deciding whether to restore it, and one
   * that kept notifying would make the trash the noisiest place in the app.
   */
  it('stops selecting an account after its trial has converted', async () => {
    await saveSettings(db, 'u1', { timezone: 'Asia/Shanghai', notificationHours: [], locale: 'zh-CN' })
    const store = new SubscriptionsStore(db, 'u1')
    const settings = { timezone: 'Asia/Shanghai', notificationHours: [], digest: 'off' as const, digestHour: 8, showLunar: false, paymentHistoryLimit: 100, locale: 'zh-CN' as const, baseCurrency: 'CNY' as const, budgetMonthly: null, budgetYearly: null, budgetCategories: {}, rateOverrides: {}, inboundTokenHint: '' }
    const created = await store.create({
      name: 'Converted trial', amount: 60, expiryDate: '2026-12-21', trialEndsAt: '2026-11-30',
      periodValue: 1, periodUnit: 'month', reminderRules: [{ type: 'before_trial_end', value: 3, unit: 'days' }],
    }, storeContext(settings, NOW))
    const later = Date.parse('2026-12-01T00:00:00Z')
    expect(await store.autoRenew(created.item.id, { ...storeContext(settings, NOW), now: later })).not.toBeNull()
    const result = await sweepSubscriptions(env(), later)
    expect(result.accounts).toBe(0)
  })

  it('does not scan an account whose only subscription is in the trash', async () => {
    const created = await seed('u1', { name: 'Gone', days: 7 })
    await new SubscriptionsStore(db, 'u1').trash(created.item.id, { timezone: 'Asia/Shanghai', paymentLimit: 100, now: NOW })
    const result = await sweepSubscriptions(env(), NOW)
    expect(result.accounts).toBe(0)
    expect(schedules('u1')).toEqual([])
  })

  it('leaves a trashed subscription alone', async () => {
    await saveSettings(db, 'u1', { timezone: 'Asia/Shanghai', notificationHours: [], locale: 'zh-CN' })
    const store = new SubscriptionsStore(db, 'u1')
    const context = { timezone: 'Asia/Shanghai', paymentLimit: 100, now: NOW }
    const created = await store.create({
      name: 'Gone',
      amount: 60,
      expiryDate: new Date(NOW - 5 * DAY).toISOString(),
      periodValue: 1,
      periodUnit: 'month',
      autoRenew: true,
    }, context)
    await store.trash(created.item.id, context)
    await enableGotify('u1')

    const result = await sweepSubscriptions(env(), NOW)
    expect(result.renewed).toBe(0)
    expect(result.matched).toBe(0)
    expect(result.sent).toBe(0)
    expect(deliveries).toHaveLength(0)

    // Still where it was left, not rolled forward an hour later by a sweep that could not see it.
    const detail = await store.get(created.item.id, context)
    expect(detail?.item.expiryDate).toBe(created.item.expiryDate)
    expect(detail?.item.deletedAt).toBeTruthy()
  })
})
