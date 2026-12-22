/**
 * Calendly-style booking links.
 *
 * The owner's session manages a link; a visitor reads only the slot window and the aggregate busy
 * stretches of the next two weeks, then books one slot. Nothing identifies an event: the public
 * answer carries milliseconds, never titles, calendars or attendees.
 */
import { Hono, type Context } from 'hono'
import { Temporal } from 'temporal-polyfill'
import type { CalendarSchedulingLinkDto } from '@shared/calendar/model'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { createMinuteBudget } from '../lib/rate-limit'
import { readFormDataWithinLimit, readJson, readUrlEncodedFormWithinLimit, requestClientIp } from '../lib/request'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { requireAuth } from '../middleware/auth'
import { CalendarStore } from '../calendar/store'
import {
  deleteSchedulingLink,
  getPublicSchedulingLink,
  getSchedulingLink,
  insertSchedulingLink,
  listSchedulingLinks,
  schedulingLinkDays,
  toSchedulingLinkDto,
  updateSchedulingLink,
  type SchedulingLinkRow,
  type SchedulingLinkWithOwner,
} from '../calendar/scheduling'
import { expandRecurringEvents } from '../calendar/ics'
import { temporalValueToEpochMs } from '@shared/calendar/model'
import { readEmailDeployment, envEmailDomains } from '../email/deployment'
import { sendViaProvider } from '../email/outbound'
import { toBase64, utf8 } from '../lib/encoding'

const writeBudget = createMinuteBudget(60, 'Too many calendar changes. Try again in a minute.')
const readBudget = createMinuteBudget(240, 'Too many calendar reads. Try again in a minute.')
const BODY_LIMIT = 16 * 1024
const MAX_PUBLIC_RANGE_MS = 14 * 24 * 60 * 60 * 1000
const SLOT_INTERVAL_MINUTES = 15
const SLOT_INTERVAL_MS = SLOT_INTERVAL_MINUTES * 60 * 1000
const OWNER_BOOKING_DAILY_LIMIT = 300
const PUBLIC_READ_LIMIT = 60
const PUBLIC_THROTTLE_WINDOW_MS = 10 * 60 * 1000

type BookingLocale = 'zh-CN' | 'en-US'
interface BookingCopy {
  minutes: string
  empty: string
  name: string
  email: string
  company: string
  submit: string
  genericError: string
  conflictError: string
  invalidError: string
  saveFailed: string
  success: (when: string) => string
  successMeta: string
  emailSubject: (title: string) => string
  emailBody: (title: string, when: string) => string
}
const BOOKING_COPY: Record<BookingLocale, BookingCopy> = {
  'en-US': {
    minutes: 'min',
    empty: 'No open slots in the next two weeks.',
    name: 'Your name',
    email: 'Email (optional)',
    company: 'Company',
    submit: 'Book this time',
    genericError: 'Could not book that time.',
    conflictError: 'That slot was just booked. Pick another time.',
    invalidError: 'That time cannot be booked. Pick another time.',
    saveFailed: 'The booking could not be saved.',
    success: when => `Booked for ${when}.`,
    successMeta: "A calendar event was added to the owner's calendar.",
    emailSubject: title => `Booking confirmed: ${title}`,
    emailBody: (title, when) => `Your booking for ${title} is confirmed for ${when}.`,
  },
  'zh-CN': {
    minutes: '分钟',
    empty: '未来两周暂无可预约时段。',
    name: '您的姓名',
    email: '邮箱（可选）',
    company: '公司',
    submit: '预约此时间',
    genericError: '无法预约该时间。',
    conflictError: '该时段刚被预约，请选择其他时间。',
    invalidError: '该时间无法预约，请选择其他时间。',
    saveFailed: '预约保存失败。',
    success: when => `已预约：${when}。`,
    successMeta: '已将日历事件添加到主办人的日历。',
    emailSubject: title => `预约确认：${title}`,
    emailBody: (title, when) => `您已成功预约 ${title}，时间为 ${when}。`,
  },
}

function bookingLocale(c: Context<AppBindings>): BookingLocale {
  return (c.req.header('accept-language') ?? '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US'
}

function formatBookingWhen(atMs: number, timeZone: string, locale: BookingLocale): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'full', timeStyle: 'short', timeZone,
  }).format(new Date(atMs))
}

function parseDays(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0) throw ApiError.badRequest('days must name weekdays')
  const days = [...new Set(raw.map((day) => {
    if (typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6) {
      throw ApiError.badRequest('days must be whole numbers from 0 to 6')
    }
    return day
  }))]
  return days.sort((left, right) => left - right)
}

function hour(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw ApiError.badRequest(`${field} must be a whole number between ${min} and ${max}`)
  }
  return value
}

function duration(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 5 || value > 480) {
    throw ApiError.badRequest('durationMinutes must be between 5 and 480')
  }
  return value
}

function title(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('title must be text')
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 160) throw ApiError.badRequest('title must be 1–160 characters')
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw ApiError.badRequest('title contains control characters')
  return trimmed
}

function toPublicDto(row: SchedulingLinkRow): Omit<CalendarSchedulingLinkDto, 'id' | 'calendarId'> {
  const dto = toSchedulingLinkDto(row)
  return {
    slug: dto.slug,
    title: dto.title,
    durationMinutes: dto.durationMinutes,
    days: dto.days,
    startHour: dto.startHour,
    endHour: dto.endHour,
    enabled: dto.enabled,
  }
}

function linkRow(c: Context<AppBindings>, id: string): Promise<SchedulingLinkRow | null> {
  return getSchedulingLink(c.env.DB, c.get('userId'), id)
}

/** The owner's links. Reading meta already returns them; this route is for a focused refresh. */
export const calendarSchedulingRoutes = new Hono<AppBindings>()
calendarSchedulingRoutes.use('*', requireAuth)

calendarSchedulingRoutes.get('/scheduling-links', async (c) => {
  readBudget(c.get('userId'))
  const links = await listSchedulingLinks(c.env.DB, c.get('userId'))
  return c.json({ links: links.map(toSchedulingLinkDto) })
})

calendarSchedulingRoutes.post('/scheduling-links', async (c) => {
  writeBudget(c.get('userId'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  if (typeof body.calendarId !== 'string') throw ApiError.badRequest('calendarId is required')
  const calendars = await new CalendarStore(c.env.DB, c.get('userId')).listCalendars()
  const calendar = calendars.find(entry => entry.id === body.calendarId)
  if (!calendar) throw ApiError.notFound('Calendar not found')
  if (calendar.readOnly) throw ApiError.forbidden('The calendar is read-only')
  const days = parseDays(body.days ?? [1, 2, 3, 4, 5])
  const startHour = hour(body.startHour ?? 9, 'startHour', 0, 23)
  const endHour = hour(body.endHour ?? 17, 'endHour', 1, 24)
  if (endHour <= startHour) throw ApiError.badRequest('endHour must come after startHour')
  const slug = crypto.randomUUID().replaceAll('-', '').slice(0, 20)
  const id = newId()
  const now = Date.now()
  await insertSchedulingLink(c.env.DB, {
    userId: c.get('userId'),
    id,
    calendarId: calendar.id,
    slug,
    title: title(body.title ?? 'Meeting'),
    durationMinutes: duration(body.durationMinutes ?? 30),
    daysJson: JSON.stringify(days),
    startHour,
    endHour,
    enabled: body.enabled !== false,
    now,
  })
  return c.json({ link: toSchedulingLinkDto(await linkRow(c, id) as SchedulingLinkRow) })
})

calendarSchedulingRoutes.patch('/scheduling-links/:id', async (c) => {
  writeBudget(c.get('userId'))
  const existing = await linkRow(c, c.req.param('id'))
  if (!existing) throw ApiError.notFound('Scheduling link not found')
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const days = body.days === undefined ? null : parseDays(body.days)
  const startHour = body.startHour === undefined ? Number(existing.start_hour) : hour(body.startHour, 'startHour', 0, 23)
  const endHour = body.endHour === undefined ? Number(existing.end_hour) : hour(body.endHour, 'endHour', 1, 24)
  if (endHour <= startHour) throw ApiError.badRequest('endHour must come after startHour')
  await updateSchedulingLink(c.env.DB, c.get('userId'), existing.id, {
    title: body.title === undefined ? existing.title : title(body.title),
    durationMinutes: body.durationMinutes === undefined
      ? Number(existing.duration_minutes)
      : duration(body.durationMinutes),
    daysJson: days === null ? existing.days_json : JSON.stringify(days),
    startHour,
    endHour,
    enabled: body.enabled === undefined ? existing.enabled === 1 : body.enabled === true,
  })
  return c.json({ link: toSchedulingLinkDto(await linkRow(c, existing.id) as SchedulingLinkRow) })
})

calendarSchedulingRoutes.delete('/scheduling-links/:id', async (c) => {
  writeBudget(c.get('userId'))
  if (await deleteSchedulingLink(c.env.DB, c.get('userId'), c.req.param('id')) === 0) {
    throw ApiError.notFound('Scheduling link not found')
  }
  return c.body(null, 204)
})

// ------------------------------------------------------------- public

export const calendarBookingRoutes = new Hono<AppBindings>()

function publicSlug(c: Context<AppBindings>): string {
  const raw = c.req.param('slug') ?? ''
  if (!/^[a-z0-9]{8,64}$/.test(raw)) throw ApiError.notFound('Scheduling link not found')
  return raw
}

async function publicLink(c: Context<AppBindings>): Promise<{ row: SchedulingLinkWithOwner; userId: string }> {
  const slug = publicSlug(c)
  const row = await getPublicSchedulingLink(c.env.DB, slug)
  if (!row) throw ApiError.notFound('Scheduling link not found')
  return { row, userId: row.user_id }
}

/** Opening a link or refreshing its slots only spends the caller-address read budget, never the owner's daily bookings. */
async function readThrottle(c: Context<AppBindings>, slug: string): Promise<void> {
  const ip = requestClientIp(c)
  await assertAttemptBudget(async () => {
    await consumeAttemptBudget(c.env.DB, [
      {
        key: `calendar-booking:${slug}:read:ip:${ip}`,
        maxAttempts: PUBLIC_READ_LIMIT,
        windowMs: PUBLIC_THROTTLE_WINDOW_MS,
      },
    ])
  }, 'Too many booking page reads')
}

/** Spending an actual booking attempt charges both the caller address and the owner's daily quota. */
async function bookingThrottle(
  c: Context<AppBindings>,
  slug: string,
  userId: string,
): Promise<void> {
  const ip = requestClientIp(c)
  await assertAttemptBudget(async () => {
    await consumeAttemptBudget(c.env.DB, [
      { key: `calendar-booking:${slug}:ip:${ip}`, maxAttempts: 30, windowMs: PUBLIC_THROTTLE_WINDOW_MS },
      { key: `calendar-booking:owner:${userId}:day`, maxAttempts: OWNER_BOOKING_DAILY_LIMIT, windowMs: 24 * 60 * 60 * 1000 },
    ])
  })
}

async function readBookingForm(c: Context<AppBindings>): Promise<Record<string, string>> {
  const contentType = c.req.header('content-type') ?? ''
  const fields: Record<string, string> = {}
  if (/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) {
    const form = await readFormDataWithinLimit(c.req, BODY_LIMIT)
    for (const [key, value] of form.entries()) {
      if (typeof value === 'string') fields[key] = value
    }
    return fields
  }
  const params = await readUrlEncodedFormWithinLimit(c.req, BODY_LIMIT)
  for (const [key, value] of params) fields[key] = value
  return fields
}

async function busyFor(
  c: Context<AppBindings>,
  row: SchedulingLinkWithOwner,
  fromMs: number,
  toMs: number,
): Promise<Array<{ startMs: number; endMs: number }>> {
  const store = new CalendarStore(c.env.DB, row.user_id)
  const preferences = await store.preferences()
  const calendars = await store.listCalendars()
  const calendarIds = [...new Set([
    row.calendar_id,
    ...calendars.filter(calendar => !calendar.readOnly).map(calendar => calendar.id),
  ])]
  const result = await store.listEvents(fromMs, toMs, calendarIds)
  const expansion = expandRecurringEvents(result.events, fromMs, toMs, preferences.timeZone)
  if (result.truncated || expansion.truncated) {
    throw new ApiError(503, 'storage_unavailable', 'Calendar availability cannot be read completely')
  }
  const blocks = [...result.events, ...expansion.occurrences]
    .filter(event => event.kind !== 'task')
    .map(event => ({
      startMs: temporalValueToEpochMs(event.start, preferences.timeZone),
      endMs: temporalValueToEpochMs(event.end, preferences.timeZone),
    }))
    .filter(block => block.endMs > fromMs && block.startMs < toMs)
    .sort((left, right) => left.startMs - right.startMs)
  const merged: Array<{ startMs: number; endMs: number }> = []
  for (const block of blocks) {
    const previous = merged.at(-1)
    if (previous && block.startMs <= previous.endMs) previous.endMs = Math.max(previous.endMs, block.endMs)
    else merged.push({ ...block })
  }
  return merged
}

calendarBookingRoutes.get('/scheduling/:slug', async (c) => {
  const { row, userId } = await publicLink(c)
  await readThrottle(c, row.slug)
  const preferences = await new CalendarStore(c.env.DB, userId).preferences()
  const now = Date.now()
  const busy = await busyFor(c, row, now, now + MAX_PUBLIC_RANGE_MS)
  return c.json({
    link: toPublicDto(row),
    timeZone: preferences.timeZone,
    fromMs: now,
    toMs: now + MAX_PUBLIC_RANGE_MS,
    busy,
  })
})

function icsText(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll(';', '\\;').replaceAll(',', '\\,').replace(/\r?\n/g, '\\n')
}

function bookingIcs(
  row: SchedulingLinkRow,
  guestName: string,
  startMs: number,
  endMs: number,
  zone: string,
): string {
  const stamp = (ms: number): string => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Inkstone//Calendar//EN',
    'BEGIN:VEVENT',
    `UID:booking-${row.slug}-${startMs}@inkstone`,
    `DTSTAMP:${stamp(Date.now())}`,
    `DTSTART:${stamp(startMs)}`,
    `DTEND:${stamp(endMs)}`,
    `SUMMARY:${icsText(`${row.title} · ${guestName}`)}`,
    `DESCRIPTION:${icsText(`Time zone: ${zone}`)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
}

async function sendBookingConfirmation(
  c: Context<AppBindings>,
  row: SchedulingLinkRow,
  userId: string,
  guestName: string,
  email: string,
  startMs: number,
  endMs: number,
  zone: string,
  locale: BookingLocale,
): Promise<void> {
  if (!email) return
  try {
    const deployment = await readEmailDeployment(c.env.DB).catch(() => null)
    const domains = [...new Set([...envEmailDomains(c.env), ...(deployment?.domains ?? [])])]
    const from = deployment?.resendFrom.trim() || (domains[0] ? `calendar@${domains[0]}` : null)
    if (!from) return
    const copy = BOOKING_COPY[locale]
    const when = formatBookingWhen(startMs, zone, locale)
    await sendViaProvider(c.env, userId, {
      to: email,
      from,
      subject: copy.emailSubject(row.title),
      text: copy.emailBody(row.title, when),
      attachments: [{
        content: toBase64(utf8(bookingIcs(row, guestName, startMs, endMs, zone))),
        filename: 'booking.ics',
        type: 'text/calendar',
        disposition: 'attachment',
      }],
    })
  } catch (error) {
    console.warn('[inkstone] booking confirmation email failed:', error instanceof Error ? error.message : error)
  }
}

async function reserve(
  c: Context<AppBindings>,
  row: SchedulingLinkWithOwner,
  userId: string,
  startMs: number,
  guestName: string,
  email: string,
): Promise<{ startMs: number; endMs: number }> {
  if (!Number.isSafeInteger(startMs)) throw ApiError.badRequest('startMs is required')
  if (!guestName || guestName.length > 120 || /[\u0000-\u001f\u007f]/.test(guestName)) {
    throw ApiError.badRequest('name must be 1–120 characters without control characters')
  }
  if (email.length > 200 || (email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email))) {
    throw ApiError.badRequest('email is invalid')
  }
  const now = Date.now()
  if (startMs < now || startMs > now + MAX_PUBLIC_RANGE_MS) {
    throw ApiError.badRequest('startMs must be within the next fourteen days')
  }
  const preferences = await new CalendarStore(c.env.DB, userId).preferences()
  const zone = preferences.timeZone
  const start = Temporal.Instant.fromEpochMilliseconds(startMs).toZonedDateTimeISO(zone)
  const end = start.add({ minutes: Number(row.duration_minutes) })
  const day = start.dayOfWeek % 7
  if (start.minute % SLOT_INTERVAL_MINUTES !== 0 || start.second !== 0 || start.millisecond !== 0) {
    throw ApiError.badRequest('startMs must align with an offered slot')
  }
  const days = schedulingLinkDays(row.days_json)
  if (!days.includes(day)) throw ApiError.badRequest('That day is not offered')
  const windowStart = start.toPlainDate().toZonedDateTime(zone).add({ hours: Number(row.start_hour) })
  const windowEnd = start.toPlainDate().toZonedDateTime(zone).add({ hours: Number(row.end_hour) })
  if (start.epochMilliseconds < windowStart.epochMilliseconds || end.epochMilliseconds > windowEnd.epochMilliseconds
    || end.epochMilliseconds > now + MAX_PUBLIC_RANGE_MS) {
    throw ApiError.badRequest('That time is outside the booking window')
  }
  const busy = await busyFor(c, row, startMs, end.epochMilliseconds)
  if (busy.some(block => block.startMs < end.epochMilliseconds && block.endMs > startMs)) {
    throw ApiError.conflict('That slot was just booked')
  }
  const owner = new CalendarStore(c.env.DB, userId)
  await owner.createEvent({
    title: `${row.title} · ${guestName}`,
    description: email
      ? `Booked through a scheduling link: ${guestName} <${email}>`
      : `Booked through a scheduling link: ${guestName}`,
    start: { type: 'zoned', value: start.toString({ smallestUnit: 'minute' }), timeZone: zone },
    end: { type: 'zoned', value: end.toString({ smallestUnit: 'minute' }), timeZone: zone },
    allDay: false,
    calendarIds: [row.calendar_id],
    meta: {},
    source: 'local',
    attendees: email ? [{ email, name: guestName, status: 'needs-action' }] : [],
    // The existing unique external-id index is the atomic slot claim: concurrent requests may both
    // pass the busy read, but only one event/membership batch can commit this identity.
    externalId: `inkstone-booking:${row.calendar_id}:${startMs}`,
  })
  await sendBookingConfirmation(c, row, userId, guestName, email, startMs, end.epochMilliseconds, zone, bookingLocale(c))
  return { startMs, endMs: end.epochMilliseconds }
}

calendarBookingRoutes.post('/scheduling/:slug/book', async (c) => {
  const { row, userId } = await publicLink(c)
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const startMs = body.startMs
  if (typeof startMs !== 'number') throw ApiError.badRequest('startMs is required')
  if (body.email !== undefined && typeof body.email !== 'string') throw ApiError.badRequest('email is invalid')
  if (typeof body.company === 'string' && body.company.trim()) throw ApiError.badRequest('That time cannot be booked')
  const guestName = typeof body.name === 'string' ? body.name.trim() : ''
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  await bookingThrottle(c, row.slug, userId)
  return c.json(await reserve(c, row, userId, startMs, guestName, email))
})

// ------------------------------------------------------------- public booking page

export const calendarBookingPageRoutes = new Hono<AppBindings>()

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

interface OfferedSlot {
  startMs: number
  dayLabel: string
  timeLabel: string
}

function offeredSlots(
  row: SchedulingLinkRow,
  zone: string,
  busy: ReadonlyArray<{ startMs: number; endMs: number }>,
  locale: string,
): OfferedSlot[] {
  const days = schedulingLinkDays(row.days_json)
  const duration = Number(row.duration_minutes)
  const startHour = Number(row.start_hour)
  const endHour = Number(row.end_hour)
  const now = Date.now()
  const today = Temporal.Now.zonedDateTimeISO(zone).toPlainDate()
  const slots: OfferedSlot[] = []
  for (let offset = 0; offset < 14 && slots.length < 60; offset += 1) {
    const day = today.add({ days: offset })
    if (!days.includes(day.dayOfWeek % 7)) continue
    const windowStart = day.toZonedDateTime(zone).add({ hours: startHour })
    const windowEnd = day.toZonedDateTime(zone).add({ hours: endHour })
    let cursor = windowStart
    const earliest = now + 30 * 60_000
    if (cursor.epochMilliseconds < earliest) {
      const intervals = Math.ceil((earliest - cursor.epochMilliseconds) / SLOT_INTERVAL_MS)
      cursor = cursor.add({ minutes: Math.max(0, intervals) * SLOT_INTERVAL_MINUTES })
    }
    while (cursor.add({ minutes: duration }).epochMilliseconds <= windowEnd.epochMilliseconds && slots.length < 60) {
      const startMs = cursor.epochMilliseconds
      const endMs = startMs + duration * 60_000
      if (!busy.some(block => block.startMs < endMs && block.endMs > startMs)) {
        slots.push({
          startMs,
          dayLabel: new Intl.DateTimeFormat(locale, {
            weekday: 'short', month: 'short', day: 'numeric', timeZone: zone,
          }).format(new Date(startMs)),
          timeLabel: new Intl.DateTimeFormat(locale, {
            hour: '2-digit', minute: '2-digit', timeZone: zone,
          }).format(new Date(startMs)),
        })
      }
      cursor = cursor.add({ minutes: SLOT_INTERVAL_MINUTES })
    }
  }
  return slots
}

function pageShell(title: string, body: string, lang: string): string {
  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/schedule.css">
</head>
<body>
<main class="booking-card">
${body}
</main>
</body>
</html>`
}

function bookingForm(row: SchedulingLinkRow, slots: OfferedSlot[], slug: string, error: string | null, locale: BookingLocale): string {
  const copy = BOOKING_COPY[locale]
  const grouped = new Map<string, OfferedSlot[]>()
  for (const slot of slots) {
    const list = grouped.get(slot.dayLabel) ?? []
    list.push(slot)
    grouped.set(slot.dayLabel, list)
  }
  const days = [...grouped.entries()].map(([day, entries]) => `
    <section class="booking-day">
      <h2>${escapeHtml(day)}</h2>
      <div class="booking-slots">
        ${entries.map(slot => `
          <label class="booking-slot">
            <input type="radio" name="startMs" value="${slot.startMs}" required>
            <span>${escapeHtml(slot.timeLabel)}</span>
          </label>`).join('')}
      </div>
    </section>`).join('')
  return `
  <h1>${escapeHtml(row.title)}</h1>
  <p class="booking-meta">${escapeHtml(String(row.duration_minutes))} ${escapeHtml(copy.minutes)}</p>
  ${error ? `<p class="booking-error" role="alert">${escapeHtml(error)}</p>` : ''}
  ${slots.length === 0
    ? `<p class="booking-empty">${escapeHtml(copy.empty)}</p>`
    : `<form method="post" action="/schedule/${escapeHtml(slug)}/book">
        ${days}
        <div class="booking-fields">
          <label>${escapeHtml(copy.name)}<input name="name" required maxlength="120" autocomplete="name"></label>
          <label>${escapeHtml(copy.email)}<input name="email" type="email" maxlength="200" autocomplete="email"></label>
          <label class="booking-honeypot" aria-hidden="true">${escapeHtml(copy.company)}<input name="company" tabindex="-1" autocomplete="off"></label>
        </div>
        <button type="submit">${escapeHtml(copy.submit)}</button>
      </form>`}`
}

calendarBookingPageRoutes.get('/:slug', async (c) => {
  const slug = publicSlug(c)
  const { row, userId } = await publicLink(c)
  await readThrottle(c, slug)
  const preferences = await new CalendarStore(c.env.DB, userId).preferences()
  const now = Date.now()
  const busy = await busyFor(c, row, now, now + MAX_PUBLIC_RANGE_MS)
  const locale = bookingLocale(c)
  const slots = offeredSlots(row, preferences.timeZone, busy, locale)
  return c.html(pageShell(row.title, bookingForm(row, slots, slug, null, locale), locale), 200, {
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
  })
})

calendarBookingPageRoutes.post('/:slug/book', async (c) => {
  const slug = publicSlug(c)
  const { row, userId } = await publicLink(c)
  const body = await readBookingForm(c)
  const value = (field: string): string => typeof body[field] === 'string' ? String(body[field]).trim() : ''
  const locale = bookingLocale(c)
  const copy = BOOKING_COPY[locale]
  if (value('company')) {
    return c.html(pageShell(row.title, `<p class="booking-error" role="alert">${escapeHtml(copy.genericError)}</p>`, locale), 400, {
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    })
  }
  const startMs = Number(value('startMs'))
  try {
    await bookingThrottle(c, slug, userId)
    const booked = await reserve(c, row, userId, startMs, value('name'), value('email').toLowerCase())
    const when = formatBookingWhen(
      booked.startMs,
      (await new CalendarStore(c.env.DB, userId).preferences()).timeZone,
      locale,
    )
    const body = `
      <h1>${escapeHtml(row.title)}</h1>
      <p class="booking-success">${escapeHtml(copy.success(when))}</p>
      <p class="booking-meta">${escapeHtml(copy.successMeta)}</p>`
    return c.html(pageShell(row.title, body, locale), 200, { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' })
  } catch (error) {
    const message = error instanceof ApiError
      ? error.status === 409
        ? copy.conflictError
        : copy.invalidError
      : copy.saveFailed
    if (!(error instanceof ApiError)) {
      console.error('[inkstone] public booking failed:', error instanceof Error ? error.message : error)
    }
    const preferences = await new CalendarStore(c.env.DB, userId).preferences()
    const now = Date.now()
    const busy = await busyFor(c, row, now, now + MAX_PUBLIC_RANGE_MS)
    const slots = offeredSlots(row, preferences.timeZone, busy, locale)
    return c.html(pageShell(row.title, bookingForm(row, slots, slug, message, locale), locale), error instanceof ApiError ? error.status : 500, {
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    })
  }
})
