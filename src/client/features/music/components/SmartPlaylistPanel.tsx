import { useEffect, useId, useState, type FormEvent, type ReactElement } from 'react'
import { ListFilter, ListPlus, Pencil, Plus, Trash2 } from 'lucide-react'
import type { MusicSmartPlaylist, MusicTrack, SmartPlaylistRulesV2 } from '@shared/music/model'
import { Button, IconButton } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { Empty } from '../../../components/feedback'
import { Modal, confirm } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { useMusicQuery } from '../query'
import { musicText } from './labels'
import { SongList } from './SongList'
import { Pager } from './Pager'
import { SmartPlaylistRuleBuilder } from './SmartPlaylistRuleBuilder'
import { playTracks } from '../pages/parts/playback'
import { createPagedQueueContinuation } from '../player/queue-continuation'
import { useMusicLibrary } from '../store/library'
import { QueryError } from '../pages/parts/P2QueryState'
import {
  SMART_PAGE_SIZE,
  cloneSmartPlaylistRules,
  createEmptySmartPlaylistRules,
  prepareSmartPlaylistRules,
} from '../smart-playlist-editor'

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function SmartPlaylistPanel(): ReactElement {
  const prefix = useId()
  const [open, setOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [rules, setRules] = useState<SmartPlaylistRulesV2>(createEmptySmartPlaylistRules)
  const [saving, setSaving] = useState(false)
  const [page, setPage] = useState(1)
  const [snapshotOpen, setSnapshotOpen] = useState(false)
  const [snapshotName, setSnapshotName] = useState('')
  const [snapshotBusy, setSnapshotBusy] = useState(false)
  const query = useMusicQuery(() => musicApi.smartPlaylists(), [])
  const tracksQuery = useMusicQuery(async () => {
    if (!selectedId) return { items: [], total: 0, page: 1, pageSize: SMART_PAGE_SIZE, hasMore: false }
    return musicApi.evaluateSmartPlaylist(selectedId, { page, pageSize: SMART_PAGE_SIZE })
  }, [selectedId, page], { enabled: selectedId !== null })
  const selected = query.data?.items.find((item) => item.id === selectedId) ?? null
  const tracks = tracksQuery.data?.items ?? []
  const total = tracksQuery.data?.total ?? tracks.length
  const pageSize = tracksQuery.data?.pageSize ?? SMART_PAGE_SIZE
  const pageCount = Math.max(1, Math.ceil(total / Math.max(1, pageSize)))

  useEffect(() => {
    setPage(1)
    setSnapshotOpen(false)
  }, [selectedId])

  const openCreate = (): void => {
    setEditingId(null)
    setName('')
    setRules(createEmptySmartPlaylistRules())
    setOpen(true)
  }

  const openEdit = (playlist: MusicSmartPlaylist): void => {
    setEditingId(playlist.id)
    setName(playlist.name)
    setRules(cloneSmartPlaylistRules(playlist.rules))
    setOpen(true)
  }

  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (saving || !name.trim()) return
    const prepared = prepareSmartPlaylistRules(rules)
    if (!prepared.ok) {
      useUi.getState().toast({ title: musicText('music.smart.invalid_rules'), tone: 'danger' })
      return
    }
    setSaving(true)
    try {
      if (editingId) {
        await musicApi.updateSmartPlaylist(editingId, { name: name.trim(), rules: prepared.rules })
        if (editingId === selectedId) tracksQuery.reload()
        useUi.getState().toast({ title: musicText('music.smart.updated'), tone: 'success' })
      } else {
        await musicApi.createSmartPlaylist(name.trim(), prepared.rules)
        useUi.getState().toast({ title: musicText('music.smart.created'), tone: 'success' })
      }
      setName('')
      setRules(createEmptySmartPlaylistRules())
      setEditingId(null)
      setOpen(false)
      await query.reload()
    } catch (error) {
      useUi.getState().toast({
        title: musicText(editingId ? 'music.smart.update_failed' : 'music.smart.create_failed'),
        description: describe(error),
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
        description: describe(error),
        tone: 'danger',
      })
    }
  }

  const playSelected = (track: MusicTrack, queue: readonly MusicTrack[]): void => {
    const continuation = selectedId && page < pageCount && queue[0]
      ? createPagedQueueContinuation({
          firstTrackId: queue[0].id,
          initialPage: page,
          initialHasMore: page < pageCount,
          fetchPage: async (nextPage) => {
            const next = await musicApi.evaluateSmartPlaylist(selectedId, { page: nextPage, pageSize: SMART_PAGE_SIZE })
            return { tracks: next.items, hasMore: next.hasMore ?? false }
          },
        })
      : undefined
    playTracks(queue, track, continuation)
  }

  const createSnapshot = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!selected || snapshotBusy || !snapshotName.trim()) return
    setSnapshotBusy(true)
    try {
      const answer = await musicApi.snapshotSmartPlaylist(selected.id, snapshotName.trim())
      useUi.getState().toast({
        title: musicText('music.smart.snapshot_created', { count: answer.trackCount }),
        tone: 'success',
      })
      setSnapshotOpen(false)
      setSnapshotName('')
      void useMusicLibrary.getState().load()
    } catch (error) {
      useUi.getState().toast({
        title: musicText('music.smart.snapshot_failed'),
        description: describe(error),
        tone: 'danger',
      })
    } finally {
      setSnapshotBusy(false)
    }
  }

  return (
    <section aria-label={musicText('music.smart.title')} className="flex flex-col gap-[var(--sp-3)]">
      <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)]">
        <div>
          <h2 className="music-section-header__title">{musicText('music.smart.title')}</h2>
          <p className="music-section-header__description">{musicText('music.smart.description')}</p>
        </div>
        <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={openCreate}>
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
            <IconButton size="xs" label={musicText('music.smart.edit_action')} onClick={() => openEdit(playlist)}>
              <Pencil size={13} />
            </IconButton>
            <IconButton size="xs" label={musicText('music.smart.delete')} onClick={() => { void remove(playlist) }}>
              <Trash2 size={13} />
            </IconButton>
          </div>
        ))}
      </div>

      {selected && (
        <div className="flex flex-col gap-[var(--sp-2)]">
          <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)]">
            <div className="flex flex-col gap-0.5">
              <h3 className="text-[length:var(--text-13)] font-medium text-[var(--text-secondary)]">{selected.name}</h3>
              <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {musicText('music.smart.conditions_summary', {
                  count: selected.rules.conditions.length,
                  limit: selected.rules.limit,
                })}
              </span>
            </div>
            <Button
              size="sm"
              variant="secondary"
              icon={<ListPlus size={14} />}
              onClick={() => {
                setSnapshotName(`${selected.name} (${musicText('music.smart.snapshot_default_suffix')})`)
                setSnapshotOpen(true)
              }}
            >
              {musicText('music.smart.snapshot')}
            </Button>
          </div>
          {tracksQuery.status === 'error' && !tracksQuery.data && (
            <QueryError title={musicText('music.smart.tracks_failed')} detail={tracksQuery.error} onRetry={tracksQuery.reload} />
          )}
          {tracksQuery.status === 'loading' && !tracksQuery.data && <p role="status">{musicText('common.loading')}</p>}
          {tracksQuery.data && tracks.length === 0 && <Empty art="search" compact title={musicText('music.smart.no_matches')} />}
          {tracks.length > 0 && <SongList tracks={tracks} onPlay={playSelected} />}
          {pageCount > 1 && <Pager page={page} pageCount={pageCount} onChange={setPage} />}
        </div>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={musicText(editingId ? 'music.smart.edit' : 'music.smart.create')}
        width={640}
        dismissible={!saving}
      >
        <form className="flex flex-col gap-[var(--sp-3)]" onSubmit={(event) => { void save(event) }}>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${prefix}-name`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {musicText('music.smart.name_label')}
            </label>
            <Input id={`${prefix}-name`} value={name} maxLength={200} disabled={saving} onChange={(event) => setName(event.target.value)} />
          </div>
          <SmartPlaylistRuleBuilder idPrefix={`${prefix}-builder`} rules={rules} onChange={setRules} disabled={saving} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setOpen(false)}>
              {musicText('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={saving} disabled={!name.trim()}>
              {musicText(editingId ? 'music.edit.save' : 'music.smart.create')}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={snapshotOpen}
        onClose={() => { if (!snapshotBusy) setSnapshotOpen(false) }}
        title={musicText('music.smart.snapshot_title')}
        width={420}
        dismissible={!snapshotBusy}
      >
        <form className="flex flex-col gap-[var(--sp-3)]" onSubmit={(event) => { void createSnapshot(event) }}>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${prefix}-snapshot`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {musicText('music.smart.snapshot_name_label')}
            </label>
            <Input
              id={`${prefix}-snapshot`}
              value={snapshotName}
              maxLength={200}
              disabled={snapshotBusy}
              onChange={(event) => setSnapshotName(event.target.value)}
            />
          </div>
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {musicText('music.smart.snapshot_hint')}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={snapshotBusy} onClick={() => setSnapshotOpen(false)}>
              {musicText('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={snapshotBusy} disabled={!snapshotName.trim()}>
              {musicText('music.smart.snapshot')}
            </Button>
          </div>
        </form>
      </Modal>
    </section>
  )
}
