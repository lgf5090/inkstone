// @vitest-environment jsdom
import { act } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement } from '../src/client/lib/test-render'

const mocks = vi.hoisted(() => ({
  listAssets: vi.fn(),
  deleteAsset: vi.fn(),
}))
vi.mock('../src/client/features/tools/calculator/api', () => ({
  calculatorApi: {
    listAssets: mocks.listAssets,
    deleteAsset: mocks.deleteAsset,
    assetUrl: (id: string) => `/api/tools/calculator/assets/${id}/file`,
  },
}))

import { GraphAssetsPanel } from '../src/client/features/tools/calculator/graph/GraphAssetsPanel'

describe('graph assets panel', () => {
  beforeAll(async () => {
    await initI18n()
    installTestGlobals()
  })

  it('lists uploaded graphs, links downloads and deletes an asset', async () => {
    mocks.listAssets.mockResolvedValueOnce([{
      id: 'asset1',
      kind: 'graph_png',
      fileFormat: 'png',
      mimeType: 'image/png',
      fileSize: 2048,
      r2Key: 'calculator/u/asset1.png',
      metadata: {},
      createdAt: 1700000000000,
    }])
    mocks.deleteAsset.mockResolvedValueOnce({ ok: true })
    const view = renderElement(<GraphAssetsPanel open onClose={() => {}} />)
    await act(async () => { await Promise.resolve() })
    const download = [...document.body.querySelectorAll('a')].find((node) => node.textContent?.includes(t('tools.calculator.graph.asset_download')))
    expect(download?.getAttribute('href')).toBe('/api/tools/calculator/assets/asset1/file')
    expect(document.body.textContent).toContain('2.0 KB')
    const remove = [...document.body.querySelectorAll('button')].find((node) => node.textContent?.includes(t('tools.calculator.graph.asset_delete')))
    expect(remove).toBeTruthy()
    await act(async () => { remove!.click() })
    await act(async () => { await Promise.resolve() })
    expect(mocks.deleteAsset).toHaveBeenCalledWith('asset1')
    expect(document.body.textContent).toContain(t('tools.calculator.graph.assets_empty'))
    view.unmount()
  })
})
