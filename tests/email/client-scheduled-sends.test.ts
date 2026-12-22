// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmailScheduledSend } from '@shared/email/model'
import { confirm } from '../../src/client/components/overlay'
import { t } from '../../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../../src/client/lib/test-render'
import { ScheduledSendPanel } from '../../src/client/features/email/ScheduledSendPanel'
import { useEmailStore } from '../../src/client/features/email/store'

vi.mock('../../src/client/components/overlay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/components/overlay')>()
  return { ...actual, confirm: vi.fn(async () => false), prompt: vi.fn(async () => null) }
})

const job: EmailScheduledSend = {
  id: 'job-1',
  accountId: 'a1',
  draftId: 'd1',
  subject: 'Quarterly report',
  recipients: 'Billing <billing@example.com>',
  sendAt: '2026-12-05T09:00:00.000Z',
  status: 'queued',
  attempts: 0,
  lastError: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
}

const original = useEmailStore.getState()
let view: RenderedElement | null = null

beforeEach(() => {
  vi.mocked(confirm).mockResolvedValue(false)
})

afterEach(() => {
  view?.unmount()
  view = null
  useEmailStore.setState(original, true)
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function iconButton(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((node) => node.getAttribute('aria-label') === label)
  if (!found) throw new Error(`no icon button named ${label}`)
  return found
}

function textButton(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((node) => node.textContent?.trim() === label)
  if (!found) throw new Error(`no text button named ${label}`)
  return found
}

function seed(extra: Partial<ReturnType<typeof useEmailStore.getState>> = {}): {
  load: ReturnType<typeof vi.fn>
  reschedule: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
  cleanup: ReturnType<typeof vi.fn>
} {
  const load = vi.fn(async () => undefined)
  const reschedule = vi.fn(async () => job)
  const cancel = vi.fn(async () => true)
  const cleanup = vi.fn(async () => 3)
  useEmailStore.setState({
    scheduledActive: [job],
    scheduledHistory: [],
    scheduledActiveStatus: 'ready',
    scheduledHistoryStatus: 'ready',
    scheduledActiveError: null,
    scheduledHistoryError: null,
    scheduledHistoryCursor: null,
    loadScheduledSends: load,
    rescheduleScheduledSend: reschedule,
    cancelScheduledSend: cancel,
    cleanupScheduledSends: cleanup,
    ...extra,
  } as never)
  return { load, reschedule, cancel, cleanup }
}

describe('the scheduled send panel', () => {
  it('lists the queued job with its subject, recipients and time', () => {
    const { load } = seed()
    view = renderElement(createElement(ScheduledSendPanel, { open: true, accountId: 'a1', onClose: vi.fn() }))
    expect(document.body.textContent).toContain('Quarterly report')
    expect(document.body.textContent).toContain('Billing <billing@example.com>')
    expect(load).toHaveBeenCalledWith('a1')
    expect(load).toHaveBeenCalledWith('a1', { history: true })
  })

  it('shows dedicated empty states with compose and sent actions', () => {
    seed({ scheduledActive: [], scheduledHistory: [], scheduledHistoryCursor: null })
    const onClose = vi.fn()
    view = renderElement(createElement(ScheduledSendPanel, { open: true, accountId: 'a1', onClose }))
    expect(document.body.textContent).toContain(t('email.schedule.empty_active'))
    expect(document.body.textContent).toContain(t('email.schedule.empty_history'))
    expect(document.body.textContent).not.toContain(t('email.list.empty.search'))
    expect(document.body.textContent).toContain(t('email.schedule.active_title'))
    expect(document.body.textContent).toContain(t('email.schedule.history_title'))

    act(() => textButton(t('email.compose.title_new')).click())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(window.location.pathname).toBe('/email/accounts/a1/folders/inbox')
    expect(window.location.search).toBe('?compose=new')

    act(() => textButton(t('email.schedule.view_sent')).click())
    expect(window.location.pathname).toBe('/email/accounts/a1/folders/sent')
  })

  it('sends a queued job now, cancels it and edits its time', async () => {
    const { reschedule, cancel } = seed()
    view = renderElement(createElement(ScheduledSendPanel, { open: true, accountId: 'a1', onClose: vi.fn() }))

    await act(async () => iconButton(t('email.schedule.send_now')).click())
    expect(reschedule).toHaveBeenCalledWith('a1', 'job-1', expect.any(String))

    await act(async () => iconButton(t('common.delete')).click())
    expect(cancel).toHaveBeenCalledWith('a1', 'job-1')

    act(() => iconButton(t('common.edit')).click())
    expect(document.body.textContent).toContain(t('preview.kanban_select_date'))
  })

  it('clears the finished history only after confirmation', async () => {
    const { cleanup } = seed()
    view = renderElement(createElement(ScheduledSendPanel, { open: true, accountId: 'a1', onClose: vi.fn() }))
    await act(async () => textButton(t('common.delete')).click())
    expect(cleanup).not.toHaveBeenCalled()

    vi.mocked(confirm).mockResolvedValue(true)
    await act(async () => textButton(t('common.delete')).click())
    expect(cleanup).toHaveBeenCalledWith('a1', expect.any(Number))
  })
})
