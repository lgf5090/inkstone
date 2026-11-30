// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ParsedTable } from '@shared/development/database/types'
import { initI18n, setLocale, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { DataGenerateDialog } from './DataGenerateDialog'
import type { StudioDriver } from './drivers'

const table: ParsedTable = {
  name: 'items',
  sql: 'CREATE TABLE items (value INTEGER)',
  columns: [{
    name: 'value',
    type: 'INTEGER',
    notNull: false,
    pk: false,
    pkPosition: 0,
    default: null,
    unique: false,
    autoIncrement: false,
  }],
  tableConstraints: [],
  withoutRowid: false,
  strict: false,
}

let view: RenderedElement | null = null
let onError: Mock<(message: string) => void>
let onClose: Mock<() => void>
let query: Mock<StudioDriver['query']>

beforeAll(async () => {
  await initI18n()
  await setLocale('en-US', false)
})

beforeEach(() => {
  onError = vi.fn<(message: string) => void>()
  onClose = vi.fn<() => void>()
  query = vi.fn<StudioDriver['query']>()
})

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
})

async function settle(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve()
  })
}

async function setInput(label: string, value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  if (!input) throw new Error(`Missing input: ${label}`)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('DataGenerateDialog validation', () => {
  it('reports invalid generator configuration and restores the run action', async () => {
    const driver: StudioDriver = {
      type: 'sqlite',
      label: 'Local database',
      query,
      transaction: vi.fn(async () => undefined),
      isDirty: () => false,
      markSaved: () => {},
      close: () => {},
    }
    view = renderElement(
      <DataGenerateDialog
        open
        table={table}
        driver={driver}
        onClose={onClose}
        onGenerated={vi.fn()}
        onError={onError}
      />,
    )
    await settle()
    await setInput('value min', '5')
    await setInput('value max', '1')
    const run = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === t('development.database.generate.run'))
    if (!run) throw new Error('Missing generate button')

    await act(async () => { run.click() })
    await settle()

    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/min.*max/i))
    expect(query).not.toHaveBeenCalled()
    expect(run.disabled).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
  })
})
