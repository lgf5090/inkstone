/** Image bed library dialogs for filters, albums, tags, QR codes, and row components. */
import { useEffect, useState, type ReactElement } from 'react'
import { Copy, X } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { IMGBED_TAG_COLOR_PALETTE, type ImgbedTagColor } from '@shared/imgbed/model'
import { Button, Badge } from '../../../components/primitives'
import { Input, Select, SettingRow, Switch } from '../../../components/form'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Modal } from '../../../components/overlay'
import { copyText } from '../../../lib/clipboard'
import { QR_BG_COLOR, QR_FG_COLOR } from '../../../lib/qr-export'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { imgbedAddAlbumFiles, imgbedClearTagColor, imgbedCreateShare, imgbedListAlbums, imgbedListShares, imgbedSetAlbumCover, imgbedSetTagColor, type ImgbedAlbum } from '../api'
import { TagCapsule } from './tag-capsule'
import { libraryText } from './library-page-support'
import type { LibraryFile, SmartFilters } from './library-page-support'
export function SmartFiltersDialog({ open, draft, albums, loading, error, onChange, onClose, onApply }: {
  open: boolean
  draft: SmartFilters
  albums: ImgbedAlbum[]
  loading: boolean
  error: string
  onChange: (value: SmartFilters) => void
  onClose: () => void
  onApply: () => void
}): ReactElement {
  return <Modal open={open} onClose={onClose} title={t('imgbed.library.smart_filters')} width={520} footer={
    <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('imgbed.common.cancel')}</Button><Button variant="primary" onClick={onApply}>{t('imgbed.library.apply_filters')}</Button></div>
  }>
    <div className="space-y-3">
      <SettingRow title={t('imgbed.library.shared_only')} description={t('imgbed.library.shared_only_hint')}>
        <Switch checked={draft.shared} onChange={(shared) => onChange({ ...draft, shared })} label={t('imgbed.library.shared_only')} />
      </SettingRow>
      <SettingRow title={t('imgbed.library.published_filter')} description={t('imgbed.library.gallery_hint')}>
        <Select value={draft.published} onChange={(event) => onChange({ ...draft, published: event.target.value as SmartFilters['published'] })} aria-label={t('imgbed.library.published_filter')} className="w-[150px]">
          <option value="any">{t('imgbed.library.published_any')}</option>
          <option value="yes">{t('imgbed.library.published_only')}</option>
          <option value="no">{t('imgbed.library.unpublished_only')}</option>
        </Select>
      </SettingRow>
      <SettingRow title={t('imgbed.library.untagged_only')}>
        <Switch checked={draft.untagged} onChange={(untagged) => onChange({ ...draft, untagged })} label={t('imgbed.library.untagged_only')} />
      </SettingRow>
      <SettingRow title={t('imgbed.library.duplicate_only')} description={t('imgbed.library.duplicate_only_hint')}>
        <Switch checked={draft.duplicate} onChange={(duplicate) => onChange({ ...draft, duplicate })} label={t('imgbed.library.duplicate_only')} />
      </SettingRow>
      <label className="block space-y-1">
        <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('imgbed.library.min_size')}</span>
        <Input type="number" min={0} step={0.1} value={draft.minSizeMB} onChange={(event) => onChange({ ...draft, minSizeMB: event.target.value })} placeholder={t('imgbed.library.min_size_placeholder')} />
      </label>
      <label className="block space-y-1">
        <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('imgbed.library.album_filter')}</span>
        <Select value={draft.albumId} onChange={(event) => onChange({ ...draft, albumId: event.target.value })} disabled={loading}>
          <option value="">{t('imgbed.library.any_album')}</option>
          {albums.map((album) => <option key={album.id} value={album.id}>{album.name}</option>)}
        </Select>
      </label>
      {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : null}
      {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
    </div>
  </Modal>
}

export function BulkAlbumDialog({ open, count, busy, onClose, onPick }: { open: boolean; count: number; busy: boolean; onClose: () => void; onPick: (album: ImgbedAlbum) => void }): ReactElement {
  const [albums, setAlbums] = useState<ImgbedAlbum[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    setError('')
    imgbedListAlbums()
      .then((items) => { if (active) setAlbums(items) })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [open, attempt])
  return (
    <Modal open={open} onClose={onClose} title={libraryText('add_album')} description={t('imgbed.library.bulk_album_hint', { count })} width={480}>
      <div className="space-y-2">
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
        {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : null}
        {!loading && !albums.length && !error ? (
          <Empty art="search" title={libraryText('no_album')} action={<Button size="sm" onClick={onClose}>{t('imgbed.common.close')}</Button>} />
        ) : null}
        {!loading && albums.map((album) => (
          <Button key={album.id} block variant="secondary" loading={busy} disabled={busy} className="justify-between" onClick={() => onPick(album)}>
            <span className="truncate">{album.name}</span>
            <span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{t('imgbed.album.file_count', { count: album.fileCount })}</span>
          </Button>
        ))}
        {!loading && error ? (
          <Button size="sm" onClick={() => setAttempt((current) => current + 1)}>{t('imgbed.common.retry')}</Button>
        ) : null}
      </div>
    </Modal>
  )
}

export function TagColorDialog({ open, tags, colors, onClose, onSaved }: { open: boolean; tags: readonly string[]; colors: Record<string, ImgbedTagColor>; onClose: () => void; onSaved: (name: string, color: ImgbedTagColor | null) => void }): ReactElement {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  useEffect(() => { if (open) setError('') }, [open])
  if (!open) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const save = async (name: string, color: ImgbedTagColor | null): Promise<void> => {
    setBusy(name)
    setError('')
    try {
      if (color) await imgbedSetTagColor(name, color)
      else await imgbedClearTagColor(name)
      onSaved(name, color)
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) }
    finally { setBusy('') }
  }
  return (
    <Modal open onClose={onClose} title={t('imgbed.library.tag_colors')} width={520}>
      <div className="space-y-3">
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('imgbed.library.tag_colors_hint')}</p>
        {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
        {!tags.length ? <Empty art="search" title={t('imgbed.library.tags_empty')} /> : (
          <div className="max-h-[50vh] space-y-2 overflow-auto">
            {tags.map((tag) => (
              <div key={tag} className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-2">
                <TagCapsule tag={tag} color={colors[tag]} />
                <Select value={colors[tag] ?? ''} disabled={busy === tag} aria-label={t('imgbed.library.tag_color', { tag })} onChange={(event) => void save(tag, event.target.value ? event.target.value as ImgbedTagColor : null)}>
                  <option value="">{t('imgbed.library.tag_color_auto')}</option>
                  {IMGBED_TAG_COLOR_PALETTE.map((color) => <option key={color} value={color}>{color}</option>)}
                </Select>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}

export function AlbumFileDialog({ mode, file, onClose, onAdded }: { mode: 'add' | 'cover'; file: LibraryFile | null; onClose: () => void; onAdded: () => void }): ReactElement {
  const toast = useUi((state) => state.toast)
  const [albums, setAlbums] = useState<ImgbedAlbum[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [busyAlbum, setBusyAlbum] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!file) return
    let active = true
    setLoading(true)
    setError('')
    setBusy(false)
    setBusyAlbum('')
    imgbedListAlbums()
      .then((items) => { if (active) setAlbums(items) })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [file, attempt, mode])
  if (!file) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const add = async (album: ImgbedAlbum): Promise<void> => {
    setBusy(true)
    setBusyAlbum(album.id)
    setError('')
    try {
      if (mode === 'cover') {
        await imgbedSetAlbumCover(album.id, file.id)
        toast({ title: t('imgbed.library.saved'), tone: 'success' })
      } else {
        const added = await imgbedAddAlbumFiles(album.id, [file.id])
        toast({ title: t('imgbed.album.files_added', { count: added }), tone: 'success' })
      }
      onAdded()
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : t('imgbed.common.error')
      setError(message)
      toast({ title: message, tone: 'danger' })
    } finally { setBusy(false); setBusyAlbum('') }
  }
  return <Modal open onClose={onClose} title={libraryText(mode === 'cover' ? 'cover' : 'add_album')} description={file.fileName} width={480}>
    <div className="space-y-2">
      {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
      {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : !albums.length && !error ? <Empty art="search" title={libraryText('no_album')} action={<Button size="sm" onClick={onClose}>{t('imgbed.common.close')}</Button>} /> : null}
      {!loading && albums.map((album) => <Button key={album.id} block variant="secondary" loading={busyAlbum === album.id} disabled={busy} className="justify-between" onClick={() => void add(album)}><span className="truncate">{album.name}</span><span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{t('imgbed.album.file_count', { count: album.fileCount })}</span></Button>)}
      {!loading && error ? (<Button size="sm" onClick={() => setAttempt((current) => current + 1)}>{t('imgbed.common.retry')}</Button>) : null}
    </div>
  </Modal>
}

export function GalleryStatusDialog({ file, busy, onClose, onPublish }: { file: LibraryFile | null; busy: boolean; onClose: () => void; onPublish: (file: LibraryFile) => Promise<void> }): ReactElement {
  if (!file) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const status = file.publicGalleryStatus
  const published = file.galleryPublished === true
  return <Modal open onClose={onClose} title={t('imgbed.public.title')} description={file.fileName} width={440}>
    <div className="space-y-3">
      {status ? <Badge tone={status.visible ? 'success' : 'neutral'}>{libraryText(status.visible ? 'gallery_visible' : 'gallery_hidden')}</Badge> : null}
      <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{status?.reason || libraryText('gallery_hint')}</p>
      <Button variant="secondary" loading={busy} onClick={() => void onPublish(file)}>{libraryText(published ? 'gallery_remove' : 'gallery_publish')}</Button>
    </div>
  </Modal>
}

export function FileQrDialog({ file, onClose, onCreated }: { file: LibraryFile | null; onClose: () => void; onCreated: () => void }): ReactElement {
  const toast = useUi((state) => state.toast)
  const [url, setUrl] = useState('')
  const [activeCount, setActiveCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    setUrl(file?.shareStatus?.url ?? '')
    setError('')
    setBusy(false)
    if (!file) return
    let active = true
    setLoading(true)
    imgbedListShares(file.id)
      .then((shares) => { if (active) setActiveCount(shares.filter((share) => !share.revokedAt && (!share.expiresAt || share.expiresAt > Date.now())).length) })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [file])
  if (!file) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const create = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const result = await imgbedCreateShare(file.id, '', null)
      setUrl(`${location.origin}${result.url}`)
      setActiveCount((current) => current + 1)
      toast({ title: t('imgbed.share.created'), tone: 'success' })
      onCreated()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('imgbed.common.error'))
    } finally { setBusy(false) }
  }
  return <Modal open onClose={onClose} title={libraryText('qr')} description={file.fileName} width={440}>
    <div className="space-y-3">
      {error ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p> : null}
      {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : null}
      {!loading && !url ? <>
        <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{libraryText('qr_hint')}</p>
        <p className="text-[length:var(--text-11-5)] text-[var(--text-secondary)]">{t('imgbed.share.active')} · {activeCount}</p>
        <Button variant="primary" loading={busy} onClick={() => void create()}>{libraryText('create_qr')}</Button>
      </> : null}
      {url ? <div className="space-y-2 text-center">
        <p role="status" className="text-[length:var(--text-12)] text-[var(--success)]">{libraryText('qr_ready')}</p>
        <div className="inline-block rounded-[var(--r-md)] border border-[var(--border-default)] p-3"><QRCodeSVG value={new URL(url, location.origin).href} size={200} level="M" marginSize={1} bgColor={QR_BG_COLOR} fgColor={QR_FG_COLOR} title={t('attachments.qr_code_title')} /></div>
        <p className="break-all text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{url}</p>
        <Button size="sm" variant="secondary" icon={<Copy size={12} />} onClick={() => void copyText(url).then((ok) => toast({ title: ok ? t('imgbed.upload.copied') : t('imgbed.common.error'), tone: ok ? 'success' : 'danger' }))}>{t('imgbed.upload.copy')}</Button>
      </div> : null}
    </div>
  </Modal>
}

export function FilterChip({ label, onClear }: { label: string; onClear: () => void }): ReactElement {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[length:var(--text-10-5)] text-[var(--accent-on-soft)]">
      {label}
      <button type="button" aria-label={t('imgbed.library.clear_named', { name: label })} onClick={onClear} className="rounded-full p-0.5 hover:bg-[var(--bg-hover)]"><X size={10} /></button>
    </span>
  )
}
