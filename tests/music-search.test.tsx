// @vitest-environment jsdom
/**
 * Search's two new result shapes and the typed suggestion list.
 *
 * The page state is driven by the address, so a test renders it with a committed query and waits
 * for the mocked API. A suggestion pick is asserted at the boundary the box promises: an entity
 * is handed to `onPickSuggestion`, and a term falls back to a normal search commit.
 */
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicArtistSummary, MusicSearchResult, MusicSearchSuggestion, MusicUserSummary } from '../src/shared/music/api'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { MusicSearchBox } from '../src/client/features/music/components/MusicSearchBox'
import { musicText } from '../src/client/features/music/components/labels'
import { SearchPage } from '../src/client/features/music/pages/SearchPage'
import { useMusicUi } from '../src/client/features/music/store/ui'

function emptyResult(type: MusicSearchResult['type']): MusicSearchResult {
  return {
    type,
    tracks: [],
    artists: [],
    albums: [],
    playlists: [],
    users: [],
    mvs: [],
    radios: [],
    total: 0,
    hasMore: false,
  }
}

const artist: MusicArtistSummary = {
  id: 'artist-1',
  name: 'Artist one',
  coverUrl: 'https://provider.example/artist.jpg',
  albumCount: 4,
  followCount: 12_300,
}

const user: MusicUserSummary = {
  id: 'user-1',
  nickname: 'Listener one',
  avatarUrl: 'https://provider.example/user.jpg',
  signature: 'Listening since 2019',
}

function track(id: string, title: string): MusicTrack {
  return {
    id,
    provider: 'netease',
    providerId: id,
    kind: 'song',
    title,
    artists: [{ id: 'artist-1', name: 'Artist one' }],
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

function buttonContaining(scope: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => (button.textContent ?? '').includes(text),
  )
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useMusicUi.setState({ searchHistory: [], nowPlayingTab: 'lyrics' })
  vi.spyOn(musicApi, 'hot').mockResolvedValue({ items: [] })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('SearchPage', () => {
  it('renders artist results as round cards that open the artist page', async () => {
    vi.spyOn(musicApi, 'search').mockResolvedValue({
      ...emptyResult('artist'),
      artists: [artist],
      total: 1,
    })
    window.history.replaceState(null, '', '/music/search')
    rendered = renderElement(createElement(SearchPage, { query: 'artist' }))
    await act(async () => {
      await Promise.resolve()
    })

    act(() => {
      buttonByText(rendered!.container, musicText('music.search.type.artist'))!.click()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(rendered.container.textContent).toContain(artist.name)
    const card = [...rendered.container.querySelectorAll<HTMLAnchorElement>('a.music-card')]
      .find((link) => link.textContent?.includes(artist.name))!
    expect(card).toBeTruthy()
    expect(card.querySelector('img')?.getAttribute('src')).toContain('/api/music/media/provider-cover')
    act(() => card.click())
    expect(window.location.pathname).toBe('/music/artist/artist-1')
  })

  it('renders listener results with the signature as the fact line', async () => {
    vi.spyOn(musicApi, 'search').mockResolvedValue({
      ...emptyResult('user'),
      users: [user],
      total: 1,
    })
    window.history.replaceState(null, '', '/music/search')
    rendered = renderElement(createElement(SearchPage, { query: 'listener' }))
    await act(async () => {
      await Promise.resolve()
    })

    act(() => {
      buttonByText(rendered!.container, musicText('music.search.type.user'))!.click()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(rendered.container.textContent).toContain(user.nickname)
    expect(rendered.container.textContent).toContain(user.signature)
    const card = [...rendered.container.querySelectorAll<HTMLAnchorElement>('a.music-card')]
      .find((link) => link.textContent?.includes(user.nickname))!
    expect(card).toBeTruthy()
    act(() => card.click())
    expect(window.location.pathname).toBe('/music/user/user-1')
  })

  it('does not show page one results under a pending page two key', async () => {
    let resolvePageTwo!: (value: MusicSearchResult) => void
    const search = vi.spyOn(musicApi, 'search')
      .mockResolvedValueOnce({ ...emptyResult('song'), tracks: [track('p1', 'Page one result')], total: 31 })
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePageTwo = resolve }))
    rendered = renderElement(createElement(SearchPage, { query: 'pages' }))
    await act(async () => { await Promise.resolve() })

    act(() => buttonByText(rendered!.container, '2')!.click())
    expect(rendered.container.textContent).not.toContain('Page one result')
    expect(rendered.container.querySelector('[aria-busy="true"]')).toBeTruthy()
    await act(async () => {
      resolvePageTwo({ ...emptyResult('song'), tracks: [track('p2', 'Page two result')], total: 31 })
      await Promise.resolve()
    })
    expect(search).toHaveBeenLastCalledWith('song', 'pages', 2, 30, expect.any(AbortSignal))
    expect(rendered.container.textContent).toContain('Page two result')
  })

  it('cycles song result headers through ascending, descending and the original order', async () => {
    vi.spyOn(musicApi, 'search').mockResolvedValue({
      ...emptyResult('song'),
      tracks: [track('b', 'Bravo'), track('a', 'Alpha'), track('c', 'Charlie')],
      total: 3,
    })
    rendered = renderElement(createElement(SearchPage, { query: 'sort' }))
    await act(async () => { await Promise.resolve() })

    const titles = (): string[] => [...rendered!.container.querySelectorAll('.music-row__title')]
      .map((node) => (node.textContent ?? '').trim())
    const titleHeader = (): HTMLButtonElement => [...rendered!.container.querySelectorAll<HTMLButtonElement>('button.music-songlist__sort')]
      .find((button) => (button.textContent ?? '').includes(musicText('music.songlist.title')))!
    expect(titles()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    expect(titleHeader().getAttribute('aria-label')).toBe(musicText('music.songlist.sort_none', { label: musicText('music.songlist.title') }))

    act(() => titleHeader().click())
    expect(titles()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(titleHeader().getAttribute('aria-label')).toBe(musicText('music.songlist.sort_asc', { label: musicText('music.songlist.title') }))

    act(() => titleHeader().click())
    expect(titles()).toEqual(['Charlie', 'Bravo', 'Alpha'])
    expect(titleHeader().getAttribute('aria-label')).toBe(musicText('music.songlist.sort_desc', { label: musicText('music.songlist.title') }))

    act(() => titleHeader().click())
    expect(titles()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    expect(titleHeader().getAttribute('aria-label')).toBe(musicText('music.songlist.sort_none', { label: musicText('music.songlist.title') }))
  })

  it('hides the previous term while a new term/page key is loading', async () => {
    let resolveNext!: (value: MusicSearchResult) => void
    const search = vi.spyOn(musicApi, 'search')
      .mockResolvedValueOnce({ ...emptyResult('song'), tracks: [track('old', 'Old result')], total: 1 })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveNext = resolve }))
    window.history.replaceState(null, '', '/music/search?q=old')
    rendered = renderElement(createElement(SearchPage, { query: 'old' }))
    await act(async () => { await Promise.resolve() })
    expect(rendered.container.textContent).toContain('Old result')

    rendered.rerender(createElement(SearchPage, { query: 'new' }))
    expect(rendered.container.textContent).not.toContain('Old result')
    expect(rendered.container.querySelector('[aria-busy="true"]')).toBeTruthy()

    await act(async () => {
      resolveNext({ ...emptyResult('song'), tracks: [track('new', 'New result')], total: 1 })
      await Promise.resolve()
    })
    expect(search).toHaveBeenLastCalledWith('song', 'new', 1, 30, expect.any(AbortSignal))
    expect(rendered.container.textContent).toContain('New result')
  })
})

describe('MusicSearchBox', () => {
  it('hands a typed suggestion to the page instead of searching its name', async () => {
    vi.spyOn(musicApi, 'suggest').mockResolvedValue({
      items: [
        { kind: 'album', id: 'album-9', name: 'Album nine', detail: 'Artist one' },
        { kind: 'song', id: 'song-9', name: 'Song nine', detail: 'Artist one' },
      ],
    })
    const onCommit = vi.fn()
    const onPickSuggestion = vi.fn()
    rendered = renderElement(createElement(MusicSearchBox, {
      value: 'nine',
      onChange: () => undefined,
      onCommit,
      onPickSuggestion,
    }))
    const input = rendered.container.querySelector<HTMLInputElement>('input')!

    act(() => {
      input.focus()
    })
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 220))
    })

    const option = [...rendered.container.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((button) => (button.textContent ?? '').includes('Album nine'))
    expect(option, 'the typed suggestion was not rendered').toBeTruthy()
    act(() => option!.click())
    expect(onPickSuggestion).toHaveBeenCalledWith(expect.objectContaining({ kind: 'album', id: 'album-9' }))
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('falls back to committing the name when the page offers no entity handler', async () => {
    vi.spyOn(musicApi, 'suggest').mockResolvedValue({
      items: [{ kind: 'artist', id: 'artist-9', name: 'Artist nine', detail: '' }],
    })
    const onCommit = vi.fn()
    rendered = renderElement(createElement(MusicSearchBox, {
      value: 'nine',
      onChange: () => undefined,
      onCommit,
    }))
    const input = rendered.container.querySelector<HTMLInputElement>('input')!

    act(() => {
      input.focus()
    })
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 220))
    })

    const option = [...rendered.container.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((button) => (button.textContent ?? '').includes('Artist nine'))
    act(() => option!.click())
    expect(onCommit).toHaveBeenCalledWith('Artist nine')
  })

  it('drops a previous term suggestion when the input changes', async () => {
    let resolveOld!: (value: { items: MusicSearchSuggestion[] }) => void
    vi.spyOn(musicApi, 'suggest')
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
      .mockImplementationOnce(() => new Promise(() => undefined))
    rendered = renderElement(createElement(MusicSearchBox, {
      value: 'old',
      onChange: () => undefined,
      onCommit: vi.fn(),
    }))
    const input = rendered.container.querySelector<HTMLInputElement>('input')!
    act(() => input.focus())
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 220)) })

    rendered.rerender(createElement(MusicSearchBox, {
      value: 'new',
      onChange: () => undefined,
      onCommit: vi.fn(),
    }))
    await act(async () => {
      resolveOld({ items: [{ kind: 'artist', id: 'old', name: 'Stale artist', detail: '' }] })
      await Promise.resolve()
    })
    expect(rendered.container.textContent).not.toContain('Stale artist')
    expect(rendered.container.querySelector('[role="option"][aria-disabled="true"]')).toBeTruthy()
  })

  it('moves the active row with Home and End without committing', async () => {
    vi.spyOn(musicApi, 'suggest').mockResolvedValue({
      items: [
        { kind: 'artist', id: 'a1', name: 'First', detail: '' },
        { kind: 'artist', id: 'a2', name: 'Last', detail: '' },
      ],
    })
    const onCommit = vi.fn()
    rendered = renderElement(createElement(MusicSearchBox, {
      value: 'nine',
      onChange: () => undefined,
      onCommit,
    }))
    const input = rendered.container.querySelector<HTMLInputElement>('input')!
    act(() => {
      input.focus()
    })
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 220))
    })

    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
    })
    expect(input.getAttribute('aria-activedescendant')).toContain('-1')
    expect(document.activeElement).toBe(input)
    expect([...rendered.container.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .every((option) => option.tabIndex === -1)).toBe(true)
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(onCommit).toHaveBeenCalledWith('Last')
  })
})
