import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { FolderPlus, Images, Link2, Pencil, Plus, Search, Trash2, X, ArrowUp, ArrowDown, ImagePlus, Ticket, Copy } from 'lucide-react'
import type { ImgbedFile } from '@shared/imgbed/model'
import { Button, IconButton } from '../../../components/primitives'
import { Checkbox, Input, Select, Textarea } from '../../../components/form'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Modal, confirm } from '../../../components/overlay'
import { DatePicker } from '../../../components/date-picker'
import { copyText } from '../../../lib/clipboard'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import {
  imgbedAddAlbumFiles,
  imgbedApi,
  imgbedCreateAlbum,
  imgbedDeleteAlbum,
  imgbedGetAlbum,
  imgbedList,
  imgbedListAlbums,
  imgbedListGuestClaims,
  imgbedOrderAlbumFiles,
  imgbedRemoveAlbumFiles,
  imgbedSetAlbumCover,
  imgbedUpdateAlbum,
  imgbedCreateGuestClaim,
  imgbedRevokeGuestClaim,
  type ImgbedAlbum,
  type ImgbedGuestClaim,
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
  const [claimsOpen, setClaimsOpen] = useState(false)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [savingOrder, setSavingOrder] = useState(false)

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
      setSelected((current) => current ? { ...current, fileCount: Math.max(0, current.fileCount - 1), coverFileId: current.coverFileId === file.id ? null : current.coverFileId } : current)
    } catch (reason) { toast({ title: reason instanceof Error ? reason.message : t('imgbed.common.error'), tone: 'danger' }) }
  }

  const saveOrder = async (ordered: ImgbedFile[]): Promise<void> => {
    if (!selected || savingOrder) return
    const previous = files
    const previousAlbum = selected
    setSavingOrder(true)
    setFiles(ordered)
    try {
      const detail = await imgbedOrderAlbumFiles(selected.id, ordered.map((file) => file.id))
      setSelected(detail.album)
      setFiles(detail.files)
      await load()
    } catch (reason) {
      setFiles(previous)
      setSelected(previousAlbum)
      toast({ title: reason instanceof Error ? reason.message : t('imgbed.common.error'), tone: 'danger' })
    } finally { setSavingOrder(false) }
  }

  const moveFile = (file: ImgbedFile, offset: number): void => {
    const from = files.findIndex((item) => item.id === file.id)
    const to = from + offset
    if (from < 0 || to < 0 || to >= files.length) return
    const ordered = [...files]
    const [moved] = ordered.splice(from, 1)
    ordered.splice(to, 0, moved!)
    void saveOrder(ordered)
  }

  const chooseCover = async (file: ImgbedFile): Promise<void> => {
    if (!selected || selected.coverFileId === file.id) return
    const previous = selected.coverFileId
    setSelected({ ...selected, coverFileId: file.id })
    try {
      const album = await imgbedSetAlbumCover(selected.id, file.id)
      setSelected(album)
      await load()
    } catch (reason) {
      setSelected({ ...selected, coverFileId: previous })
      toast({ title: reason instanceof Error ? reason.message : t('imgbed.common.error'), tone: 'danger' })
    }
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
                {album.coverFileId ? <img src={`/imgbed/file/${filePath(album.coverFileId)}?from=admin&thumbnail=1`} alt="" className="size-9 rounded-[var(--r-md)] object-cover" /> : <span className="flex size-9 items-center justify-center rounded-[var(--r-md)] bg-[var(--accent-soft)] text-[var(--accent-on-soft)]"><Images size={17} /></span>}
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

      <Modal open={Boolean(selected)} onClose={() => { setSelected(null); setFiles([]); setClaimsOpen(false) }} title={selected?.name ?? ''} width={920}>
        {selected ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start gap-3">
              <p className="min-w-0 flex-1 whitespace-pre-wrap text-[length:var(--text-12)] text-[var(--text-tertiary)]">{selected.description || t('imgbed.album.no_description')}</p>
              <div className="flex flex-wrap gap-1">
                <Button size="sm" icon={<Plus size={13} />} onClick={() => setAdding(true)}>{t('imgbed.album.add_files')}</Button>
                <Button size="sm" icon={<Ticket size={13} />} onClick={() => setClaimsOpen(true)}>{t('imgbed.guest_claim.title')}</Button>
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
                {files.map((file, index) => (
                  <div key={file.id} draggable={!savingOrder} onDragStart={(event) => { setDraggingId(file.id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', file.id) }} onDragEnd={() => setDraggingId(null)} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move' }} onDrop={(event) => {
                    event.preventDefault()
                    const sourceId = draggingId ?? event.dataTransfer.getData('text/plain')
                    setDraggingId(null)
                    const source = files.find((item) => item.id === sourceId)
                    const target = files.findIndex((item) => item.id === file.id)
                    if (!source || source.id === file.id || target < 0) return
                    const ordered = files.filter((item) => item.id !== source.id)
                    ordered.splice(target, 0, source)
                    void saveOrder(ordered)
                  }} className={`group relative overflow-hidden rounded-[var(--r-md)] border bg-[var(--bg-surface)] ${selected.coverFileId === file.id ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)]'} ${draggingId === file.id ? 'opacity-50' : ''}`}>
                    <a href={`/imgbed/file/${filePath(file.id)}?from=admin&v=${file.updatedAt}`} target="_blank" rel="noreferrer" className="block focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
                      <div className="flex aspect-[4/3] items-center justify-center bg-[var(--bg-inset)]">
                        {file.fileType.startsWith('image/') && file.fileType !== 'image/svg+xml'
                          ? <img src={`/imgbed/file/${filePath(file.id)}?from=admin&v=${file.updatedAt}&width=480&height=360&fit=cover&fallback=original`} alt="" loading="lazy" className="size-full object-cover" />
                          : <Images size={24} className="text-[var(--text-quaternary)]" />}
                      </div>
                      <span className="block truncate px-2 py-1.5 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">{file.fileName}</span>
                    </a>
                    <div className="flex items-center justify-between gap-1 border-t border-[var(--border-subtle)] p-1">
                      <Button size="sm" variant={selected.coverFileId === file.id ? 'primary' : 'ghost'} icon={<ImagePlus size={12} />} disabled={savingOrder || selected.coverFileId === file.id} onClick={() => void chooseCover(file)}>{t(selected.coverFileId === file.id ? 'imgbed.album.cover_selected' : 'imgbed.album.set_cover')}</Button>
                      <div className="flex items-center">
                        <IconButton size="xs" label={t('imgbed.album.move_up')} disabled={savingOrder || index === 0} onClick={() => moveFile(file, -1)}><ArrowUp size={12} /></IconButton>
                        <IconButton size="xs" label={t('imgbed.album.move_down')} disabled={savingOrder || index === files.length - 1} onClick={() => moveFile(file, 1)}><ArrowDown size={12} /></IconButton>
                        <IconButton size="xs" label={t('imgbed.album.remove_file')} disabled={savingOrder} onClick={() => void removeFile(file)}><X size={12} /></IconButton>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </Modal>

      <GuestClaimsManager album={selected} open={claimsOpen} onClose={() => setClaimsOpen(false)} />

      <AddAlbumFiles album={selected} existingIds={files.map((file) => file.id)} open={adding} onClose={() => setAdding(false)} onAdded={async (_ids, added) => {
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

function GuestClaimsManager({ album, open, onClose }: { album: ImgbedAlbum | null; open: boolean; onClose: () => void }): ReactElement {
  const toast = useUi((state) => state.toast)
  const [claims, setClaims] = useState<ImgbedGuestClaim[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<{ token: string; url: string } | null>(null)
  const [folder, setFolder] = useState('guest/uploads')
  const [quotaMB, setQuotaMB] = useState('100')
  const [expiresAt, setExpiresAt] = useState('')

  const load = useCallback(async (): Promise<void> => {
    if (!album) return
    setLoading(true)
    setError('')
    try { setClaims(await imgbedListGuestClaims(album.id)) }
    catch (reason) { setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) }
    finally { setLoading(false) }
  }, [album])

  useEffect(() => {
    if (!open) return
    setCreated(null)
    const expiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    expiry.setMinutes(expiry.getMinutes() - expiry.getTimezoneOffset())
    setExpiresAt(expiry.toISOString().slice(0, 16))
    void load()
  }, [open, load])

  if (!album) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const create = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const expiry = new Date(expiresAt).getTime()
    if (!folder.trim() || !Number.isSafeInteger(Number(quotaMB)) || Number(quotaMB) <= 0 || !Number.isFinite(expiry)) {
      setError(t('imgbed.guest_claim.invalid'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await imgbedCreateGuestClaim(album.id, { folder: folder.trim(), quotaMB: Number(quotaMB), expiresAt: expiry })
      setCreated({ token: result.token, url: result.url })
      await load()
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) }
    finally { setBusy(false) }
  }
  const revoke = async (claim: ImgbedGuestClaim): Promise<void> => {
    if (!await confirm({ title: t('imgbed.guest_claim.revoke_confirm'), tone: 'danger', confirmLabel: t('imgbed.guest_claim.revoke') })) return
    setBusy(true)
    setError('')
    try {
      await imgbedRevokeGuestClaim(album.id, claim.tokenPrefix)
      await load()
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) }
    finally { setBusy(false) }
  }
  const copy = async (): Promise<void> => {
    if (!created) return
    const ok = await copyText(`${location.origin}${created.url}`)
    toast({ title: t(ok ? 'imgbed.upload.copied' : 'imgbed.common.error'), tone: ok ? 'success' : 'danger' })
  }
  return (
    <Modal open={open} onClose={onClose} title={t('imgbed.guest_claim.title')} width={720}>
      <div className="space-y-4">
        {created ? (
          <section className="space-y-2 rounded-[var(--r-md)] border border-[var(--accent)] bg-[var(--accent-soft)] p-3" aria-live="polite">
            <p className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('imgbed.guest_claim.once')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Input readOnly value={`${location.origin}${created.url}`} aria-label={t('imgbed.guest_claim.url')} className="min-w-0 flex-1" onFocus={(event) => event.currentTarget.select()} />
              <Button icon={<Copy size={13} />} onClick={() => void copy()}>{t('imgbed.upload.copy')}</Button>
            </div>
          </section>
        ) : null}
        <form className="grid gap-3 sm:grid-cols-3" onSubmit={(event) => void create(event)}>
          <label className="space-y-1 sm:col-span-2">
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('imgbed.guest_claim.folder')}</span>
            <Input required value={folder} maxLength={255} onChange={(event) => setFolder(event.target.value)} />
          </label>
          <label className="space-y-1">
            <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('imgbed.guest_claim.quota')}</span>
            <Input required type="number" min={1} max={1048576} value={quotaMB} onChange={(event) => setQuotaMB(event.target.value)} />
          </label>
          <div className="space-y-1 sm:col-span-2">
            <DatePicker label={t('imgbed.guest_claim.expires')} withTime value={expiresAt} onChange={setExpiresAt} />
          </div>
          <div className="flex items-end"><Button type="submit" variant="primary" icon={<Plus size={13} />} loading={busy}>{t('imgbed.guest_claim.create')}</Button></div>
        </form>
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
        {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : !claims.length ? <Empty art="search" title={t('imgbed.guest_claim.empty')} /> : (
          <div className="space-y-2">
            {claims.map((claim) => (
              <div key={claim.tokenPrefix} className="flex flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-default)] p-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="truncate text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{claim.folder}</p>
                  <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('imgbed.guest_claim.usage', { used: (claim.usedBytes / 1024 / 1024).toFixed(1), quota: (claim.quotaBytes / 1024 / 1024).toFixed(0), files: claim.uploadedFiles })} · {new Date(claim.expiresAt).toLocaleString()}</p>
                </div>
                <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t(`imgbed.guest_claim.status.${claim.status}`)}</span>
                {claim.status === 'active' ? <Button size="sm" variant="danger" loading={busy} onClick={() => void revoke(claim)}>{t('imgbed.guest_claim.revoke')}</Button> : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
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

const ADD_FILES_PAGE_SIZE = 50

interface DirectoryTreeNode {
  path: string
  children?: DirectoryTreeNode[]
}

function flattenDirectoryTree(root: DirectoryTreeNode | null): string[] {
  const paths: string[] = []
  const walk = (node: DirectoryTreeNode): void => {
    for (const child of node.children ?? []) {
      if (child.path) paths.push(child.path)
      walk(child)
    }
  }
  if (root) walk(root)
  return [...new Set(paths)].sort()
}

function AddAlbumFiles({
  album,
  existingIds = [],
  open,
  onClose,
  onAdded,
}: {
  album: ImgbedAlbum | null
  existingIds?: readonly string[]
  open: boolean
  onClose: () => void
  onAdded: (ids: string[], added: number) => Promise<void>
}): ReactElement {
  const toast = useUi((state) => state.toast)
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [dir, setDir] = useState('')
  const [directories, setDirectories] = useState<string[]>([])
  const [files, setFiles] = useState<ImgbedFile[]>([])
  const [start, setStart] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const existingSet = new Set(existingIds)
  useEffect(() => {
    if (!open) return
    setSearchInput('')
    setSearch('')
    setDir('')
    setSelected(new Set())
    setError('')
    let active = true
    imgbedApi<{ tree: DirectoryTreeNode }>('/api/imgbed/directory-tree')
      .then((result) => { if (active) setDirectories(flattenDirectoryTree(result.tree)) })
      .catch((reason: unknown) => {
        console.warn('[inkstone] Image bed directory tree could not be loaded for album picker', reason)
        if (active) setDirectories([])
      })
    return () => { active = false }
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
    setError('')
    imgbedList({ search, dir, count: ADD_FILES_PAGE_SIZE, start: 0, recursive: true, skipDirectories: true })
      .then((result) => {
        if (!active) return
        setFiles(result.files)
        setStart(result.files.length)
        setHasMore(result.files.length === ADD_FILES_PAGE_SIZE)
      })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [open, search, dir])
  if (!album) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const loadMore = async (): Promise<void> => {
    if (loading || loadingMore || !hasMore) return
    setLoadingMore(true)
    setError('')
    try {
      const offset = start
      const result = await imgbedList({ search, dir, count: ADD_FILES_PAGE_SIZE, start: offset, recursive: true, skipDirectories: true })
      setFiles((current) => {
        const seen = new Set(current.map((file) => file.id))
        return [...current, ...result.files.filter((file) => !seen.has(file.id))]
      })
      setStart(offset + result.files.length)
      setHasMore(result.files.length === ADD_FILES_PAGE_SIZE)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('imgbed.common.error'))
    } finally { setLoadingMore(false) }
  }
  const toggle = (id: string): void => {
    if (existingSet.has(id)) return
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const add = async (): Promise<void> => {
    const ids = [...selected].filter((id) => !existingSet.has(id))
    if (!ids.length) return
    setBusy(true)
    setError('')
    try {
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
      <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('imgbed.common.cancel')}</Button><Button variant="primary" loading={busy} disabled={!selected.size} onClick={() => void add()}>{t('imgbed.album.add_selected', { count: [...selected].filter((id) => !existingSet.has(id)).length })}</Button></div>
    }>
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <Input className="min-w-0 flex-1" leading={<Search size={13} />} value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder={t('imgbed.library.search')} />
          <Select aria-label={t('imgbed.upload.folder')} value={dir} onChange={(event) => setDir(event.target.value)} className="w-auto min-w-36">
            <option value="">{t('imgbed.library.all_files')}</option>
            {directories.map((directory) => <option key={directory} value={directory}>{directory}</option>)}
          </Select>
        </div>
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
        {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : !files.length ? <Empty art="search" title={t('imgbed.library.empty')} /> : (
          <div className="max-h-[50vh] space-y-1 overflow-auto">
            {files.map((file) => {
              const already = existingSet.has(file.id)
              const image = file.fileType.startsWith('image/') && file.fileType !== 'image/svg+xml'
              return (
                <div key={file.id} className={`flex items-center gap-2 rounded-[var(--r-sm)] px-2 py-2 hover:bg-[var(--bg-hover)] ${already ? 'opacity-60' : ''}`}>
                  <Checkbox checked={already || selected.has(file.id)} disabled={already} onChange={() => toggle(file.id)} ariaLabel={file.id} />
                  {image
                    ? <img src={`/imgbed/file/${filePath(file.id)}?from=admin&thumbnail=1`} alt="" loading="lazy" className="size-10 shrink-0 rounded-[var(--r-sm)] object-cover" />
                    : <span className="flex size-10 shrink-0 items-center justify-center rounded-[var(--r-sm)] bg-[var(--bg-inset)] text-[var(--text-quaternary)]"><Images size={15} /></span>}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[length:var(--text-12)] text-[var(--text-secondary)]">{file.fileName || file.id}</span>
                    <span className="block truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]" title={file.id}>{file.id}</span>
                  </span>
                  {already ? <span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{t('imgbed.album.already_added')}</span> : null}
                  <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{file.fileType}</span>
                </div>
              )
            })}
            {hasMore && <div className="flex justify-center pt-1"><Button size="sm" variant="secondary" loading={loadingMore} onClick={() => void loadMore()}>{t('imgbed.album.load_more')}</Button></div>}
          </div>
        )}
      </div>
    </Modal>
  )
}
