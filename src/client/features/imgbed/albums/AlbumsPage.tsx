import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { FolderPlus, Images, Link2, Pencil, Plus, Search, Trash2, X } from 'lucide-react'
import type { ImgbedFile } from '@shared/imgbed/model'
import { Button, IconButton } from '../../../components/primitives'
import { Checkbox, Input, Textarea } from '../../../components/form'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Modal, confirm } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import {
  imgbedAddAlbumFiles,
  imgbedCreateAlbum,
  imgbedDeleteAlbum,
  imgbedGetAlbum,
  imgbedList,
  imgbedListAlbums,
  imgbedRemoveAlbumFiles,
  imgbedUpdateAlbum,
  type ImgbedAlbum,
} from '../api'
import { ShareDialog, type ShareTarget } from '../library/ShareDialog'

function filePath(id: string): string {
  return id.split('/').map(encodeURIComponent).join('/')
}

export function AlbumsPage(): ReactElement {
  const toast = useUi((state) => state.toast)
  const [albums, setAlbums] = useState<ImgbedAlbum[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<ImgbedAlbum | null>(null)
  const [files, setFiles] = useState<ImgbedFile[]>([])
  const [detailLoading, setDetailLoading] = useState(false)
  const [editor, setEditor] = useState<{ album: ImgbedAlbum | null } | null>(null)
  const [adding, setAdding] = useState(false)
  const [shareTarget, setShareTarget] = useState<ShareTarget | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try { setAlbums(await imgbedListAlbums()) }
    catch (reason) { setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) }
    finally { setLoading(false) }
  }, [])

  useEffect(() => { void load() }, [load])

  const openAlbum = useCallback(async (album: ImgbedAlbum): Promise<void> => {
    setSelected(album)
    setFiles([])
    setDetailLoading(true)
    try {
      const detail = await imgbedGetAlbum(album.id)
      setSelected(detail.album)
      setFiles(detail.files)
    } catch (reason) {
      toast({ title: reason instanceof Error ? reason.message : t('imgbed.common.error'), tone: 'danger' })
      setSelected(null)
    } finally { setDetailLoading(false) }
  }, [toast])

  const removeFile = async (file: ImgbedFile): Promise<void> => {
    if (!selected) return
    try {
      await imgbedRemoveAlbumFiles(selected.id, [file.id])
      setFiles((current) => current.filter((item) => item.id !== file.id))
      setSelected((current) => current ? { ...current, fileCount: Math.max(0, current.fileCount - 1) } : current)
    } catch (reason) { toast({ title: reason instanceof Error ? reason.message : t('imgbed.common.error'), tone: 'danger' }) }
  }

  const deleteSelected = async (): Promise<void> => {
    if (!selected) return
    if (!await confirm({ title: t('imgbed.album.delete_confirm', { name: selected.name }), tone: 'danger', confirmLabel: t('imgbed.album.delete') })) return
    try {
      await imgbedDeleteAlbum(selected.id)
      setSelected(null)
      setFiles([])
      await load()
    } catch (reason) { toast({ title: reason instanceof Error ? reason.message : t('imgbed.common.error'), tone: 'danger' }) }
  }

  return (
    <div className="mx-auto min-h-full w-full max-w-6xl space-y-4 p-3 md:p-5">
      <header className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{t('imgbed.album.title')}</h2>
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('imgbed.album.subtitle')}</p>
        </div>
        <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditor({ album: null })}>{t('imgbed.album.create')}</Button>
      </header>
      {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : error ? (
        <Empty art="search" title={error} action={<Button onClick={() => void load()}>{t('imgbed.common.retry')}</Button>} />
      ) : !albums.length ? (
        <Empty art="search" title={t('imgbed.album.empty')} action={<Button icon={<FolderPlus size={14} />} onClick={() => setEditor({ album: null })}>{t('imgbed.album.create')}</Button>} />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {albums.map((album) => (
            <button key={album.id} type="button" onClick={() => void openAlbum(album)} className="flex min-h-[132px] flex-col rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 text-left transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
              <span className="flex items-center gap-2">
                <span className="flex size-9 items-center justify-center rounded-[var(--r-md)] bg-[var(--accent-soft)] text-[var(--accent-on-soft)]"><Images size={17} /></span>
                <span className="min-w-0 flex-1 truncate text-[length:var(--text-14)] font-medium text-[var(--text-primary)]">{album.name}</span>
                {album.hasPublicShare ? <Link2 size={14} role="img" aria-label={t('imgbed.share.active')} className="shrink-0 text-[var(--accent)]" /> : null}
              </span>
              <span className="mt-3 line-clamp-2 min-h-10 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{album.description || t('imgbed.album.no_description')}</span>
              <span className="mt-auto pt-3 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">{t('imgbed.album.file_count', { count: album.fileCount })}</span>
            </button>
          ))}
        </div>
      )}

      <AlbumEditor editor={editor} onClose={() => setEditor(null)} onSaved={async (album) => {
        setEditor(null)
        await load()
        if (selected?.id === album.id) await openAlbum(album)
      }} />

      <Modal open={Boolean(selected)} onClose={() => { setSelected(null); setFiles([]) }} title={selected?.name ?? ''} width={920}>
        {selected ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start gap-3">
              <p className="min-w-0 flex-1 whitespace-pre-wrap text-[length:var(--text-12)] text-[var(--text-tertiary)]">{selected.description || t('imgbed.album.no_description')}</p>
              <div className="flex flex-wrap gap-1">
                <Button size="sm" icon={<Plus size={13} />} onClick={() => setAdding(true)}>{t('imgbed.album.add_files')}</Button>
                <Button size="sm" icon={<Link2 size={13} />} onClick={() => setShareTarget({ kind: 'album', id: selected.id, name: selected.name })}>{t('imgbed.share.title')}</Button>
                <IconButton size="sm" label={t('imgbed.album.edit')} onClick={() => setEditor({ album: selected })}><Pencil size={14} /></IconButton>
                <IconButton size="sm" label={t('imgbed.album.delete')} variant="danger" onClick={() => void deleteSelected()}><Trash2 size={14} /></IconButton>
                <IconButton size="sm" label={t('imgbed.common.close')} onClick={() => { setSelected(null); setFiles([]) }}><X size={14} /></IconButton>
              </div>
            </div>
            {detailLoading ? <LoadingBlock label={t('imgbed.common.loading')} /> : !files.length ? (
              <Empty art="search" title={t('imgbed.album.files_empty')} action={<Button icon={<Plus size={13} />} onClick={() => setAdding(true)}>{t('imgbed.album.add_files')}</Button>} />
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                {files.map((file) => (
                  <div key={file.id} className="group relative overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                    <a href={`/imgbed/file/${filePath(file.id)}?from=admin&v=${file.updatedAt}`} target="_blank" rel="noreferrer" className="block focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
                      <div className="flex aspect-[4/3] items-center justify-center bg-[var(--bg-inset)]">
                        {file.fileType.startsWith('image/') && file.fileType !== 'image/svg+xml'
                          ? <img src={`/imgbed/file/${filePath(file.id)}?from=admin&v=${file.updatedAt}&width=480&height=360&fit=cover&fallback=original`} alt="" loading="lazy" className="size-full object-cover" />
                          : <Images size={24} className="text-[var(--text-quaternary)]" />}
                      </div>
                      <span className="block truncate px-2 py-1.5 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">{file.fileName}</span>
                    </a>
                    <IconButton size="xs" label={t('imgbed.album.remove_file')} className="absolute right-1 top-1 bg-[var(--bg-overlay)]/90" onClick={() => void removeFile(file)}><X size={12} /></IconButton>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </Modal>

      <AddAlbumFiles album={selected} open={adding} onClose={() => setAdding(false)} onAdded={async (_ids, added) => {
        setAdding(false)
        if (!selected) return
        const detail = await imgbedGetAlbum(selected.id)
        setSelected(detail.album)
        setFiles(detail.files)
        await load()
        if (added) toast({ title: t('imgbed.album.files_added', { count: added }), tone: 'success' })
      }} />
      <ShareDialog target={shareTarget} open={Boolean(shareTarget)} onClose={() => setShareTarget(null)} onChanged={() => void load()} />
    </div>
  )
}

function AlbumEditor({ editor, onClose, onSaved }: { editor: { album: ImgbedAlbum | null } | null; onClose: () => void; onSaved: (album: ImgbedAlbum) => Promise<void> }): ReactElement {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    setName(editor?.album?.name ?? '')
    setDescription(editor?.album?.description ?? '')
    setError('')
  }, [editor])
  if (!editor) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!name.trim()) { setError(t('imgbed.error.required')); return }
    setBusy(true)
    setError('')
    try {
      const album = editor.album
        ? await imgbedUpdateAlbum(editor.album.id, { name: name.trim(), description })
        : await imgbedCreateAlbum(name.trim(), description)
      await onSaved(album)
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) }
    finally { setBusy(false) }
  }
  return (
    <Modal open onClose={onClose} title={t(editor.album ? 'imgbed.album.edit' : 'imgbed.album.create')}>
      <form className="space-y-3" onSubmit={(event) => void save(event)}>
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
        <label className="block space-y-1">
          <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('imgbed.settings.name')}</span>
          <Input data-autofocus required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="block space-y-1">
          <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('imgbed.album.description')}</span>
          <Textarea maxLength={500} rows={4} value={description} onChange={(event) => setDescription(event.target.value)} />
        </label>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('imgbed.common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={busy}>{t('imgbed.library.save')}</Button>
        </div>
      </form>
    </Modal>
  )
}

function AddAlbumFiles({ album, open, onClose, onAdded }: { album: ImgbedAlbum | null; open: boolean; onClose: () => void; onAdded: (ids: string[], added: number) => Promise<void> }): ReactElement {
  const toast = useUi((state) => state.toast)
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [files, setFiles] = useState<ImgbedFile[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    setSearchInput('')
    setSearch('')
    setSelected(new Set())
    setError('')
  }, [open])
  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [open, searchInput])
  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    imgbedList({ search, count: 50, recursive: true, skipDirectories: true })
      .then((result) => { if (active) setFiles(result.files) })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [open, search])
  if (!album) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const toggle = (id: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const add = async (): Promise<void> => {
    if (!selected.size) return
    setBusy(true)
    setError('')
    try {
      const ids = [...selected]
      const added = await imgbedAddAlbumFiles(album.id, ids)
      await onAdded(ids, added)
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : t('imgbed.common.error')
      setError(message)
      toast({ title: message, tone: 'danger' })
    } finally { setBusy(false) }
  }
  return (
    <Modal open={open} onClose={onClose} title={t('imgbed.album.add_files')} width={720} footer={
      <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('imgbed.common.cancel')}</Button><Button variant="primary" loading={busy} disabled={!selected.size} onClick={() => void add()}>{t('imgbed.album.add_selected', { count: selected.size })}</Button></div>
    }>
      <div className="space-y-3">
        <Input leading={<Search size={13} />} value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder={t('imgbed.library.search')} />
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
        {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : !files.length ? <Empty art="search" title={t('imgbed.library.empty')} /> : (
          <div className="max-h-[50vh] space-y-1 overflow-auto">
            {files.map((file) => (
              <div key={file.id} className="flex items-center gap-2 rounded-[var(--r-sm)] px-2 py-2 hover:bg-[var(--bg-hover)]">
                <Checkbox checked={selected.has(file.id)} onChange={() => toggle(file.id)} ariaLabel={file.id} />
                <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-secondary)]">{file.id}</span>
                <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{file.fileType}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
