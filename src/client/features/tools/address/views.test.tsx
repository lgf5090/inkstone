// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import axe from 'axe-core'
import { DEFAULT_ADDRESS_SETTINGS } from '@shared/tools/address/constants'
import { generateAddress } from '@shared/tools/address/engine/generate'
import type { AddressRecord, AddressShareCreateResult } from '@shared/tools/address/types'
import { initI18n, t } from '../../../lib/i18n'
import { flushLazyModules, installTestGlobals, renderElement, type RenderedElement } from '../../../lib/test-render'
import { addressApi } from './api'
import { useAddressStore } from './store'
import { GeneratorView } from './views/GeneratorView'
import { BatchView } from './views/BatchView'
import { FavoritesView } from './views/FavoritesView'
import { HistoryView } from './views/HistoryView'
import { SettingsView } from './views/SettingsView'

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>()
  return {
    ...actual,
    addressApi: {
      listRecords: vi.fn(),
      listRecordFacets: vi.fn(),
      getRecord: vi.fn(),
      createRecord: vi.fn(),
      updateRecord: vi.fn(),
      deleteRecord: vi.fn(),
      batchDeleteRecords: vi.fn(),
      batchUpdateRecords: vi.fn(),
      importRecords: vi.fn(),
      touchRecord: vi.fn(),
      deleteAllRecords: vi.fn(),
      createShare: vi.fn(),
      listShares: vi.fn(),
      revokeShare: vi.fn(),
      listHistory: vi.fn(),
      appendHistory: vi.fn(),
      clearHistory: vi.fn(),
      deleteHistory: vi.fn(),
      createExport: vi.fn(),
      listExports: vi.fn(),
      deleteExport: vi.fn(),
      deleteAllExports: vi.fn(),
      getSettings: vi.fn(),
      saveSettings: vi.fn(),
    },
  }
})

const ui = vi.mocked(addressApi)

function makeAddress(seed = 'ui-test-seed') {
  return generateAddress({ country: 'us', displayMode: 'ui', seed, locale: 'zh-CN' })
}

function makeRecord(seed = 'ui-test-seed'): AddressRecord {
  const data = makeAddress(seed)
  return {
    id: 'rec-1',
    label: `${data.firstName} ${data.lastName}`,
    note: '',
    category: '测试',
    tags: ['demo'],
    isPinned: false,
    country: data.country,
    regionCode: data.regionCode,
    displayMode: data.displayMode,
    data,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: 1,
  }
}

function resetApi(): void {
  ui.listRecords.mockResolvedValue({ items: [], total: 0 })
  ui.listRecordFacets.mockResolvedValue({ categories: [], tags: [] })
  ui.listExports.mockResolvedValue({ items: [], total: 0 })
  ui.listShares.mockResolvedValue([])
  ui.listHistory.mockResolvedValue({ items: [], total: 0 })
  ui.appendHistory.mockResolvedValue({ inserted: 1 })
  ui.importRecords.mockResolvedValue({ imported: 10, skipped: 0 })
  ui.saveSettings.mockImplementation(async (settings) => ({ ...settings, updatedAt: 2 }))
  ui.deleteExport.mockResolvedValue(undefined)
  ui.deleteHistory.mockResolvedValue(undefined)
  ui.clearHistory.mockResolvedValue(undefined)
  ui.deleteRecord.mockResolvedValue(undefined)
  ui.updateRecord.mockImplementation(async (id, patch) => ({ ...makeRecord(), id, ...patch }))
  ui.touchRecord.mockResolvedValue(makeRecord())
}

function resetStore(): void {
  useAddressStore.setState({
    settings: { ...DEFAULT_ADDRESS_SETTINGS, fieldKeys: [...DEFAULT_ADDRESS_SETTINGS.fieldKeys] },
    settingsLoaded: true,
    settingsLoadFailed: false,
    error: null,
    historySyncError: false,
    options: {
      country: 'us',
      regionCode: '',
      districtCode: '',
      displayMode: 'ui',
      seed: '',
      fieldKeys: [...DEFAULT_ADDRESS_SETTINGS.fieldKeys],
    },
    current: null,
    savedRecordId: null,
  })
}

function findButton(label: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll('button')).find(
    (item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label,
  )
  if (!button) throw new Error(`button not found: ${label}`)
  return button
}

async function settle(ms = 30): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

async function expectAccessible(container: HTMLElement): Promise<void> {
  const result = await axe.run(container, {
    rules: {
      'color-contrast': { enabled: false },
      region: { enabled: false },
    },
  })
  const severe = result.violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical',
  )
  expect(severe.map((violation) => `${violation.id}: ${violation.nodes.length}`)).toEqual([])
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  initI18n()
  window.history.replaceState(null, '', '/tools/address')
  vi.clearAllMocks()
  resetApi()
  resetStore()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('address views', () => {
  it('generator associates labels, announces the result and passes axe', async () => {
    rendered = renderElement(createElement(GeneratorView))
    await settle()
    const countryLabel = document.querySelector(`label[for]`)
    expect(countryLabel).not.toBeNull()
    await act(async () => {
      findButton(t('tools.address.generator.generate')).click()
    })
    await settle()
    const current = useAddressStore.getState().current
    expect(current).not.toBeNull()
    expect(rendered.container.textContent).toContain(current?.fullAddress.split('\n')[0] ?? '')
    expect(rendered.container.querySelector('[aria-live="polite"]')?.className).toContain('sr-only')
    await expectAccessible(rendered.container)
  })

  it('batch view previews card, table and text modes and saves favorites', async () => {
    rendered = renderElement(createElement(BatchView))
    await settle()
    await act(async () => {
      findButton(t('tools.address.batch.preview')).click()
    })
    await settle()
    expect(rendered.container.querySelector('table')).toBeNull()
    await act(async () => {
      findButton(t('tools.address.batch.view_table')).click()
    })
    await settle()
    expect(rendered.container.querySelector('table')).not.toBeNull()
    await act(async () => {
      findButton(t('tools.address.batch.view_text')).click()
    })
    await settle()
    expect(rendered.container.querySelector('pre')).not.toBeNull()
    await act(async () => {
      findButton(t('tools.address.batch.save_favorites')).click()
    })
    await settle(60)
    expect(ui.importRecords).toHaveBeenCalledTimes(1)
    const payload = ui.importRecords.mock.calls[0][0]
    expect(payload.records).toHaveLength(10)
    expect(payload.records.every((record) => record.tags.includes('batch'))).toBe(true)
    await expectAccessible(rendered.container)
  })

  it('favorites view renders records, opens share dialog with QR and passes axe', async () => {
    const record = makeRecord()
    ui.listRecords.mockResolvedValue({ items: [record], total: 1 })
    ui.listRecordFacets.mockResolvedValue({
      categories: [{ name: '测试', count: 1 }],
      tags: [{ name: 'demo', count: 1 }],
    })
    const share: AddressShareCreateResult = {
      token: 'tok-123',
      url: '/tools/address/s/tok-123',
      expiresAt: 9_999_999_999,
    }
    ui.createShare.mockResolvedValue(share)
    rendered = renderElement(createElement(FavoritesView))
    await flushLazyModules(() => rendered?.container.textContent?.includes(record.label) ?? false)
    expect(rendered.container.textContent).toContain(record.label)
    await act(async () => {
      findButton(t('tools.address.generator.share')).click()
    })
    await settle()
    await act(async () => {
      findButton(t('tools.address.share.create')).click()
    })
    await settle()
    expect(ui.createShare).toHaveBeenCalledWith(record.id, 7)
    const qr = rendered.container.ownerDocument.querySelector(`[role="img"][aria-label="${t('tools.address.share.qr_label')}"]`)
    expect(qr).not.toBeNull()
    await expectAccessible(rendered.container)
  })

  it('history view lists entries and passes axe', async () => {
    const data = makeAddress('history-seed')
    ui.listHistory.mockResolvedValue({
      items: [{ id: 'h-1', country: data.country, regionCode: data.regionCode, displayMode: data.displayMode, data, createdAt: Date.now() }],
      total: 1,
    })
    rendered = renderElement(createElement(HistoryView))
    await flushLazyModules(() => rendered?.container.textContent?.includes(data.city) ?? false)
    expect(rendered.container.textContent).toContain(data.city)
    await expectAccessible(rendered.container)
  })

  it('settings view saves the edited settings and passes axe', async () => {
    rendered = renderElement(createElement(SettingsView))
    await settle()
    await act(async () => {
      findButton(t('tools.address.settings.save')).click()
    })
    await settle()
    expect(ui.saveSettings).toHaveBeenCalledTimes(1)
    await expectAccessible(rendered.container)
  })
})