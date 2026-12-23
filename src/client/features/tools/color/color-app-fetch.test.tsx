// @vitest-environment jsdom
/**
 * Opening the colour assistant on the favourites tab should read each list once, not once per mount layer.
 */
import { act, createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderElement } from '../../../lib/test-render'
import { initI18n } from '../../../lib/i18n'
import { useToolsStore } from '../store'
import { ColorApp } from './ColorApp'
import { colorApi } from './api'
import { __resetColorReadsForTests } from './store'

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>()
  return {
    ...actual,
    colorApi: {
      ...actual.colorApi,
      getSettings: vi.fn().mockResolvedValue({
        stripHash: false,
        defaultFormat: 'hex',
        defaultUiTab: 'tailwind',
        autoSaveHistory: false,
        updatedAt: 1,
      }),
      listFavorites: vi.fn().mockResolvedValue([]),
      listPalettes: vi.fn().mockResolvedValue([]),
      listHistory: vi.fn().mockResolvedValue([]),
    },
  }
})

beforeEach(async () => {
  vi.clearAllMocks()
  __resetColorReadsForTests()
  await initI18n()
  useToolsStore.setState({ activeColorView: 'favorites' })
})

describe('ColorApp reads', () => {
  it('loads settings with the app and leaves each collection list to one request on the favourites tab', async () => {
    const rendered = renderElement(createElement(ColorApp))
    for (let i = 0; i < 100 && vi.mocked(colorApi.listFavorites).mock.calls.length === 0; i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
    }

    expect(colorApi.getSettings).toHaveBeenCalledTimes(1)
    expect(colorApi.listFavorites).toHaveBeenCalledTimes(1)
    expect(colorApi.listPalettes).toHaveBeenCalledTimes(1)
    expect(colorApi.listHistory).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })
})