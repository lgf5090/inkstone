// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement } from '../src/client/lib/test-render'
import { fetchYouTubeSettings, testYouTubeConnection, updateYouTubeSettings } from '../src/client/features/youtube/api'
import { YouTubeSettingsModal } from '../src/client/features/youtube/settings/YouTubeSettingsModal'
import type { YouTubeSettingsView } from '../src/shared/youtube/settings'

vi.mock('../src/client/features/youtube/api', () => ({
  fetchYouTubeSettings: vi.fn(),
  testYouTubeConnection: vi.fn(),
  updateYouTubeSettings: vi.fn(),
}))

const SETTINGS: YouTubeSettingsView = {
  canEdit: true,
  api: {
    configured: true, source: 'env', hasStoredKey: false, hasEnvKey: true, region: 'GB', dailyQuota: 4321,
    vaultAvailable: true, apiBase: 'https://api.example', imageBase: 'https://images.example', r2Available: true,
  },
}

beforeEach(async () => {
  vi.clearAllMocks()
  vi.mocked(fetchYouTubeSettings).mockResolvedValue(SETTINGS)
  vi.mocked(testYouTubeConnection).mockResolvedValue({ ok: true })
  await initI18n()
})

describe('YouTube settings loading', () => {
  it('retries through the same loading state and fills region and quota on success', async () => {
    let resolveRetry!: (value: YouTubeSettingsView) => void
    vi.mocked(fetchYouTubeSettings).mockRejectedValueOnce(new Error('D1 unavailable'))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve }))
    const view = renderElement(<YouTubeSettingsModal open onClose={() => {}} />)
    await vi.waitFor(() => expect(document.body.textContent).toContain('D1 unavailable'))
    const retry = [...document.body.querySelectorAll('button')].find((button) => button.textContent?.includes('Retry'))!
    await act(async () => { retry.click() })
    expect(document.body.textContent).toContain('Loading')
    expect(document.body.textContent).not.toContain('D1 unavailable')
    await act(async () => { resolveRetry(SETTINGS) })
    await vi.waitFor(() => {
      const inputs = [...document.body.querySelectorAll('input')]
      expect(inputs.some((input) => input.value === 'GB')).toBe(true)
      expect(inputs.some((input) => input.value === '4321')).toBe(true)
    })
    expect(document.body.textContent).not.toContain('Could not load settings')
    view.unmount()
  })

  it('ignores a slow response after closing and uses only the next open request', async () => {
    let resolveFirst!: (value: YouTubeSettingsView) => void
    vi.mocked(fetchYouTubeSettings)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
      .mockResolvedValueOnce({ ...SETTINGS, api: { ...SETTINGS.api, region: 'US', dailyQuota: 999 } })
    const view = renderElement(<YouTubeSettingsModal open onClose={() => {}} />)
    await vi.waitFor(() => expect(fetchYouTubeSettings).toHaveBeenCalledTimes(1))
    view.rerender(<YouTubeSettingsModal open={false} onClose={() => {}} />)
    await act(async () => { resolveFirst(SETTINGS) })
    view.rerender(<YouTubeSettingsModal open onClose={() => {}} />)
    await vi.waitFor(() => {
      const inputs = [...document.body.querySelectorAll('input')]
      expect(inputs.some((input) => input.value === 'US')).toBe(true)
      expect(inputs.some((input) => input.value === '999')).toBe(true)
    })
    expect(fetchYouTubeSettings).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchYouTubeSettings).mock.calls[0]![0]?.aborted).toBe(true)
    view.unmount()
  })

  it('clears a pending save when closed so reopening never sticks in loading', async () => {
    let resolveSave!: (value: YouTubeSettingsView) => void
    vi.mocked(updateYouTubeSettings).mockImplementationOnce(() => new Promise((resolve) => { resolveSave = resolve }))
    const view = renderElement(<YouTubeSettingsModal open onClose={() => {}} />)
    await vi.waitFor(() => expect(document.body.textContent).toContain('Test connection'))
    const save = [...document.body.querySelectorAll('button')].filter((button) => button.textContent?.trim() === 'Save').at(-1)!
    await act(async () => { save.click() })
    view.rerender(<YouTubeSettingsModal open={false} onClose={() => {}} />)
    view.rerender(<YouTubeSettingsModal open onClose={() => {}} />)
    await vi.waitFor(() => expect(fetchYouTubeSettings).toHaveBeenCalledTimes(2))
    await act(async () => { resolveSave(SETTINGS) })
    const saves = [...document.body.querySelectorAll('button')].filter((button) => button.textContent?.trim() === 'Save')
    expect(saves.some((button) => !button.disabled)).toBe(true)
    view.unmount()
  })

  it('tests the configured connection and reports success', async () => {
    const view = renderElement(<YouTubeSettingsModal open onClose={() => {}} />)
    await vi.waitFor(() => expect(document.body.textContent).toContain('Test connection'))
    const button = [...document.body.querySelectorAll('button')].find((entry) => entry.textContent?.includes('Test connection'))!
    await act(async () => { button.click() })
    await vi.waitFor(() => expect(document.body.textContent).toContain('Connection succeeded'))
    expect(testYouTubeConnection).toHaveBeenCalledWith(undefined)
    view.unmount()
  })
})
