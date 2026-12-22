// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarEventDto } from '@shared/calendar/model'
import { installTestGlobals } from '../../lib/test-render'
import * as api from './api'
import { CalendarEventExtras } from './CalendarEventExtras'

vi.mock('./api', () => ({
  getContacts: vi.fn(async () => []),
  getEventExtras: vi.fn(),
}))

const event: CalendarEventDto = {
  id: 'event-1',
  title: 'Loaded event',
  description: '',
  kind: 'event',
  task: null,
  conference: null,
  start: { value: '2026-12-01T09:00:00', type: 'datetime' },
  end: { value: '2026-12-01T10:00:00', type: 'datetime' },
  allDay: false,
  calendarId: 'calendar-1',
  calendarIds: ['calendar-1'],
  meta: {},
  icon: null,
  color: null,
  recurrenceRule: null,
  recurrenceParentId: null,
  recurrenceId: null,
  recurrenceCancelled: false,
  rev: 1,
  source: 'local',
  externalId: null,
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  installTestGlobals()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.clearAllMocks()
})

function renderExtras(): void {
  act(() => root.render(createElement(CalendarEventExtras, {
    eventId: event.id,
    accountTimeZone: 'UTC',
    locale: 'en-US',
    calendars: [],
    onClose: () => {},
    onRevision: () => {},
    onChanged: () => {},
  })))
}

describe('CalendarEventExtras loading', () => {
  it('announces loading without rendering a false empty state', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof api.getEventExtras>>) => void
    vi.mocked(api.getEventExtras).mockReturnValue(new Promise(done => { resolve = done }))
    renderExtras()

    expect(host.querySelectorAll('[role="status"]')).toHaveLength(1)
    expect(host.textContent).not.toContain('1970')
    expect(host.textContent).not.toContain('Loaded event')

    await act(async () => resolve({ event, reminders: [], attendees: [], attachments: [] }))
    expect(host.textContent).toContain('Loaded event')
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(0)
  })

  it('exposes the current color and soft-background link token', async () => {
    vi.mocked(api.getEventExtras).mockResolvedValue({
      event: {
        ...event,
        color: '#46a758',
        conference: { joinUrl: 'https://meet.example.com/room', provider: 'jitsi', meetingId: 'room' },
      },
      reminders: [], attendees: [], attachments: [],
    })
    renderExtras()
    await act(async () => {})
    const selected = host.querySelector<HTMLButtonElement>('.calendar-color-swatch[aria-pressed="true"]')
    expect(selected).not.toBeNull()
    expect(selected?.style.backgroundColor).toBe('rgb(70, 167, 88)')
    expect(host.querySelector('a')?.className).toContain('text-[var(--accent-on-soft)]')
  })

  it('groups secondary header actions in a more menu', async () => {
    vi.mocked(api.getEventExtras).mockResolvedValue({ event, reminders: [], attendees: [], attachments: [] })
    renderExtras()
    await act(async () => {})
    expect(host.querySelectorAll('button[aria-label]').length).toBeGreaterThanOrEqual(2)
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')
    expect(trigger).not.toBeNull()
    act(() => { trigger?.click() })
    const menu = document.body.querySelector('[role="menu"]')
    expect(menu).not.toBeNull()
    expect(menu?.textContent).toContain('calendar.event.duplicate')
    expect(menu?.textContent).toContain('calendar.event.export_ics')
  })

  it('shows a visible error instead of disabled empty controls when loading fails', async () => {
    vi.mocked(api.getEventExtras).mockRejectedValue(new Error('Network unavailable'))
    renderExtras()
    await act(async () => {})

    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Network unavailable')
    expect(host.textContent).not.toContain('1970')
    expect(host.querySelectorAll('button')).toHaveLength(1)
  })
})
