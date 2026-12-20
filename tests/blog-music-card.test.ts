// @vitest-environment jsdom
/**
 * The blog music card's standalone transport: mounting renders the public track list without the
 * music app's store, and its controls update the blog-local queue and mode.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { BlogMusicConfig } from '../src/shared/blog/model'
import type { BlogMusicHandle, BlogMusicLabels, BlogMusicMountOptions } from '../src/blog-runtime/music'
import '../src/blog-runtime/music'

const labels: BlogMusicLabels = {
  title: 'Music',
  play: 'Play',
  pause: 'Pause',
  previous: 'Previous',
  next: 'Next',
  mode: 'Mode',
  modeSequence: 'Sequence',
  modeRepeatOne: 'Repeat one',
  modeShuffle: 'Shuffle',
  progress: 'Progress',
  volume: 'Volume',
  mute: 'Mute',
  unmute: 'Unmute',
  playlist: 'Playlist',
  empty: 'Empty',
  loading: 'Loading',
  error: 'Error',
  nowPlaying: 'Now playing',
}

const music: BlogMusicConfig = {
  enabled: true,
  provider: 'custom',
  tracks: [
    { id: 'one', title: 'First', artist: 'A', source: '/one.mp3', duration: 120 },
    { id: 'two', title: 'Second', artist: 'B', source: '/two.mp3', duration: 90 },
  ],
  defaultVolume: 0.6,
  defaultMode: 'sequence',
}

let handle: BlogMusicHandle | null = null

afterEach(() => {
  handle?.unmount()
  handle = null
})

describe('the blog music card', () => {
  it('renders the first track and updates mode and playlist from its controls', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const api = (globalThis as typeof globalThis & { InkstoneBlogMusic?: { mount: (options: BlogMusicMountOptions) => Promise<BlogMusicHandle> } }).InkstoneBlogMusic
    expect(api).toBeDefined()
    handle = await api!.mount({ container, music, labels })
    expect(container.querySelector('.blog-music__meta strong')?.textContent).toBe('First')
    expect(container.querySelector('.blog-music__cover')?.getAttribute('aria-hidden')).toBe('true')

    const modeButton = container.querySelector<HTMLButtonElement>('button[aria-label="Mode"]')!
    modeButton.click()
    expect(modeButton.getAttribute('aria-pressed')).toBe('true')
    expect(modeButton.title).toBe('Mode: Repeat one')

    const playlistButton = container.querySelector<HTMLButtonElement>('button[aria-label="Playlist"]')!
    playlistButton.click()
    const rows = container.querySelectorAll('.blog-music__playlist button')
    expect([...rows].map((row) => row.textContent)).toEqual(['First — A', 'Second — B'])
    expect(rows[0]?.getAttribute('aria-current')).toBe('true')

    handle.unmount()
    handle = null
    expect(container.querySelector('.blog-music')).toBeNull()
    container.remove()
  })
})