// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import {
  BatchEditTracksDialog,
  type BatchEditResult,
} from '../src/client/features/music/components/BatchEditTracksDialog'
import { musicText } from '../src/client/features/music/components/labels'
import { LocalMusicPage } from '../src/client/features/music/pages/LocalMusicPage'
import { emptyQueue } from '../src/client/features/music/player/queue'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useUi } from '../src/client/store/ui'

function track(id: string, title = `Track ${id}`): MusicTrack {
  return {
    id,
    provider: 'netease',
    providerId: id,
    kind: 'song',
    title,
    artists: [{ id: `artist-${id}`, name: `Artist ${id}` }],
    album: `Album ${id}`,
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 185_000,
    format: 'mp3',
    bitrate: null,
    size: 1_000,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: '',
    createdAt: 0,
    updatedAt: 0,
  }
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => (button.textContent ?? '').trim() === text)
}

function setInput(input: HTMLInputElement, value: string): void {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setValue.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

async function submit(): Promise<void> {
  await act(async () => {
    document.body.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  localStorage.clear()
  await initI18n()
  useUi.setState({ toasts: [] })
  useMusicLibrary.setState({ favorites: [], playlists: [], trackRevision: 0 })
  useMusicPlayer.setState({
    queue: emptyQueue('order'),
    status: 'idle',
    positionMs: 0,
    durationMs: 0,
    sourceUrl: '',
  })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('BatchEditTracksDialog', () => {
  it('focuses the first field, rejects an empty patch, and closes on Escape', async () => {
    const onClose = vi.fn()
    const onCompleted = vi.fn()
    const update = vi.spyOn(musicApi, 'updateTrackMetadata')
    rendered = renderElement(createElement(BatchEditTracksDialog, {
      tracks: [track('1')],
      open: true,
      onClose,
      onBusyChange: vi.fn(),
      onCompleted,
    }))
    await flush()

    const title = document.body.querySelector<HTMLInputElement>('input')!
    expect(document.activeElement).toBe(title)
    await submit()
    expect(document.body.querySelector('[role="alert"]')?.textContent)
      .toBe(musicText('music.batch_edit.field_required'))
    expect(update).not.toHaveBeenCalled()
    expect(onCompleted).not.toHaveBeenCalled()

    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('sends only filled fields, preserves matching artist ids, and updates player snapshots', async () => {
    const first = track('1')
    const second = track('2')
    const editedFirst = { ...first, title: 'Shared title', updatedAt: 2 }
    const editedSecond = { ...second, title: 'Shared title', updatedAt: 2 }
    const update = vi.spyOn(musicApi, 'updateTrackMetadata')
      .mockResolvedValueOnce({ track: editedFirst })
      .mockResolvedValueOnce({ track: editedSecond })
    useMusicPlayer.setState({ queue: { tracks: [first, second], index: 0, mode: 'order', original: null } })
    const onCompleted = vi.fn()
    const onBusyChange = vi.fn()

    rendered = renderElement(createElement(BatchEditTracksDialog, {
      tracks: [first, second],
      open: true,
      onClose: vi.fn(),
      onBusyChange,
      onCompleted,
    }))
    await flush()
    const inputs = document.body.querySelectorAll<HTMLInputElement>('input')
    setInput(inputs[0]!, '  Shared title  ')
    setInput(inputs[1]!, 'Artist 1 / New artist')
    await submit()

    expect(update).toHaveBeenNthCalledWith(1, '1', {
      title: 'Shared title',
      artists: [{ id: 'artist-1', name: 'Artist 1' }, { id: '', name: 'New artist' }],
    })
    expect(update).toHaveBeenNthCalledWith(2, '2', {
      title: 'Shared title',
      artists: [{ id: '', name: 'Artist 1' }, { id: '', name: 'New artist' }],
    })
    expect(useMusicPlayer.getState().queue.tracks).toEqual([editedFirst, editedSecond])
    expect(onCompleted).toHaveBeenCalledWith({ updated: 2, failed: 0, errors: [] })
    expect(onBusyChange.mock.calls).toEqual([[true], [false]])
    expect(document.body.querySelector('[role="status"]')?.textContent)
      .toBe(musicText('music.batch_edit.summary', { updated: 2, failed: 0 }))
  })

  it('continues after failures, reports exact counts and errors, and cannot close while saving', async () => {
    const first = track('1')
    const second = track('2')
    const third = track('3')
    let resolveFirst!: (value: { track: MusicTrack }) => void
    const update = vi.spyOn(musicApi, 'updateTrackMetadata')
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
      .mockRejectedValueOnce(new Error('Server refused track 2'))
      .mockResolvedValueOnce({ track: { ...third, album: 'Shared album', updatedAt: 3 } })
    const onClose = vi.fn()
    const onCompleted = vi.fn()
    rendered = renderElement(createElement(BatchEditTracksDialog, {
      tracks: [first, second, third],
      open: true,
      onClose,
      onBusyChange: vi.fn(),
      onCompleted,
    }))
    await flush()
    setInput(document.body.querySelectorAll<HTMLInputElement>('input')[2]!, 'Shared album')
    await submit()

    expect(update).toHaveBeenCalledTimes(1)
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      document.body.querySelector<HTMLElement>('[aria-hidden="true"]')?.click()
    })
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      resolveFirst({ track: { ...first, album: 'Shared album', updatedAt: 1 } })
      await Promise.resolve()
    })
    const expected: BatchEditResult = {
      updated: 2,
      failed: 1,
      errors: [{ track: second, message: 'Server refused track 2' }],
    }
    expect(update).toHaveBeenCalledTimes(3)
    expect(onCompleted).toHaveBeenCalledWith(expected)
    const status = document.body.querySelector('[role="status"]')!
    expect(status.textContent).toContain(musicText('music.batch_edit.summary', { updated: 2, failed: 1 }))
    expect(status.textContent).toContain(musicText('music.batch_edit.failure', {
      title: second.title,
      message: 'Server refused track 2',
    }))
  })
})

describe('LocalMusicPage batch tag editing', () => {
  it('edits only selected rendered tracks, bumps once, and reports partial success', async () => {
    const tracks = [track('1', 'First'), track('2', 'Second'), track('3', 'Third')]
    vi.spyOn(musicApi, 'tracks').mockImplementation(async (provider) => ({
      items: provider === 'upload' ? tracks : [],
      total: provider === 'upload' ? tracks.length : 0,
      hasMore: false,
    }))
    const update = vi.spyOn(musicApi, 'updateTrackMetadata')
      .mockResolvedValueOnce({ track: { ...tracks[0]!, album: 'Shared album', updatedAt: 1 } })
      .mockRejectedValueOnce(new Error('Track 2 is read-only'))
    const bump = vi.spyOn(useMusicLibrary.getState(), 'bumpTrackRevision')

    rendered = renderElement(createElement(LocalMusicPage))
    await flush()
    expect(buttonByText(musicText('music.local.batch_edit'))).toBeUndefined()
    act(() => buttonByText(musicText('music.local.select'))!.click())
    const batchButton = buttonByText(musicText('music.local.batch_edit'))!
    expect(batchButton.disabled).toBe(true)

    const rowButtons = [...rendered!.container.querySelectorAll<HTMLButtonElement>('.music-row__main')]
    act(() => {
      rowButtons[0]!.click()
      rowButtons[1]!.click()
    })
    expect(batchButton.disabled).toBe(false)
    act(() => batchButton.click())
    await flush()
    setInput(document.body.querySelector('[role="dialog"]')!.querySelectorAll<HTMLInputElement>('input')[2]!, 'Shared album')
    await submit()

    expect(update).toHaveBeenCalledTimes(2)
    expect(update).toHaveBeenNthCalledWith(1, '1', { album: 'Shared album' })
    expect(update).toHaveBeenNthCalledWith(2, '2', { album: 'Shared album' })
    expect(update).not.toHaveBeenCalledWith('3', expect.anything())
    expect(bump).toHaveBeenCalledTimes(1)
    expect(useUi.getState().toasts).toContainEqual(expect.objectContaining({
      title: musicText('music.batch_edit.partial_title'),
      description: musicText('music.batch_edit.result_counts', { updated: 1, failed: 1 }),
      tone: 'warning',
    }))
  })
})
