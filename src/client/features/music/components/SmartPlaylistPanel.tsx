import { useId, useState, type FormEvent, type ReactElement } from 'react'
import { ListFilter, Plus, Trash2 } from 'lucide-react'
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { MusicSmartPlaylist, MusicSmartPlaylistRules } from '@shared/music/model'
import { Button, IconButton } from '../../../components/primitives'
import { Checkbox, Input, Segmented } from '../../../components/form'
import { Empty } from '../../../components/feedback'
import { Modal, confirm } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { useMusicQuery } from '../query'
import { evaluateSmartPlaylist } from '../smart-playlists'
import { useMusicLibrary } from '../store/library'
import { musicText } from './labels'
import { SongList } from './SongList'
import { playTracks } from '../pages/parts/playback'
import { QueryError } from '../pages/parts/P2QueryState'

const EMPTY_RULES: MusicSmartPlaylistRules = { query: '', source: 'all', favoritesOnly: false, sort: 'recent' }

export function SmartPlaylistPanel(): ReactElement {
  const prefix = useId()
  const [open, setOpen] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [rules, setRules] = useState<MusicSmartPlaylistRules>(EMPTY_RULES)
  const [saving, setSaving] = useState(false)
  const favorites = useMusicLibrary((state) => state.favorites)
  const favoriteIds = new Set(favorites.map((entry) => entry.id))
  const query = useMusicQuery(() => musicApi.smartPlaylists(), [])
  const tracksQuery = useMusicQuery(async () => {
    const answers = await Promise.all([
      musicApi.tracks('upload', 1, MUSIC_LIMITS.trackListMax),
      musicApi.tracks('download', 1, MUSIC_LIMITS.trackListMax),
      musicApi.tracks('webdav', 1, MUSIC_LIMITS.trackListMax),
      musicApi.tracks('alist', 1, MUSIC_LIMITS.trackListMax),
    ])
    return answers.flatMap((answer) => answer.items)
  }, [], { enabled: selectedId !== null })
  const selected = query.data?.items.find((item) => item.id === selectedId) ?? null
  const tracks = selected && tracksQuery.data ? evaluateSmartPlaylist(tracksQuery.data, selected.rules, favoriteIds) : []

  const create = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (saving || !name.trim()) return
    setSaving(true)
    try {
      await musicApi.createSmartPlaylist(name.trim(), rules)
      setName('')
      setRules(EMPTY_RULES)
      setOpen(false)
      await query.reload()
      useUi.getState().toast({ title: musicText('music.smart.created'), tone: 'success' })
    } catch (error) {
      useUi.getState().toast({
        title: musicText('music.smart.create_failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }

  const remove = async (playlist: MusicSmartPlaylist): Promise<void> => {
    const approved = await confirm({
      title: musicText('music.smart.delete_title'),
      description: musicText('music.smart.delete_body', { name: playlist.name }),
      confirmLabel: musicText('music.smart.delete'),
      tone: 'danger',
    })
    if (!approved) return
    try {
      await musicApi.deleteSmartPlaylist(playlist.id)
      if (selectedId === playlist.id) setSelectedId(null)
      await query.reload()
    } catch (error) {
      useUi.getState().toast({
        title: musicText('music.smart.delete_failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    }
  }

  return (
    <section aria-label={musicText('music.smart.title')} className="flex flex-col gap-[var(--sp-3)]">
      <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)]">
        <div>
          <h2 className="music-section-header__title">{musicText('music.smart.title')}</h2>
          <p className="music-section-header__description">{musicText('music.smart.description')}</p>
        </div>
        <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setOpen(true)}>
          {musicText('music.smart.create')}
        </Button>
      </div>

      {query.status === 'error' && !query.data && (
        <QueryError title={musicText('music.smart.load_failed')} detail={query.error} onRetry={query.reload} />
      )}
      {query.data?.items.length === 0 && (
        <Empty art="folder" compact title={musicText('music.smart.empty')} description={musicText('music.smart.empty_hint')} />
      )}
      <div className="grid gap-[var(--sp-2)] md:grid-cols-2">
        {(query.data?.items ?? []).map((playlist) => (
          <div key={playlist.id} className="flex items-center gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-[var(--sp-3)]">
            <Button
              variant={selectedId === playlist.id ? 'primary' : 'ghost'}
              size="sm"
              icon={<ListFilter size={14} />}
              className="min-w-0 flex-1 justify-start"
              onClick={() => setSelectedId((current) => current === playlist.id ? null : playlist.id)}
            >
              {playlist.name}
            </Button>
            <IconButton size="xs" label={musicText('music.smart.delete')} onClick={() => { void remove(playlist) }}>
              <Trash2 size={13} />
            </IconButton>
          </div>
        ))}
      </div>

      {selected && (
        <div className="flex flex-col gap-[var(--sp-2)]">
          <h3 className="text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]">{selected.name}</h3>
          {tracksQuery.status === 'error' && !tracksQuery.data && (
            <QueryError title={musicText('music.smart.tracks_failed')} detail={tracksQuery.error} onRetry={tracksQuery.reload} />
          )}
          {tracksQuery.status === 'loading' && !tracksQuery.data && <p role="status">{musicText('common.loading')}</p>}
          {tracksQuery.data && tracks.length === 0 && <Empty art="search" compact title={musicText('music.smart.no_matches')} />}
          {tracks.length > 0 && <SongList tracks={tracks} onPlay={(track, queue) => playTracks(queue, track)} />}
        </div>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={musicText('music.smart.create')} width={520} dismissible={!saving}>
        <form className="flex flex-col gap-[var(--sp-3)]" onSubmit={(event) => { void create(event) }}>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${prefix}-name`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {musicText('music.smart.name_label')}
            </label>
            <Input id={`${prefix}-name`} value={name} maxLength={200} disabled={saving} onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${prefix}-query`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {musicText('music.smart.query_label')}
            </label>
            <Input id={`${prefix}-query`} value={rules.query} maxLength={200} disabled={saving} onChange={(event) => setRules((current) => ({ ...current, query: event.target.value }))} />
          </div>
          <Segmented
            value={rules.source}
            options={[
              { value: 'all', label: musicText('music.filter.all') },
              { value: 'upload', label: musicText('music.song.source_r2') },
              { value: 'download', label: musicText('music.page.downloads') },
              { value: 'webdav', label: musicText('music.song.source_webdav') },
              { value: 'alist', label: musicText('music.song.source_alist') },
            ]}
            onChange={(source) => setRules((current) => ({ ...current, source }))}
            label={musicText('music.smart.source_label')}
            disabled={saving}
          />
          <Segmented
            value={rules.sort}
            options={[
              { value: 'recent', label: musicText('music.smart.sort_recent') },
              { value: 'title', label: musicText('music.smart.sort_title') },
              { value: 'duration', label: musicText('music.smart.sort_duration') },
            ]}
            onChange={(sort) => setRules((current) => ({ ...current, sort }))}
            label={musicText('music.smart.sort_label')}
            disabled={saving}
          />
          <Checkbox
            checked={rules.favoritesOnly}
            disabled={saving}
            label={musicText('music.smart.favorites_only')}
            onChange={(favoritesOnly) => setRules((current) => ({ ...current, favoritesOnly }))}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setOpen(false)}>{musicText('common.cancel')}</Button>
            <Button type="submit" variant="primary" size="sm" loading={saving} disabled={!name.trim()}>{musicText('music.smart.create')}</Button>
          </div>
        </form>
      </Modal>
    </section>
  )
}
