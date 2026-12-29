/** Index screens for the catalog shelves the reference app puts in its top navigation. */
import { useId, useState, type ReactNode, type ReactElement } from 'react'
import type { MusicAlbumSummary, MusicPlaylistSummary, MusicToplistSummary } from '@shared/music/api'
import { CardGridSkeleton, MusicCard } from './parts/MediaCards'
import { PageError } from './parts/PageState'
import { MusicPageBody } from './parts/PageState'
import { musicApi } from '../api'
import { useMusicQuery } from '../query'
import { musicPathFor } from '../music-address'
import { Pager } from '../components/Pager'
import { SectionHeader } from '../components/SectionHeader'
import { MusicFilterChips, type MusicTabItem } from '../components/Tabs'
import { musicText } from '../components/labels'
import { navigateToAddress } from '../../../lib/app-history'
import { Empty } from '../../../components/feedback'

const PAGE_SIZE = 30

const ALBUM_AREAS = [
  { value: 'ALL', labelKey: 'music.album.area.all' },
  { value: 'ZH', labelKey: 'music.album.area.chinese' },
  { value: 'EA', labelKey: 'music.album.area.western' },
  { value: 'KR', labelKey: 'music.album.area.korea' },
  { value: 'JP', labelKey: 'music.album.area.japan' },
] as const

type AlbumArea = (typeof ALBUM_AREAS)[number]['value']

function Grid({ children }: { children: ReactNode }): ReactElement {
  return <div className="music-card-grid">{children}</div>
}

function cardMeta(playlist: MusicPlaylistSummary): string {
  return playlist.creator || musicText('music.common.track_count', { count: playlist.trackCount })
}

const PLAYLIST_SOURCE_LABEL_KEYS: Record<string, import('../components/labels').MusicMessageKey> = {
  netease: 'music.provider.netease',
  qq: 'music.provider.qq',
}

export function PlaylistsPage(): ReactElement {
  const headingId = useId()
  const [source, setSource] = useState('netease')
  const [category, setCategory] = useState('')
  const [pageIndex, setPageIndex] = useState(1)
  const providersQuery = useMusicQuery(() => musicApi.providers(), [])
  const sourceItems: MusicTabItem<string>[] = (() => {
    const supported = (providersQuery.data?.items ?? []).filter(
      (item) => item.enabled && item.capabilities.playlists === true && PLAYLIST_SOURCE_LABEL_KEYS[item.id],
    )
    if (supported.length === 0) return [{ value: 'netease', label: musicText('music.provider.netease') }]
    return supported.map((item) => ({ value: item.id, label: musicText(PLAYLIST_SOURCE_LABEL_KEYS[item.id]!) }))
  })()
  const activeSource = sourceItems.some((item) => item.value === source) ? source : 'netease'
  const querySource = activeSource === 'netease' ? undefined : activeSource
  const categories = useMusicQuery(() => musicApi.playlistCategories(querySource), [querySource])
  const query = useMusicQuery(
    () => musicApi.playlistSquare(pageIndex, PAGE_SIZE, category, 'hot', querySource),
    [querySource, category, pageIndex],
  )
  const items = query.data?.items ?? []
  const total = query.data?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const tabs: MusicTabItem<string>[] = [
    { value: '', label: musicText('music.filter.all') },
    ...(categories.data?.items ?? []).map((item) => ({ value: item.name, label: item.name })),
  ]

  return (
    <MusicPageBody as="section" aria-labelledby={headingId}>
      <SectionHeader level={1} id={headingId} title={musicText('music.page.playlists')} description={musicText('music.browse.playlists_hint')} />
      {sourceItems.length > 1 && (
        <MusicFilterChips
          value={activeSource}
          items={sourceItems}
          label={musicText('music.browse.playlist_source_label')}
          onChange={(next) => {
            setSource(next)
            setCategory('')
            setPageIndex(1)
          }}
        />
      )}
      <MusicFilterChips
        value={category}
        items={tabs}
        label={musicText('music.playlist.category_label')}
        onChange={(next) => {
          setCategory(next)
          setPageIndex(1)
        }}
      />
      {categories.status === 'error' && (
        <PageError compact error={categories.error} onRetry={categories.reload} />
      )}
      {query.status === 'error' && !query.data ? <PageError error={query.error} onRetry={query.reload} /> : query.status === 'loading' && !query.data ? <CardGridSkeleton count={12} /> : items.length === 0 ? <Empty art="search" title={musicText('music.browse.empty')} /> : (
        <>
          {query.status === 'error' && <PageError compact error={query.error} onRetry={query.reload} />}
          <Grid>{items.map((item: MusicPlaylistSummary) => (
            <MusicCard key={`${activeSource}:${item.id}`} coverSrc={item.coverUrl || undefined} title={item.name} meta={cardMeta(item)} onOpen={() => navigateToAddress(musicPathFor({ kind: 'playlist', id: item.id, ...(querySource ? { source: querySource } : {}) }))} />
          ))}</Grid>
          <Pager page={pageIndex} pageCount={pageCount} onChange={setPageIndex} />
        </>
      )}
    </MusicPageBody>
  )
}

export function AlbumsPage(): ReactElement {
  const headingId = useId()
  const [area, setArea] = useState<AlbumArea>('ALL')
  const [pageIndex, setPageIndex] = useState(1)
  const areaTabs: MusicTabItem<AlbumArea>[] = ALBUM_AREAS.map((item) => ({
    value: item.value,
    label: musicText(item.labelKey),
  }))
  const query = useMusicQuery(
    () => musicApi.newAlbums(area, pageIndex, PAGE_SIZE),
    [area, pageIndex],
  )
  const items = query.data?.items ?? []
  const total = query.data?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <MusicPageBody as="section" aria-labelledby={headingId}>
      <SectionHeader level={1} id={headingId} title={musicText('music.page.albums')} description={musicText('music.browse.albums_hint')} />
      <MusicFilterChips
        value={area}
        items={areaTabs}
        label={musicText('music.album.area_label')}
        onChange={(next) => {
          setArea(next)
          setPageIndex(1)
        }}
      />
      {query.status === 'error' && !query.data ? <PageError error={query.error} onRetry={query.reload} /> : query.status === 'loading' && !query.data ? <CardGridSkeleton count={12} /> : items.length === 0 ? <Empty art="search" title={musicText('music.browse.empty')} /> : (
        <>
          {query.status === 'error' && <PageError compact error={query.error} onRetry={query.reload} />}
          <Grid>{items.map((item: MusicAlbumSummary) => (
            <MusicCard key={item.id} coverSrc={item.coverUrl || undefined} title={item.name} meta={item.artists.join(' / ') || musicText('music.common.track_count', { count: item.trackCount })} onOpen={() => navigateToAddress(musicPathFor({ kind: 'album', id: item.id }))} />
          ))}</Grid>
          <Pager page={pageIndex} pageCount={pageCount} onChange={setPageIndex} />
        </>
      )}
    </MusicPageBody>
  )
}

export function ToplistsPage(): ReactElement {
  const headingId = useId()
  const [source, setSource] = useState<'netease' | 'qq'>('netease')
  const query = useMusicQuery(() => musicApi.toplists(source === 'netease' ? undefined : source), [source])
  const items = query.data?.items ?? []
  return (
    <MusicPageBody as="section" aria-labelledby={headingId}>
      <SectionHeader level={1} id={headingId} title={musicText('music.page.toplists')} description={musicText('music.browse.toplists_hint')} />
      <MusicFilterChips
        value={source}
        items={[
          { value: 'netease' as const, label: musicText('music.provider.netease') },
          { value: 'qq' as const, label: musicText('music.provider.qq') },
        ]}
        label={musicText('music.toplist.source_label')}
        onChange={setSource}
      />
      {query.status === 'error' && !query.data ? <PageError error={query.error} onRetry={query.reload} /> : query.status === 'loading' && !query.data ? <CardGridSkeleton count={10} /> : items.length === 0 ? <Empty art="search" title={musicText('music.browse.empty')} /> : (
        <Grid>{items.map((item: MusicToplistSummary) => (
          <MusicCard key={item.id} coverSrc={item.coverUrl || undefined} title={item.name} meta={item.description || musicText('music.common.track_count', { count: item.trackCount })} onOpen={() => navigateToAddress(musicPathFor({ kind: 'toplist', id: item.id, ...(source !== 'netease' ? { source } : {}) }))} />
        ))}</Grid>
      )}
    </MusicPageBody>
  )
}
