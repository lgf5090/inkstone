// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { PlaylistImportDialog } from '../src/client/features/music/components/PlaylistImportDialog'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useUi } from '../src/client/store/ui'

const mocks = vi.hoisted(() => ({ recognize: vi.fn() }))

vi.mock('../src/client/features/music/playlist-ocr', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/music/playlist-ocr')>(),
  recognizePlaylistScreenshot: mocks.recognize,
}))

function track(id: string, title: string, artist: string): MusicTrack {
  return {
    id,
    provider: 'netease',
    providerId: id,
    kind: 'song',
    title,
    artists: [{ id: 'artist', name: artist }],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 180_000,
    format: 'mp3',
    bitrate: null,
    size: null,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: '',
    createdAt: 0,
    updatedAt: 0,
  }
}

function buttonByText(scope: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => (button.textContent ?? '').trim() === text,
  )
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  useUi.setState({ toasts: [] })
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: vi.fn(() => 'blob:ocr-preview') })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: vi.fn() })
  vi.spyOn(useMusicLibrary.getState(), 'load').mockResolvedValue(undefined)
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  delete (URL as Partial<typeof URL>).createObjectURL
  delete (URL as Partial<typeof URL>).revokeObjectURL
})

describe('playlist screenshot OCR import pipeline (F-08)', () => {
  it('runs local OCR, previews editable rows with checkboxes, matches selected rows and imports in batches', async () => {
    mocks.recognize.mockResolvedValue({
      text: 'Alpha - One\nBeta - Two\nGamma - Nobody',
      language: 'eng',
      fallback: true,
    })
    const alpha = track('a1', 'Alpha', 'One')
    const beta = track('b1', 'Beta', 'Two')
    const playlist = {
      id: 'pl-ocr', ownerId: 'u1', role: 'owner' as const, name: 'Screenshot import', description: '', coverUrl: '',
      provider: 'local' as const, providerId: '', kind: 'manual' as const, folderId: null, sortOrder: 0,
      pinnedAt: null, shareSlug: null, trackCount: 1, createdAt: 0, updatedAt: 0,
    }
    const search = vi.spyOn(musicApi, 'search').mockImplementation(async (_type, query) => {
      if (query === 'Alpha One') {
        return { type: 'song', tracks: [alpha, beta], albums: [], artists: [], playlists: [], users: [], mvs: [], radios: [], total: 1, hasMore: false }
      }
      return { type: 'song', tracks: [], albums: [], artists: [], playlists: [], users: [], mvs: [], radios: [], total: 0, hasMore: false }
    })
    vi.spyOn(musicApi, 'createPlaylist').mockResolvedValue(playlist)
    const addItems = vi.spyOn(musicApi, 'addPlaylistItems').mockResolvedValue({ items: [alpha] })
    const onImported = vi.fn()
    const onClose = vi.fn()
    rendered = renderElement(createElement(PlaylistImportDialog, { open: true, onClose, onImported }))
    await flush()

    act(() => buttonByText(document.body, musicText('music.import.mode_ocr'))!.click())
    expect(document.body.textContent).toContain(musicText('music.import.ocr_hint'))
    const input = document.body.querySelector<HTMLInputElement>(`input[type="file"][aria-label="${musicText('music.import.ocr_label')}"]`)!
    const file = new File([new Uint8Array([1, 2, 3])], 'screenshot.png', { type: 'image/png' })
    await act(async () => {
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    act(() => buttonByText(document.body, musicText('music.import.ocr_action'))!.click())
    await flush()

    expect(mocks.recognize).toHaveBeenCalledWith(file, expect.any(Function))
    expect(document.body.textContent).toContain(musicText('music.import.ocr_model_fallback'))
    expect(document.body.textContent).toContain(musicText('music.import.ocr_lines_count', { count: 3, selected: 3 }))

    // Untick Beta before matching; the editable textarea and checklist stay available.
    const betaCheckbox = document.body.querySelector<HTMLButtonElement>(
      `button[role="checkbox"][aria-label="${musicText('music.import.ocr_include_row')} Beta"]`,
    )!
    act(() => betaCheckbox.click())
    expect(document.body.textContent).toContain(musicText('music.import.ocr_lines_count', { count: 3, selected: 2 }))

    act(() => buttonByText(document.body, musicText('music.import.ocr_match_action'))!.click())
    await flush()
    expect(search.mock.calls.map((call) => call[1])).toEqual(['Alpha One', 'Gamma Nobody'])
    expect(document.body.textContent).toContain(musicText('music.import.failed_details', { count: 1, items: 'Gamma' }))

    act(() => buttonByText(document.body, musicText('music.import.commit_matched'))!.click())
    await flush()
    expect(addItems).toHaveBeenCalledWith('pl-ocr', [alpha])
    expect(onImported).toHaveBeenCalledWith('pl-ocr')
    expect(onClose).toHaveBeenCalled()
    expect(useUi.getState().toasts.at(-1)).toMatchObject({
      tone: 'success',
      description: musicText('music.import.failed_skipped', { count: 1 }),
    })
  })

  it('surfaces OCR failures as readable alerts without crashing', async () => {
    const { PlaylistOcrError } = await import('../src/client/features/music/playlist-ocr')
    mocks.recognize.mockRejectedValueOnce(new PlaylistOcrError('ocr_unavailable'))
    rendered = renderElement(createElement(PlaylistImportDialog, { open: true, onClose: vi.fn(), onImported: vi.fn() }))
    await flush()
    act(() => buttonByText(document.body, musicText('music.import.mode_ocr'))!.click())
    const input = document.body.querySelector<HTMLInputElement>(`input[type="file"][aria-label="${musicText('music.import.ocr_label')}"]`)!
    const file = new File([new Uint8Array([1])], 'shot.png', { type: 'image/png' })
    await act(async () => {
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    act(() => buttonByText(document.body, musicText('music.import.ocr_action'))!.click())
    await flush()
    const alert = document.body.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain(musicText('music.import.ocr_unavailable'))
  })
})
