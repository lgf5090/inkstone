// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_MUSIC_SETTINGS, type MusicSettings } from '../src/shared/music/model'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { MusicSettingsPage } from '../src/client/features/music/pages/MusicSettingsPage'
import { useMusicSettings } from '../src/client/features/music/store/settings'

vi.mock('../src/client/features/music/components/CloudSourceSettings', () => ({
  CloudSourceSettings: () => <div data-testid="cloud-settings" />,
}))

vi.mock('../src/client/features/music/components/ScrobbleSettings', () => ({
  ScrobbleSettings: () => <div data-testid="scrobble-settings" />,
}))

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function answer(settings: MusicSettings): Response {
  return Response.json({ settings })
}

function putSettings(fetchMock: ReturnType<typeof vi.fn>, index: number): MusicSettings {
  const init = fetchMock.mock.calls[index]?.[1] as RequestInit | undefined
  return (JSON.parse(String(init?.body)) as { settings: MusicSettings }).settings
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.spyOn(musicApi, 'subsonicTokens').mockResolvedValue({
    username: 'owner',
    endpoint: '/api/subsonic/rest',
    items: [],
  })
  useMusicSettings.setState({
    // keep each settings test independent from the previous one's loaded server document
    server: structuredClone(DEFAULT_MUSIC_SETTINGS),
    serverLoaded: false,
    serverStatus: 'idle',
    serverError: null,
    serverErrorDetail: null,
  })
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('music settings server writes', () => {
  it('ignores edits until the initial GET completes and saves over the loaded document', async () => {
    const initialGet = deferred<Response>()
    const fetchMock = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => initialGet.promise)
      .mockImplementationOnce(async () => answer({ ...DEFAULT_MUSIC_SETTINGS, quality: 'hires' }))
    vi.stubGlobal('fetch', fetchMock)

    const loading = useMusicSettings.getState().loadServer()
    useMusicSettings.getState().saveServer({ quality: 'hires' })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(useMusicSettings.getState().server.quality).toBe(DEFAULT_MUSIC_SETTINGS.quality)

    const stored: MusicSettings = { ...DEFAULT_MUSIC_SETTINGS, quality: 'lossless', autoPlay: true }
    initialGet.resolve(answer(stored))
    await loading

    useMusicSettings.getState().saveServer({ quality: 'hires' })
    await useMusicSettings.getState().flushServer()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(putSettings(fetchMock, 1)).toMatchObject({ quality: 'hires', autoPlay: true })
  })

  it('keeps an earlier successful edit when a later concurrent save fails', async () => {
    const firstPut = deferred<Response>()
    const secondPut = deferred<Response>()
    const fetchMock = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => answer({ ...DEFAULT_MUSIC_SETTINGS, autoPlay: false }))
      .mockImplementationOnce(() => firstPut.promise)
      .mockImplementationOnce(() => secondPut.promise)
    vi.stubGlobal('fetch', fetchMock)
    await useMusicSettings.getState().loadServer()

    useMusicSettings.getState().saveServer({ autoPlay: true })
    const firstSave = useMusicSettings.getState().flushServer()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    useMusicSettings.getState().saveServer({ pureMode: true })
    const allSaves = useMusicSettings.getState().flushServer()
    const confirmed: MusicSettings = { ...DEFAULT_MUSIC_SETTINGS, autoPlay: true }
    firstPut.resolve(answer(confirmed))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
    secondPut.reject(new Error('second save failed'))
    await Promise.all([firstSave, allSaves])

    expect(useMusicSettings.getState().server).toMatchObject({ autoPlay: true, pureMode: false })
    expect(useMusicSettings.getState().serverError).toBe('music.settings.error.save')
  })

  it('does not replay a failed edit as part of a queued save', async () => {
    const firstPut = deferred<Response>()
    const secondPut = deferred<Response>()
    const fetchMock = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => answer(DEFAULT_MUSIC_SETTINGS))
      .mockImplementationOnce(() => firstPut.promise)
      .mockImplementationOnce(() => secondPut.promise)
    vi.stubGlobal('fetch', fetchMock)
    await useMusicSettings.getState().loadServer()

    useMusicSettings.getState().saveServer({ quality: 'hires' })
    const firstSave = useMusicSettings.getState().flushServer()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    useMusicSettings.getState().saveServer({ pureMode: true })
    const allSaves = useMusicSettings.getState().flushServer()
    firstPut.reject(new Error('first save failed'))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))

    expect(putSettings(fetchMock, 2)).toMatchObject({
      quality: DEFAULT_MUSIC_SETTINGS.quality,
      pureMode: true,
    })
    secondPut.resolve(answer({ ...DEFAULT_MUSIC_SETTINGS, pureMode: true }))
    await Promise.all([firstSave, allSaves])
    expect(useMusicSettings.getState().serverError).toBe('music.settings.error.save')
  })
})

describe('music local transition preferences', () => {
  it('clamps the crossfade duration to the supported range', () => {
    useMusicSettings.getState().resetLocal()
    useMusicSettings.getState().setLocal({ transitionMode: 'crossfade', crossfadeSeconds: 99 })
    expect(useMusicSettings.getState().local).toMatchObject({ transitionMode: 'crossfade', crossfadeSeconds: 12 })
  })

  it('shows the duration control only for crossfade and updates the local mode', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(answer(DEFAULT_MUSIC_SETTINGS)))
    vi.spyOn(musicApi, 'account').mockResolvedValue({ account: null })
    useMusicSettings.getState().resetLocal()
    useMusicSettings.getState().setLocal({ transitionMode: 'crossfade', crossfadeSeconds: 8 })
    rendered = renderElement(createElement(MusicSettingsPage))
    await settle()

    const duration = rendered.container.querySelector<HTMLInputElement>('input[aria-label="Crossfade duration"]')
    expect(duration?.value).toBe('8')
    const gapless = [...rendered.container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
      .find((button) => button.textContent?.trim() === 'Gapless')!
    await act(async () => { gapless.click() })
    expect(useMusicSettings.getState().local.transitionMode).toBe('gapless')
    expect(rendered.container.querySelector('input[aria-label="Crossfade duration"]')).toBeNull()
  })
})

describe('MusicSettingsPage loading and account states', () => {
  it('disables server controls until the settings GET completes', async () => {
    const initialGet = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementationOnce(() => initialGet.promise))
    vi.spyOn(musicApi, 'account').mockResolvedValue({ account: null })

    rendered = renderElement(createElement(MusicSettingsPage))
    await settle()

    const quality = rendered.container.querySelector<HTMLButtonElement>('button[aria-label="Streaming quality"]')
    const autoplay = rendered.container.querySelector<HTMLButtonElement>('button[aria-label="Start playing when a track is chosen"]')
    const filename = rendered.container.querySelector<HTMLInputElement>('input[aria-label="Export filename"]')
    const normalize = rendered.container.querySelector<HTMLButtonElement>('button[aria-label="Even out loudness"]')
    expect(quality?.disabled).toBe(true)
    expect(autoplay?.disabled).toBe(true)
    expect(filename?.matches(':disabled')).toBe(true)
    expect(normalize?.disabled).toBe(false)
    expect(rendered.container.querySelector('[data-testid="cloud-settings"]')).toBeNull()

    initialGet.resolve(answer({ ...DEFAULT_MUSIC_SETTINGS, quality: 'lossless' }))
    await settle()

    expect(quality?.disabled).toBe(false)
    expect(filename?.matches(':disabled')).toBe(false)
    expect(quality?.textContent).toContain('Lossless')
    expect(rendered.container.querySelector('[data-testid="cloud-settings"]')).not.toBeNull()
  })

  it('shows a settings load error with retry and keeps server controls disabled', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('settings unavailable', { status: 500 }))
      .mockResolvedValueOnce(answer(DEFAULT_MUSIC_SETTINGS))
      .mockResolvedValueOnce(Response.json({ configured: false }))
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(musicApi, 'account').mockResolvedValue({ account: null })

    rendered = renderElement(createElement(MusicSettingsPage))
    await settle()

    expect(rendered.container.querySelector('[role="alert"]')?.textContent).toContain(t('music.settings.error.load'))
    const quality = rendered.container.querySelector<HTMLButtonElement>('button[aria-label="Streaming quality"]')
    expect(quality?.disabled).toBe(true)
    const retry = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === t('music.error.retry'))
    expect(retry).toBeTruthy()

    await act(async () => { retry!.click() })
    await settle()

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(quality?.disabled).toBe(false)
    expect(rendered.container.querySelector('[role="alert"]')).toBeNull()
  })

  it('shows the dedicated music share-target address', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (input) => (
      String(input).includes('/transcode/status')
        ? Response.json({ configured: false })
        : answer(DEFAULT_MUSIC_SETTINGS)
    )))
    vi.spyOn(musicApi, 'account').mockResolvedValue({ account: null })
    rendered = renderElement(createElement(MusicSettingsPage))
    await settle()
    const input = rendered.container.querySelector<HTMLInputElement>(
      `input[aria-label="${t('music.settings.share_target')}"]`,
    )
    expect(input?.readOnly).toBe(true)
    expect(input?.value).toBe(`${window.location.origin}/share-target?target=music`)
  })

  it('shows an account query error with retry instead of claiming disconnection', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(answer(DEFAULT_MUSIC_SETTINGS)))
    const account = vi.spyOn(musicApi, 'account')
      .mockRejectedValueOnce(new Error('account unavailable'))
      .mockResolvedValueOnce({ account: null })

    rendered = renderElement(createElement(MusicSettingsPage))
    await settle()

    expect(rendered.container.querySelector('[role="alert"]')?.textContent).toContain(t('music.error.title'))
    expect(rendered.container.textContent).not.toContain(t('music.settings.account.disconnected'))
    const retry = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === t('music.error.retry'))
    expect(retry).toBeTruthy()

    await act(async () => { retry!.click() })
    await settle()

    expect(account).toHaveBeenCalledTimes(2)
    expect(rendered.container.textContent).toContain(t('music.settings.account.disconnected'))
    expect(rendered.container.querySelector('[role="alert"]')).toBeNull()
  })
})
