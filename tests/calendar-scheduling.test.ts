// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import type { ExecutionContext } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarDto, CalendarMetaDto } from '../src/shared/calendar/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { clearRateLimit } from '../src/worker/lib/rate-limit'
import { calendarRoutes } from '../src/worker/routes/calendar'
import { calendarBookingPageRoutes, calendarBookingRoutes, calendarSchedulingRoutes } from '../src/worker/routes/calendar-scheduling'
import type { AppBindings } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'

const ALICE = 'user-alice'

let sqlite: DatabaseSync
let db: D1Database

const ctx: ExecutionContext = {
  waitUntil: () => {},
  passThroughOnException: () => {},
  props: {},
}

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('*', async (c, next) => {
  c.set('userId', ALICE)
  await next()
})
app.route('/api/calendar', calendarSchedulingRoutes)
app.route('/api/calendar', calendarRoutes)
app.route('/api/public/calendar', calendarBookingRoutes)
app.route('/schedule', calendarBookingPageRoutes)

function env(overrides: Record<string, unknown> = {}): AppBindings['Bindings'] {
  return { DB: db, ...overrides } as unknown as AppBindings['Bindings']
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  return app.fetch(new Request(`http://localhost${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env(), ctx)
}

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`)
  return await response.json() as T
}

async function defaultCalendar(): Promise<CalendarDto> {
  const meta = await json<CalendarMetaDto>(await call('GET', '/api/calendar/meta'))
  return meta.calendars[0]!
}

async function bookingLink(calendarId: string): Promise<{ slug: string }> {
  const answer = await json<{ link: { slug: string } }>(await call('POST', '/api/calendar/scheduling-links', {
    calendarId,
    title: 'Intro call',
    durationMinutes: 30,
    days: [0, 1, 2, 3, 4, 5, 6],
    startHour: 0,
    endHour: 24,
  }))
  return answer.link
}

function slotFromHtml(html: string): number {
  const match = html.match(/name="startMs" value="(\d+)"/)
  if (!match) throw new Error('The booking page rendered no slots')
  return Number(match[1])
}

async function pageCall(path: string, form?: URLSearchParams): Promise<Response> {
  return app.fetch(new Request(`http://localhost${path}`, {
    method: form ? 'POST' : 'GET',
    headers: form ? { 'content-type': 'application/x-www-form-urlencoded' } : {},
    body: form?.toString(),
  }), env(), ctx)
}

beforeEach(() => {
  clearRateLimit()
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  db = makeD1(sqlite)
  sqlite.exec('DELETE FROM users')
  sqlite.prepare(
    `INSERT INTO users (id, username, password_hash, login, name, avatar_url, role, settings, created_at, last_seen_at)
     VALUES (?, 'alice', 'hash', 'alice', 'alice', '', 'member', '{}', 1, 1)`,
  ).run(ALICE)
})

describe('public booking quotas and page forms', () => {
  it('does not spend the owner daily quota on page or API reads', async () => {
    const calendar = await defaultCalendar()
    const link = await bookingLink(calendar.id)
    for (let index = 0; index < 20; index += 1) {
      expect((await pageCall(`/schedule/${link.slug}`)).status).toBe(200)
      expect((await call('GET', `/api/public/calendar/scheduling/${link.slug}`)).status).toBe(200)
    }
    const keys = sqlite.prepare('SELECT key FROM login_attempts').all() as Array<{ key: string }>
    expect(keys.some(row => row.key.startsWith('calendar-booking:owner:'))).toBe(false)
    expect(keys.some(row => row.key.includes(':read:ip:'))).toBe(true)
    expect(keys.some(row => row.key === `calendar-booking:${link.slug}:ip:local`)).toBe(false)
  })

  it('books through the public page form and spends the owner quota only on bookings', async () => {
    const calendar = await defaultCalendar()
    const link = await bookingLink(calendar.id)
    const page = await pageCall(`/schedule/${link.slug}`)
    expect(page.status).toBe(200)
    const startMs = slotFromHtml(await page.text())
    const form = new URLSearchParams({
      startMs: String(startMs),
      name: 'Dana',
      email: 'dana@example.com',
    })
    const booked = await pageCall(`/schedule/${link.slug}/book`, form)
    expect(booked.status).toBe(200)
    expect(await booked.text()).toContain('Booked for')
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM calendar_events').get()).toEqual({ count: 1 })
    const ownerKey = sqlite.prepare('SELECT fails FROM login_attempts WHERE key = ?')
      .get(`calendar-booking:owner:${ALICE}:day`) as { fails: number } | undefined
    expect(ownerKey?.fails).toBe(1)
  })

  it('still books the three hundredth slot and refuses the next attempt', async () => {
    const calendar = await defaultCalendar()
    const link = await bookingLink(calendar.id)
    const page = await pageCall(`/schedule/${link.slug}`)
    const startMs = slotFromHtml(await page.text())
    const now = Date.now()
    sqlite.prepare(
      `INSERT INTO login_attempts (key, fails, last_fail_at, locked_until)
       VALUES (?, 299, ?, NULL)`,
    ).run(`calendar-booking:owner:${ALICE}:day`, now)

    const booked = await call('POST', `/api/public/calendar/scheduling/${link.slug}/book`, {
      startMs,
      name: 'Dana',
      email: 'dana@example.com',
    })
    expect(booked.status).toBe(200)

    const refused = await call('POST', `/api/public/calendar/scheduling/${link.slug}/book`, {
      startMs: startMs + 60 * 60_000,
      name: 'Eli',
    })
    expect(refused.status).toBe(429)
  })

  it('renders the public booking page in Chinese when requested', async () => {
    const calendar = await defaultCalendar()
    const link = await bookingLink(calendar.id)
    const response = await app.fetch(new Request(`http://localhost/schedule/${link.slug}`, {
      headers: { 'accept-language': 'zh-CN,zh;q=0.9' },
    }), env(), ctx)
    const html = await response.text()
    expect(response.status).toBe(200)
    expect(html).toContain('lang="zh-CN"')
    expect(html).toContain('您的姓名')
    expect(html).toContain('预约此时间')
    expect(html).not.toContain('Book this time')
  })

  it('sends a localized confirmation email with an ICS attachment when email is configured', async () => {
    const calendar = await defaultCalendar()
    const link = await bookingLink(calendar.id)
    const startMs = slotFromHtml(await (await pageCall(`/schedule/${link.slug}`)).text())
    const send = vi.fn(async () => ({ messageId: 'mail-1' }))
    const form = new URLSearchParams({
      startMs: String(startMs),
      name: 'Dana',
      email: 'dana@example.com',
    })
    const booked = await app.fetch(new Request(`http://localhost/schedule/${link.slug}/book`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'accept-language': 'zh-CN',
      },
      body: form.toString(),
    }), env({ EMAIL: { send }, EMAIL_DOMAINS: 'example.com' }), ctx)
    expect(booked.status).toBe(200)
    expect(await booked.text()).toContain('已预约')
    expect(send).toHaveBeenCalledTimes(1)
    const message = (send.mock.calls[0] as unknown as [{
      to: string
      from: string
      subject: string
      text: string
      attachments: Array<{ filename: string; type: string; content: string }>
    }])[0]
    expect(message.to).toBe('dana@example.com')
    expect(message.from).toBe('calendar@example.com')
    expect(message.subject).toContain('预约确认')
    expect(message.text).toContain('您已成功预约')
    expect(message.attachments[0]).toMatchObject({ filename: 'booking.ics', type: 'text/calendar' })
    expect(message.attachments[0]!.content.length).toBeGreaterThan(0)
  })

  it('rejects an oversized public page form before booking', async () => {
    const calendar = await defaultCalendar()
    const link = await bookingLink(calendar.id)
    const form = new URLSearchParams({
      startMs: '1',
      name: 'x'.repeat(20 * 1024),
    })
    const answer = await pageCall(`/schedule/${link.slug}/book`, form)
    expect(answer.status).toBe(413)
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM calendar_events').get()).toEqual({ count: 0 })
  })
})