import { act } from 'react'
import { describe, expect, it } from 'vitest'
import { MusicFilterChips, MusicTabs } from '../src/client/features/music/components/Tabs'
import { MusicCard } from '../src/client/features/music/pages/parts/MediaCards'
import { SongList } from '../src/client/features/music/components/SongList'
import { DetailHeroSkeleton } from '../src/client/features/music/pages/parts/Hero'
import { MusicPageBody } from '../src/client/features/music/pages/parts/PageState'
import { MUSIC_NAV_ITEMS, isMusicNavActive } from '../src/client/features/music/music-nav'
import { renderElement } from '../src/client/lib/test-render'
import type { MusicTrack } from '../src/shared/music/model'

const track = {
  id: 't1', provider: 'upload', title: 'Song', artists: [{ id: '', name: 'Singer' }], album: 'Album',
  durationMs: 1000, format: 'mp3', coverUrl: '', source: 'upload',
} as unknown as MusicTrack

describe('music navigation, layout, tabs and song list semantics (P1-21/22/24/25)', () => {
  it('keeps one unique navigation manifest shared by rail and mobile strip', () => {
    const paths = MUSIC_NAV_ITEMS.map((item) => item.path)
    expect(new Set(paths).size).toBe(paths.length)
    expect(paths).toContain('/music/settings')
    expect(isMusicNavActive('/music/playlist/abc', '/music')).toBe(false)
    expect(isMusicNavActive('/music/search/', '/music/search')).toBe(true)
  })

  it('provides width variants and a shared hero art size class for skeleton and cover', () => {
    const narrow = renderElement(<MusicPageBody width="narrow">x</MusicPageBody>)
    expect(narrow.container.firstElementChild?.className).toContain('max-w-[960px]')
    narrow.unmount()
    const skeleton = renderElement(<DetailHeroSkeleton />)
    expect(skeleton.container.querySelector('.music-hero__art')).not.toBeNull()
    skeleton.unmount()
  })

  it('links tabs to a panel and does not steal vertical arrow keys', () => {
    let value: 'a' | 'b' = 'a'
    const view = renderElement(
      <MusicTabs
        value={value}
        items={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]}
        onChange={(next) => { value = next }}
        label="Sections"
        panelId="sections-panel"
      />,
    )
    const tabs = view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    expect(tabs[0]!.id).toContain('-tab-a')
    expect(tabs[0]!.getAttribute('aria-controls')).toBe('sections-panel')
    act(() => {
      tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(value).toBe('a')
    act(() => {
      tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(value).toBe('b')
    view.unmount()
  })

  it('renders category filters as pressed buttons and leaves ArrowDown scrolling alone', () => {
    let value: 'all' | 'rock' = 'all'
    const view = renderElement(
      <MusicFilterChips
        value={value}
        items={[{ value: 'all', label: 'All' }, { value: 'rock', label: 'Rock' }]}
        onChange={(next) => { value = next }}
        label="Categories"
      />,
    )
    const group = view.container.querySelector('[role="group"][aria-label="Categories"]')
    expect(group).not.toBeNull()
    expect(view.container.querySelector('[role="tablist"]')).toBeNull()
    const buttons = [...view.container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual(['true', 'false'])
    const down = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    act(() => { buttons[1]!.dispatchEvent(down) })
    expect(down.defaultPrevented).toBe(false)
    expect(value).toBe('all')
    act(() => { buttons[1]!.click() })
    expect(value).toBe('rock')
    view.unmount()
  })

  it('renders the card as a real anchor with a sibling play action (P1-23)', () => {
    let opened = 0
    const view = renderElement(
      <MusicCard
        href="/music/playlist/42"
        title="Road trip"
        onOpen={() => { opened += 1 }}
        action={<button type="button" aria-label="Play">Play</button>}
      />,
    )
    const link = view.container.querySelector('a')!
    expect(link.getAttribute('href')).toBe('/music/playlist/42')
    expect(link.querySelector('button')).toBeNull()
    expect(view.container.querySelector('button')?.getAttribute('aria-label')).toBe('Play')
    const modified = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true, button: 0 })
    link.dispatchEvent(modified)
    expect(modified.defaultPrevented).toBe(false)
    expect(opened).toBe(0)
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    expect(opened).toBe(1)
    view.unmount()
  })

  it('renders the library song list as a semantic list without an incomplete table grid', () => {
    const view = renderElement(
      <SongList tracks={[track]} onPlay={() => undefined} columns={{ source: true, size: true }} />,
    )
    expect(view.container.querySelector('[role="table"]')).toBeNull()
    expect(view.container.querySelector('[role="columnheader"]')).toBeNull()
    expect(view.container.querySelector('ul[role="list"]')).not.toBeNull()
    view.unmount()
  })
})