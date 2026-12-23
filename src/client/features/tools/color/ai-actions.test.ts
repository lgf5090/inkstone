// @vitest-environment jsdom
/**
 * The views hand AI and upload work to the store; the store owns the busy flag and the toast so no panel
 * calls the API directly.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { colorApi } from './api'
import { useColorStudioStore } from './store'

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>()
  return {
    ...actual,
    colorApi: {
      ...actual.colorApi,
      generateAiPalette: vi.fn(),
      interpretColors: vi.fn(),
      uploadAsset: vi.fn(),
    },
  }
})

const generate = vi.mocked(colorApi.generateAiPalette)
const interpret = vi.mocked(colorApi.interpretColors)
const upload = vi.mocked(colorApi.uploadAsset)

beforeEach(async () => {
  vi.clearAllMocks()
  await initI18n()
  useUi.setState({ toasts: [] })
  useColorStudioStore.setState({
    isGeneratingAiPalette: false,
    isInterpretingColors: false,
    isUploadingPoster: false,
  })
})

describe('store AI and upload actions', () => {
  it('returns the generated palette and warns when the answer is a fallback', async () => {
    generate.mockResolvedValueOnce({
      title: 'Fallback',
      description: '',
      colors: [{ hex: '#627486', name: 'Color 1', description: '' }],
      tags: [],
      degraded: true,
      reason: 'quota',
    })

    const result = await useColorStudioStore.getState().generateAiPalette({ seedHex: '#627486', count: 3 })

    expect(result?.title).toBe('Fallback')
    expect(useColorStudioStore.getState().isGeneratingAiPalette).toBe(false)
    expect(useUi.getState().toasts.map((toast) => toast.tone)).toContain('warning')
  })

  it('returns null and reports the failure when interpretation fails', async () => {
    interpret.mockRejectedValueOnce(new Error('offline'))

    const result = await useColorStudioStore.getState().interpretColors(['#627486'])

    expect(result).toBeNull()
    expect(useColorStudioStore.getState().isInterpretingColors).toBe(false)
    expect(useUi.getState().toasts.map((toast) => toast.title)).toContain(t('tools.color.toast.ai_failed'))
  })

  it('uploads a poster as a PNG asset and clears the busy flag', async () => {
    upload.mockResolvedValueOnce({
      id: 'asset-1',
      r2Key: 'k',
      fileSize: 10,
      fileFormat: 'png',
      downloadUrl: '/api/tools/color/assets/asset-1',
    })

    const asset = await useColorStudioStore.getState().uploadPoster('data:image/png;base64,AA==')

    expect(asset?.id).toBe('asset-1')
    expect(upload).toHaveBeenCalledWith({
      assetType: 'palette_poster',
      fileFormat: 'png',
      data: 'data:image/png;base64,AA==',
    })
    expect(useColorStudioStore.getState().isUploadingPoster).toBe(false)
  })
})