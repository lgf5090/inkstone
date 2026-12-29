// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { LibraryHealthPanel } from '../src/client/features/music/components/LibraryHealthPanel'
import { musicText } from '../src/client/features/music/components/labels'
import { useMusicLibrary } from '../src/client/features/music/store/library'

vi.mock('../src/client/components/overlay', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/components/overlay')>(),
  confirm: vi.fn(async () => true),
}))

function track(id: string, patch: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id, provider: 'upload', providerId: id, kind: 'song', title: `Song ${id}`,
    artists: [{ id: 'artist', name: 'Artist' }], album: '', albumId: '', coverUrl: '', coverKey: '',
    durationMs: 60_000, format: 'mp3', bitrate: null, size: 100, sha256: 'a'.repeat(64), r2Key: `music/mp3/u1/${id}.mp3`,
    source: 'upload', sourceQuality: '', metadataScannedAt: 1, createdAt: 0, updatedAt: 0,
    ...patch,
  }
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  await initI18n()
  useMusicLibrary.setState({ trackRevision: 0 })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('LibraryHealthPanel duplicate merging', () => {
  it('confirms before merging and refreshes after success', async () => {
    vi.spyOn(musicApi, 'tracks').mockImplementation(async (provider) => ({
      items: provider === 'upload' ? [track('a'), track('b')] : [],
      total: provider === 'upload' ? 2 : 0,
      hasMore: false,
      page: 1,
    }))
    const merge = vi.spyOn(musicApi, 'mergeTracks').mockResolvedValue({ removed: ['b'] })
    const onMerged = vi.fn()
    rendered = renderElement(createElement(LibraryHealthPanel, { tracks: [track('a'), track('b')], onMerged }))
    const button = (label: string): HTMLButtonElement => [...document.body.querySelectorAll<HTMLButtonElement>('button')]
      .find((entry) => entry.textContent?.trim() === label)!
    await act(async () => { button(musicText('music.local.health_scan')).click() })
    await vi.waitFor(() => expect(button(musicText('music.local.health_merge'))).toBeTruthy())
    expect(merge).not.toHaveBeenCalled()
    await act(async () => { button(musicText('music.local.health_merge')).click() })
    await vi.waitFor(() => expect(merge).toHaveBeenCalledWith('a', ['b']))
    expect(onMerged).toHaveBeenCalledOnce()
    expect(useMusicLibrary.getState().trackRevision).toBe(1)
  })

  it('shows suspected groups without a merge button and probes remote references on demand', async () => {
    const remote = track('r1', { provider: 'webdav', providerId: 'ref-1', r2Key: null, sha256: '', source: 'webdav' })
    const remoteDup = track('r2', { provider: 'webdav', providerId: 'ref-1', r2Key: null, sha256: '', source: 'webdav' })
    vi.spyOn(musicApi, 'tracks').mockImplementation(async (provider) => ({
      items: provider === 'webdav' ? [remote, remoteDup] : [],
      total: provider === 'webdav' ? 2 : 0,
      hasMore: false,
      page: 1,
    }))
    const probe = vi.spyOn(musicApi, 'mediaProbe').mockResolvedValue(new Response(null, { status: 206 }))
    rendered = renderElement(createElement(LibraryHealthPanel, { tracks: [remote, remoteDup] }))
    const button = (label: string): HTMLButtonElement | null => [...document.body.querySelectorAll<HTMLButtonElement>('button')]
      .find((entry) => entry.textContent?.trim() === label) ?? null
    await act(async () => { button(musicText('music.local.health_scan'))!.click() })
    await vi.waitFor(() => expect(document.body.textContent).toContain(musicText('music.local.health_suspected', { count: 1 })))
    expect(button(musicText('music.local.health_merge'))).toBeNull()
    await act(async () => { button(musicText('music.local.health_connectivity'))!.click() })
    await vi.waitFor(() => expect(probe).toHaveBeenCalledOnce())
    expect(document.body.textContent).toContain(musicText('music.local.health_connectivity_ok', { count: 1 }))
  })
})
