import { useEffect, useId, useState, type FormEvent, type MouseEvent as ReactMouseEvent, type ReactElement } from 'react'
import { ChevronDown, ChevronRight, Folder, FolderPlus, ListMusic, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import { cn } from '../../../lib/cn'
import { Button, IconButton } from '../../../components/primitives'
import { Field, Input, Select } from '../../../components/form'
import { Menu, Modal, confirm, type MenuItem } from '../../../components/overlay'
import { navigateToAddress } from '../../../lib/app-history'
import { useUi } from '../../../store/ui'
import { musicText } from './labels'
import { PlaylistMenu } from './PlaylistMenu'
import { useMusicLibrary } from '../store/library'
import type { MusicPlaylist, MusicPlaylistFolder } from '@shared/music/model'

const SIDEBAR_PLAYLIST_LIMIT = 30

function PlaylistLink({ playlist, current }: { playlist: MusicPlaylist; current: string }): ReactElement {
  const path = `/music/playlist/${playlist.id}`
  const normalized = current.length > 1 && current.endsWith('/') ? current.slice(0, -1) : current
  const isActive = normalized === path || normalized.startsWith(`${path}/`)
  return (
    <PlaylistMenu
      playlist={playlist}
      onDeleted={() => {
        if (isActive) navigateToAddress('/music/playlists')
      }}
    >
      {(trigger) => (
        <div className="group/playlist relative flex min-w-0 items-center" onContextMenu={trigger.onContextMenu}>
          <a
            href={path}
            aria-current={isActive ? 'page' : undefined}
            onClick={(event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              navigateToAddress(path)
            }}
            className={cn(
              'flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-[var(--r-sm)] px-2.5 pe-8 text-[length:var(--text-12)]',
              'transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)]',
              'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]',
              isActive
                ? 'bg-[var(--bg-hover)] font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
            )}
          >
            <ListMusic size={13} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{playlist.name}</span>
          </a>
          <span className="absolute end-0.5 opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover/playlist:opacity-100 group-focus-within/playlist:opacity-100">
            <IconButton label={musicText('music.playlist.more')} size="xs" {...trigger}>
              <MoreHorizontal size={13} />
            </IconButton>
          </span>
        </div>
      )}
    </PlaylistMenu>
  )
}

function PlaylistRows({ playlists, current, id }: {
  playlists: MusicPlaylist[]
  current: string
  id?: string
}): ReactElement {
  return (
    <ul id={id} className="flex flex-col gap-0.5">
      {playlists.map((playlist) => (
        <li key={playlist.id}><PlaylistLink playlist={playlist} current={current} /></li>
      ))}
    </ul>
  )
}

function FolderRow({ folder, playlists, current, expanded, onToggle, onRename, onDelete }: {
  folder: MusicPlaylistFolder
  playlists: MusicPlaylist[]
  current: string
  expanded: boolean
  onToggle: () => void
  onRename: () => void
  onDelete: () => void
}): ReactElement {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null)
  const listId = useId()
  const items: MenuItem[] = [
    { id: 'rename', label: musicText('music.playlist.folder.rename'), icon: <Pencil size={14} />, onSelect: onRename },
    { id: 'delete', label: musicText('music.playlist.folder.delete'), icon: <Trash2 size={14} />, tone: 'danger', separatorBefore: true, onSelect: onDelete },
  ]
  const openMenu = (event: ReactMouseEvent<HTMLElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    if (anchor) {
      setAnchor(null)
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    setAnchor({ x: rect.left, y: rect.bottom })
  }
  return (
    <section aria-labelledby={`${listId}-name`} className="min-w-0">
      <div className="group/folder relative flex min-w-0 items-center">
        <Button
          variant="ghost"
          size="sm"
          block
          className="min-w-0 justify-start px-1.5 pe-7 text-[var(--text-secondary)]"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={onToggle}
        >
          {expanded ? <ChevronDown size={13} className="shrink-0" aria-hidden="true" /> : <ChevronRight size={13} className="shrink-0" aria-hidden="true" />}
          <Folder size={13} className="shrink-0" aria-hidden="true" />
          <span id={`${listId}-name`} className="truncate">{folder.name}</span>
        </Button>
        <span className="absolute end-0.5 opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover/folder:opacity-100 group-focus-within/folder:opacity-100">
          <IconButton
            label={musicText('music.playlist.folder.more', { name: folder.name })}
            size="xs"
            aria-haspopup="menu"
            aria-expanded={anchor !== null}
            onClick={openMenu}
          >
            <MoreHorizontal size={13} />
          </IconButton>
        </span>
      </div>
      <div id={listId} hidden={!expanded} className="ps-3">
        {playlists.length > 0
          ? <PlaylistRows playlists={playlists} current={current} />
          : <p className="px-2.5 py-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{musicText('music.playlist.folder.empty')}</p>}
      </div>
      {anchor && (
        <Menu anchor={anchor} open onClose={() => setAnchor(null)} items={items} align="end" label={musicText('music.playlist.folder.more', { name: folder.name })} />
      )}
    </section>
  )
}

function FolderDialog({ folder, onClose, onSaved }: {
  folder?: MusicPlaylistFolder
  onClose: () => void
  onSaved: (folder: MusicPlaylistFolder) => void
}): ReactElement {
  const [name, setName] = useState(folder?.name ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const createPlaylistFolder = useMusicLibrary((state) => state.createPlaylistFolder)
  const updatePlaylistFolder = useMusicLibrary((state) => state.updatePlaylistFolder)
  const creating = !folder
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const value = name.trim()
    if (!value) {
      setError(musicText('music.playlist.folder.name_required'))
      return
    }
    setSaving(true)
    setError(null)
    try {
      if (folder) {
        if (!(await updatePlaylistFolder(folder.id, value))) throw new Error(musicText('music.playlist.folder.update_failed'))
        onSaved({ ...folder, name: value })
      } else {
        onSaved(await createPlaylistFolder(value))
      }
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      open
      onClose={() => { if (!saving) onClose() }}
      title={musicText(creating ? 'music.playlist.folder.create_title' : 'music.playlist.folder.rename_title')}
      width={420}
      dismissible={!saving}
    >
      <form className="flex flex-col gap-3" onSubmit={(event) => { void submit(event) }}>
        <Field label={musicText('music.playlist.folder.name')} required>
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={200} placeholder={musicText('music.playlist.folder.name_placeholder')} />
        </Field>
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" type="button" onClick={onClose} disabled={saving}>{musicText('common.cancel')}</Button>
          <Button variant="primary" size="sm" type="submit" loading={saving}>{musicText(creating ? 'music.playlist.folder.create' : 'common.save')}</Button>
        </div>
      </form>
    </Modal>
  )
}

function CreatePlaylistDialog({ folders, onClose }: {
  folders: MusicPlaylistFolder[]
  onClose: () => void
}): ReactElement {
  const [name, setName] = useState('')
  const [folderId, setFolderId] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const createPlaylist = useMusicLibrary((state) => state.createPlaylist)
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const value = name.trim()
    if (!value) {
      setError(musicText('music.playlist.name_required'))
      return
    }
    setCreating(true)
    setError(null)
    try {
      const playlist = await createPlaylist({ name: value, folderId: folderId || null })
      navigateToAddress(`/music/playlist/${playlist.id}`)
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setCreating(false)
    }
  }
  return (
    <Modal open onClose={() => { if (!creating) onClose() }} title={musicText('music.playlist.create')} width={420} dismissible={!creating}>
      <form className="flex flex-col gap-3" onSubmit={(event) => { void submit(event) }}>
        <Field label={musicText('music.playlist.name')} required>
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={200} placeholder={musicText('music.playlist.name_placeholder')} />
        </Field>
        <Field label={musicText('music.playlist.folder.label')}>
          <Select value={folderId} onChange={(event) => setFolderId(event.target.value)}>
            <option value="">{musicText('music.playlist.folder.none')}</option>
            {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
          </Select>
        </Field>
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" type="button" onClick={onClose} disabled={creating}>{musicText('common.cancel')}</Button>
          <Button variant="primary" size="sm" type="submit" loading={creating}>{musicText('music.playlist.create')}</Button>
        </div>
      </form>
    </Modal>
  )
}

export function PlaylistFolderSection({ pathname }: { pathname: string }): ReactElement {
  const status = useMusicLibrary((state) => state.status)
  const playlists = useMusicLibrary((state) => state.playlists)
  const folders = useMusicLibrary((state) => state.playlistFolders)
  const deletePlaylistFolder = useMusicLibrary((state) => state.deletePlaylistFolder)
  const toast = useUi((state) => state.toast)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const rootId = useId()
  const [createPlaylistOpen, setCreatePlaylistOpen] = useState(false)
  const [folderDialog, setFolderDialog] = useState<{ folder?: MusicPlaylistFolder } | null>(null)

  useEffect(() => {
    setCollapsed((current) => new Set([...current].filter((id) => folders.some((folder) => folder.id === id))))
  }, [folders])

  const visiblePlaylists = playlists.slice(0, SIDEBAR_PLAYLIST_LIMIT)
  const rootPlaylists = visiblePlaylists.filter((playlist) => !playlist.folderId)
  const removeFolder = async (folder: MusicPlaylistFolder): Promise<void> => {
    const approved = await confirm({
      title: musicText('music.playlist.folder.delete_title', { name: folder.name }),
      description: musicText('music.playlist.folder.delete_body', { name: folder.name }),
      confirmLabel: musicText('music.playlist.folder.delete'),
      tone: 'danger',
    })
    if (!approved) return
    if (!(await deletePlaylistFolder(folder.id))) {
      toast({ title: musicText('music.playlist.folder.delete_failed'), tone: 'danger' })
    }
  }
  return (
    <div className="mt-4 flex min-h-0 flex-1 flex-col gap-0.5">
      <div className="flex items-center justify-between pr-1">
        <p className="px-2.5 pb-1 text-[length:var(--text-10-5)] font-semibold uppercase tracking-[var(--tracking-section)] text-[var(--text-quaternary)]">
          {musicText('music.page.playlist')}
        </p>
        <div className="flex items-center">
          <IconButton label={musicText('music.playlist.folder.create')} size="xs" onClick={() => setFolderDialog({})}>
            <FolderPlus size={13} />
          </IconButton>
          <IconButton label={musicText('music.playlist.create')} size="xs" onClick={() => setCreatePlaylistOpen(true)}>
            <Plus size={13} />
          </IconButton>
        </div>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain pe-1">
        {status === 'loading' && (
          <p className="px-2.5 py-2 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{musicText('common.loading')}</p>
        )}
        {status !== 'loading' && playlists.length === 0 && folders.length === 0 && (
          <p className="px-2.5 py-2 text-[length:var(--text-11)] leading-relaxed text-[var(--text-quaternary)]">{musicText('music.library.playlists_empty')}</p>
        )}
        {rootPlaylists.length > 0 && (
          <section aria-labelledby={rootId} className="min-w-0">
            <p id={rootId} className="px-2.5 pb-1 pt-1 text-[length:var(--text-10-5)] font-medium text-[var(--text-quaternary)]">
              {musicText('music.playlist.folder.root')}
            </p>
            <PlaylistRows playlists={rootPlaylists} current={pathname} />
          </section>
        )}
        {folders.map((folder) => (
          <FolderRow
            key={folder.id}
            folder={folder}
            playlists={visiblePlaylists.filter((playlist) => playlist.folderId === folder.id)}
            current={pathname}
            expanded={!collapsed.has(folder.id)}
            onToggle={() => setCollapsed((current) => {
              const next = new Set(current)
              if (next.has(folder.id)) next.delete(folder.id)
              else next.add(folder.id)
              return next
            })}
            onRename={() => setFolderDialog({ folder })}
            onDelete={() => { void removeFolder(folder) }}
          />
        ))}
      </div>
      {createPlaylistOpen && (
        <CreatePlaylistDialog
          folders={folders}
          onClose={() => setCreatePlaylistOpen(false)}
        />
      )}
      {folderDialog && (
        <FolderDialog
          key={folderDialog.folder?.id ?? 'create'}
          folder={folderDialog.folder}
          onClose={() => setFolderDialog(null)}
          onSaved={(folder) => setCollapsed((current) => {
            const next = new Set(current)
            next.delete(folder.id)
            return next
          })}
        />
      )}
    </div>
  )
}
