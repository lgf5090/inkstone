// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(
  fileURLToPath(new URL(`../src/client/features/music/${path}`, import.meta.url)),
  'utf8',
)

describe('music page polish (P1-30)', () => {
  it('bounds the MV detail page, labels its heading and links artist entries', () => {
    const source = read('pages/MvPage.tsx')
    expect(source).toContain('aria-labelledby={titleId}')
    expect(source).toContain('max-w-[1200px]')
    expect(source).toContain("kind: 'artist'")
    expect(source.match(/music\.mv\.detail_error/g)?.length).toBe(3)
  })

  it('uses the shared detail hero on podcast pages and moved artist suggestions below tabs', () => {
    const podcast = read('pages/PodcastPage.tsx')
    expect(podcast).toContain('<DetailHero')
    expect(podcast).not.toContain('<header className="music-hero">')
    const artist = read('pages/ArtistPage.tsx')
    expect(artist.indexOf('music.similar.artists.title')).toBeGreaterThan(artist.indexOf('<MusicTabs<ArtistTab>'))
  })

  it('groups favourite exports, expands heatmap swatches and clears finished downloads', () => {
    expect(read('pages/FavoritesPage.tsx')).toContain("music.favorites.export_group")
    expect(read('pages/HistoryPage.tsx')).toContain('size-11')
    const downloads = read('pages/DownloadsPage.tsx')
    expect(downloads).toContain('clearCompleted')
    expect(downloads).toContain("item.status === 'queued' || item.status === 'running' || item.status === 'paused'")
    expect(downloads).toContain("music.downloads.clear_completed")
  })
})