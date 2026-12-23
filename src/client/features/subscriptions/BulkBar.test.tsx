// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../lib/i18n'
import { installTestGlobals } from '../../lib/test-render'
import { useUi } from '../../store/ui'

const spies = vi.hoisted(() => ({
  download: vi.fn(),
  toCsv: vi.fn(() => 'csv-body'),
}))

vi.mock('../../lib/export-note', () => ({ downloadTextFile: spies.download }))
vi.mock('./csv', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./csv')>()
  return { ...actual, toCsv: spies.toCsv }
})

import { BulkBar } from './BulkBar'
import { useSubscriptions } from './store'

let root: Root
let host: HTMLElement

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  useUi.setState({ toasts: [] })
  spies.download.mockClear()
  spies.toCsv.mockClear()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  useSubscriptions.setState({ selection: [], settings: null })
  vi.clearAllMocks()
})

async function show(): Promise<void> {
  await act(async () => {
    root.render(createElement(BulkBar, { items: [] }))
  })
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === text)
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

describe('the bulk bar', () => {
  it('reports a failed bulk action as a danger toast without an unhandled rejection', async () => {
    const bulk = vi.fn(async () => { throw new Error('Server said no') })
    useSubscriptions.setState({ selection: ['a'], bulk, settings: null })
    await show()
    await act(async () => { buttonByText(t('subscriptions.bulk.deactivate'))!.click() })
    await settle()
    expect(bulk).toHaveBeenCalledWith('deactivate')
    const toasts = useUi.getState().toasts
    expect(toasts).toHaveLength(1)
    expect(toasts[0]).toMatchObject({ title: t('subscriptions.action_failed'), description: 'Server said no', tone: 'danger' })
  })

  it('keeps the category draft when the category action fails', async () => {
    const bulk = vi.fn(async () => { throw new Error('Nope') })
    useSubscriptions.setState({ selection: ['a'], bulk, settings: null })
    await show()
    await act(async () => { buttonByText(t('subscriptions.bulk.category'))!.click() })
    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${t('subscriptions.bulk.category')}"]`)!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, '工具')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { buttonByText(t('subscriptions.bulk.apply'))!.click() })
    await settle()
    expect(bulk).toHaveBeenCalledWith('set_category', '工具')
    expect(useUi.getState().toasts[0]).toMatchObject({ title: t('subscriptions.action_failed'), tone: 'danger' })
    const still = document.querySelector<HTMLInputElement>(`input[aria-label="${t('subscriptions.bulk.category')}"]`)
    expect(still?.value).toBe('工具')
  })

  it('keeps the pending import when a row cannot be turned into an input', async () => {
    const importRows = vi.fn(async () => ({ created: 0, skipped: [] }))
    useSubscriptions.setState({ selection: [], importRows, settings: null })
    await show()
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const file = new File(['name,expiryDate,reminderRules\r\nBad,2026-12-31,{not-json'], 'bad.csv', { type: 'text/csv' })
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
    await settle()
    expect(document.body.textContent).toContain('bad.csv')
    await act(async () => { buttonByText(t('subscriptions.import.go'))!.click() })
    await settle()
    expect(importRows).not.toHaveBeenCalled()
    expect(useUi.getState().toasts[0]).toMatchObject({ title: t('subscriptions.action_failed'), tone: 'danger' })
    expect(useUi.getState().toasts[0]!.description).toContain(t('subscriptions.import.bad_reminder_rules'))
    expect(document.body.textContent).toContain('bad.csv')
  })

  it('refuses files over the size limit or the row limit before staging them', async () => {
    useSubscriptions.setState({ selection: [], settings: null })
    await show()
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const huge = new File(['x'.repeat(512 * 1024 + 1)], 'huge.csv', { type: 'text/csv' })
    Object.defineProperty(fileInput, 'files', { value: [huge], configurable: true })
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
    await settle()
    expect(useUi.getState().toasts[0]).toMatchObject({ title: t('subscriptions.import.too_large'), tone: 'danger' })
    expect(document.body.textContent).not.toContain('huge.csv')

    const lines = ['name,expiryDate', ...Array.from({ length: 501 }, (_, index) => `Plan ${index},2026-12-31`)]
    const tooMany = new File([lines.join('\r\n')], 'many.csv', { type: 'text/csv' })
    Object.defineProperty(fileInput, 'files', { value: [tooMany], configurable: true })
    useUi.setState({ toasts: [] })
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
    await settle()
    expect(useUi.getState().toasts[0]).toMatchObject({ title: t('subscriptions.import.too_many_rows', { limit: 500 }), tone: 'danger' })
    expect(document.body.textContent).not.toContain('many.csv')
  })

  it('lists the skipped rows and why after an import finishes', async () => {
    const importRows = vi.fn(async () => ({ created: 1, skipped: [{ row: 2, reason: 'Amount is wrong' }] }))
    useSubscriptions.setState({ selection: [], importRows, settings: null })
    await show()
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const file = new File(['name,expiryDate\r\nNetflix,2026-12-31'], 'ok.csv', { type: 'text/csv' })
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
    await act(async () => { fileInput.dispatchEvent(new Event('change', { bubbles: true })) })
    await settle()
    await act(async () => { buttonByText(t('subscriptions.import.go'))!.click() })
    await settle()
    expect(importRows).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain(t('subscriptions.import.skipped_heading', { count: 1 }))
    expect(document.body.textContent).toContain(t('subscriptions.import.bad_row', { row: 2, reason: 'Amount is wrong' }))
  })

  it('exports with the default account timezone before settings have loaded', async () => {
    useSubscriptions.setState({ selection: [], settings: null })
    await show()
    await act(async () => { buttonByText(t('subscriptions.export'))!.click() })
    expect(spies.toCsv).toHaveBeenCalledWith([], 'Asia/Shanghai')
  })
})