/** Image bed library file details and status pill components. */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react'
import { Copy, Download, FileText, Image, Images, Link2, Maximize2, Pin, QrCode, ScanLine, Star, X } from 'lucide-react'
import type { ImgbedFile } from '@shared/imgbed/model'
import { absoluteImgbedUrl, fileBaseUrl, imgbedChannelDisplayName, imgbedChannelLabel, linkFor, type ImgbedTagColor } from '@shared/imgbed/model'
import { Button, IconButton } from '../../../components/primitives'
import { TooltipIconButton } from '../../../components/tooltip-icon-button'
import { Input, Select } from '../../../components/form'
import { Modal, confirm, prompt } from '../../../components/overlay'
import { copyText } from '../../../lib/clipboard'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { imgbedApi, imgbedDelete, imgbedFileLinks, imgbedRename, imgbedSetTags } from '../api'
import { cn } from '../../../lib/cn'
import { TagCapsule } from './tag-capsule'
import { LINK_LABEL, accessLabel, fileUrl, formatBytes, libraryText } from './library-page-support'
import type { LibraryFile } from './library-page-support'
export function FileDetail({ file, onClose, onChanged, busyFlags, tagColors, onToggleFlag, onAccess, onShare, onAlbum, onCover, onGallery, onQr, urlPrefix = '' }: {
  file: ImgbedFile | null
  urlPrefix?: string
  onClose: () => void
  onChanged: (close?: boolean) => void
  busyFlags: Set<string>
  tagColors: Record<string, ImgbedTagColor>
  onToggleFlag: (file: ImgbedFile, key: 'favorite' | 'pinned') => void
  onAccess: (file: ImgbedFile, listType: ImgbedFile['listType']) => void
  onShare: (file: ImgbedFile) => void
  onAlbum: (file: LibraryFile) => void
  onCover: (file: LibraryFile) => void
  onGallery: (file: LibraryFile) => void
  onQr: (file: LibraryFile) => void
}): ReactElement {
  const toast = useUi((state) => state.toast)
  const [busy, setBusy] = useState(false)
  const [aiEnabled, setAiEnabled] = useState(false)
  const [aiTags, setAiTags] = useState<string[] | null>(null)
  const [moreLinks, setMoreLinks] = useState<{ kind: string; value: string }[] | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [previewMode, setPreviewMode] = useState<'fit' | 'original'>('fit')
  const [fullscreen, setFullscreen] = useState(false)
  const [tagInput, setTagInput] = useState('')
  useEffect(() => {
    setPreviewMode('fit')
    setFullscreen(false)
    setTagInput('')
  }, [file?.id])
  useEffect(() => {
    if (!file) return
    imgbedApi<{ enabled: boolean }>('/api/imgbed/ai/tags').then((result) => setAiEnabled(result.enabled)).catch((error: unknown) => {
      console.warn('[inkstone] Image bed AI tag status could not be loaded', error)
      setAiEnabled(false)
    })
  }, [file?.id])
  if (!file) return <Modal open={false} onClose={onClose} title="">{null}</Modal>
  const libraryFile = file as LibraryFile
  const url = fileUrl(file)
  const adminUrl = fileUrl(file, true)
  const publicCopyUrl = linkFor(file, 'originUrl', fileBaseUrl(urlPrefix, location.origin))
  const channelLabel = imgbedChannelLabel(file.channel)
  const channelDisplay = imgbedChannelDisplayName(file.channelName)
  const channelValue = channelDisplay === channelLabel ? channelDisplay : `${channelDisplay} (${channelLabel})`
  const image = file.fileType.startsWith('image/') && file.fileType !== 'image/svg+xml'
  const copy = async (value: string): Promise<void> => {
    try {
      const ok = await copyText(value)
      toast({ title: ok ? t('imgbed.upload.copied') : t('imgbed.common.error'), tone: ok ? 'success' : 'danger' })
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const copyImage = async (): Promise<void> => {
    try {
      const response = await fetch(adminUrl)
      if (!response.ok) throw new Error(t('imgbed.common.error'))
      const blob = await response.blob()
      if (!blob.type.startsWith('image/')) throw new Error(t('imgbed.common.error'))
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
      toast({ title: t('common.copied'), tone: 'success' })
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const rename = async (): Promise<void> => {
    const next = await prompt({ title: t('imgbed.library.rename'), description: t('imgbed.library.rename_prompt'), defaultValue: file.id })
    if (!next) return
    setBusy(true)
    try { await imgbedRename(file.id, next); toast({ title: t('imgbed.library.saved'), tone: 'success' }); onChanged(true) }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setBusy(false) }
  }
  const saveTags = async (tags: string[], action: 'set' | 'add' | 'remove'): Promise<void> => {
    setBusy(true)
    try {
      await imgbedSetTags(file.id, tags, action)
      setTagInput('')
      toast({ title: t('imgbed.library.saved'), tone: 'success' })
      onChanged()
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setBusy(false) }
  }
  const addTags = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const tags = tagInput.split(',').map((tag) => tag.trim()).filter(Boolean)
    if (tags.length) await saveTags(tags, 'add')
  }
  const remove = async (): Promise<void> => {
    if (!(await confirm({ title: t('imgbed.library.confirm_delete'), tone: 'danger', confirmLabel: t('imgbed.library.delete') }))) return
    setBusy(true)
    try { await imgbedDelete(file.id); onChanged(true) }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setBusy(false) }
  }
  const generateAi = async (): Promise<void> => {
    setAiBusy(true)
    setAiTags(null)
    try {
      const response = await fetch(adminUrl)
      if (!response.ok) throw new Error(t('imgbed.common.error'))
      const bitmap = await createImageBitmap(await response.blob())
      const scale = Math.min(1, 512 / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      bitmap.close()
      let blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
      if (blob && blob.size > 256 * 1024) blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.55))
      if (!blob) throw new Error(t('imgbed.common.error'))
      const form = new FormData()
      form.append('items', JSON.stringify([{ fileId: file.id }]))
      form.append('image0', new File([blob], 'preview.jpg', { type: 'image/jpeg' }))
      const result = await imgbedApi<{ results: { tags?: string[]; error?: string }[] }>('/api/imgbed/ai/tags', { method: 'POST', formData: form })
      const tags = result.results[0]?.tags ?? []
      if (!tags.length) { toast({ title: result.results[0]?.error ?? t('imgbed.ai.empty'), tone: 'warning' }); return }
      setAiTags(tags)
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setAiBusy(false) }
  }
  const applyAi = async (): Promise<void> => {
    if (!aiTags?.length) return
    setAiBusy(true)
    try { await imgbedSetTags(file.id, aiTags, 'add'); toast({ title: t('imgbed.library.saved'), tone: 'success' }); onChanged() }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setAiBusy(false) }
  }
  return (
    <Modal open onClose={onClose} title={file.fileName} width={760} variant={fullscreen ? 'fullscreen' : 'dialog'} footer={
      <div className="flex flex-wrap items-center justify-end gap-2">
        <IconButton label={t((file.favorite ? 'imgbed.library.unfavorite' : 'imgbed.library.favorite'))} active={file.favorite} disabled={busyFlags.has(`${file.id}:favorite`)} onClick={() => onToggleFlag(file, 'favorite')}><Star size={14} /></IconButton>
        <IconButton label={t((file.pinned ? 'imgbed.library.unpin' : 'imgbed.library.pinned'))} active={file.pinned} disabled={busyFlags.has(`${file.id}:pinned`)} onClick={() => onToggleFlag(file, 'pinned')}><Pin size={14} /></IconButton>
        {aiEnabled && <Button size="sm" variant="secondary" loading={aiBusy} onClick={() => void (aiTags ? applyAi() : generateAi())}>{aiTags ? t('imgbed.ai.apply') : t('imgbed.ai.generate')}</Button>}
        <Button size="sm" variant="secondary" icon={<Images size={12} />} onClick={() => onAlbum(file)}>{libraryText('add_album')}</Button>
        <Button size="sm" variant="secondary" icon={<Image size={12} />} disabled={busyFlags.has(`${file.id}:cover`)} onClick={() => onCover(file)}>{libraryText('cover')}</Button>
        <Button size="sm" variant="secondary" icon={<QrCode size={12} />} onClick={() => onQr(file)}>{libraryText('qr')}</Button>
        <Button size="sm" variant="secondary" icon={<Link2 size={12} />} onClick={() => onShare(file)}>{t('imgbed.share.title')}</Button>
        <Button size="sm" variant="secondary" onClick={() => void rename()}>{t('imgbed.library.rename')}</Button>
        <Button size="sm" variant="danger" loading={busy} onClick={() => void remove()}>{t('imgbed.library.delete')}</Button>
      </div>
    }>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5" aria-label={libraryText('status')}>
          <StatusCapsule icon={<Star size={12} />} label={t('imgbed.library.favorite')} active={file.favorite} onClick={() => onToggleFlag(file, 'favorite')} />
          <StatusCapsule icon={<Pin size={12} />} label={t('imgbed.library.pinned')} active={file.pinned} onClick={() => onToggleFlag(file, 'pinned')} />
          {libraryFile.shareStatus ? <StatusCapsule icon={<Link2 size={12} />} label={`${t('imgbed.share.title')} · ${libraryFile.shareStatus.activeCount}`} active={libraryFile.shareStatus.activeCount > 0} onClick={() => onShare(file)} /> : null}
          {libraryFile.publicGalleryStatus ? <StatusCapsule icon={<Images size={12} />} label={libraryText(libraryFile.publicGalleryStatus.visible ? 'gallery_visible' : 'gallery_hidden')} active={libraryFile.publicGalleryStatus.visible} onClick={() => onGallery(file)} /> : null}
          {libraryFile.albumCount !== undefined ? <StatusCapsule icon={<Images size={12} />} label={`${libraryText('albums')} · ${libraryFile.albumCount}`} active={libraryFile.albumCount > 0} onClick={() => onAlbum(file)} /> : null}
        </div>
        <div className="grid gap-3 md:grid-cols-[1fr_280px]">
          <div className="min-w-0 space-y-2">
            <div className={cn('relative flex min-h-[180px] overflow-auto rounded-[var(--r-md)] bg-[var(--bg-inset)]', previewMode === 'fit' ? 'items-center justify-center' : 'items-start justify-start')}>
              {image ? <>
                <img src={adminUrl} alt={file.fileName} className={previewMode === 'fit' ? 'max-h-[420px] max-w-full object-contain' : 'max-w-none'} />
                <div className="sticky right-2 top-2 ml-auto flex shrink-0 gap-1 self-start">
                  <Button size="sm" variant="secondary" icon={<ScanLine size={12} />} onClick={() => setPreviewMode('fit')}>{libraryText('fit')}</Button>
                  <Button size="sm" variant="secondary" icon={<Image size={12} />} onClick={() => setPreviewMode('original')}>{libraryText('original')}</Button>
                  <IconButton size="sm" label={libraryText(fullscreen ? 'exit_fullscreen' : 'fullscreen')} onClick={() => setFullscreen((current) => !current)}>{fullscreen ? <X size={14} /> : <Maximize2 size={14} />}</IconButton>
                </div>
              </> : file.fileType.startsWith('video/') ? <video src={adminUrl} controls className="max-h-[420px] max-w-full" /> : file.fileType.startsWith('audio/') ? <audio src={adminUrl} controls /> : <FileText size={36} className="text-[var(--text-quaternary)]" />}
            </div>
            {image ? <Button size="sm" variant="secondary" icon={<Copy size={12} />} onClick={() => void copyImage()}>{libraryText('copy_image')}</Button> : null}
            <section aria-label={t('imgbed.library.tags')} className="space-y-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
              <div className="flex flex-wrap gap-1.5">
                {file.tags.map((tag) => <span key={tag} className="inline-flex items-center gap-1"><TagCapsule tag={tag} color={tagColors[tag]} /><IconButton size="xs" label={libraryText('remove_tag').replace('{tag}', tag)} disabled={busy} onClick={() => void saveTags([tag], 'remove')}><X size={11} /></IconButton></span>)}
                {!file.tags.length ? <span className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">—</span> : null}
              </div>
              <form className="flex gap-2" onSubmit={(event) => void addTags(event)}>
                <label className="min-w-0 flex-1"><span className="sr-only">{libraryText('add_tag')}</span><Input value={tagInput} onChange={(event) => setTagInput(event.target.value)} placeholder={libraryText('add_tag')} /></label>
                <Button type="submit" size="sm" loading={busy} disabled={!tagInput.trim()}>{libraryText('add')}</Button>
              </form>
            </section>
          </div>
        <dl className="space-y-1.5 text-[length:var(--text-11-5)]">
          <Row label={t('imgbed.library.channel')} value={channelValue} />
          <Row label={t('imgbed.library.size')} value={formatBytes(file.sizeBytes)} />
          <Row label={t('imgbed.library.views')} value={file.viewCount.toLocaleString()} />
          <Row label={t('imgbed.library.bandwidth')} value={formatBytes(file.bandwidthBytes)} />
          <Row label={t('imgbed.library.access')} value={accessLabel(file.listType)} />
          <Row label={t('imgbed.library.created')} value={new Date(file.createdAt).toLocaleString()} />
          {file.width && file.height ? <Row label={t('imgbed.library.dimensions')} value={`${file.width} × ${file.height}`} /> : null}
          {file.sha256 ? <Row label={t('imgbed.library.sha256')} value={file.sha256} /> : null}
          <Row label={libraryText('object_path')} value={file.objectKey || file.id} />
          {libraryFile.albumCount !== undefined ? <Row label={libraryText('albums')} value={String(libraryFile.albumCount)} /> : null}
          {aiTags && <Row label={t('imgbed.ai.title')} value={aiTags.join(', ')} />}
          <div className="space-y-1 pt-2">
            <label className="block text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{libraryText('access_status')}
              <Select value={file.listType} onChange={(event) => onAccess(file, event.target.value as ImgbedFile['listType'])} aria-label={libraryText('access_status')}>
                <option value="None">{t('imgbed.library.normal')}</option>
                <option value="White">{t('imgbed.library.white')}</option>
                <option value="Block">{t('imgbed.library.blocked')}</option>
              </Select>
            </label>
            <Button size="sm" variant="secondary" icon={<Images size={12} />} disabled={busyFlags.has(`${file.id}:gallery`)} onClick={() => onGallery(file)}>{libraryText(libraryFile.galleryPublished ? 'gallery_remove' : 'gallery_publish')}</Button>
          </div>
          <div className="flex flex-wrap gap-1 pt-2">
            <Button size="sm" variant="secondary" icon={<Copy size={12} />} onClick={() => void copy(publicCopyUrl)}>{t('imgbed.upload.copy')}</Button>
            <Button size="sm" variant="secondary" onClick={() => {
              if (moreLinks) { setMoreLinks(null); return }
              imgbedFileLinks(file.id).then(setMoreLinks).catch((reason: Error) => toast({ title: reason.message, tone: 'danger' }))
            }}>{t('imgbed.library.more_links')}</Button>
            <a href={`${adminUrl}&download=1`} className="inline-flex min-h-8 items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-default)] px-2 text-[length:var(--text-11-5)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"><Download size={12} />{t('imgbed.library.download')}</a>
          </div>
          {moreLinks && <ul className="space-y-1 pt-1">{moreLinks.map((link) => {
            const value = absoluteImgbedUrl(link.value, urlPrefix, location.origin)
            return <li key={link.kind} className="flex items-center gap-1"><span className="w-24 shrink-0 text-[var(--text-quaternary)]">{t(LINK_LABEL[link.kind] ?? 'imgbed.public.other')}</span><code className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-10-5)] text-[var(--text-secondary)]">{value}</code><IconButton label={t('imgbed.upload.copy')} onClick={() => void copy(value)}><Copy size={12} /></IconButton></li>
          })}</ul>}
        </dl>
        </div>
      </div>
    </Modal>
  )
}

export function StatusCapsule({ icon, label, active, onClick }: { icon: ReactElement; label: string; active: boolean; onClick: () => void }): ReactElement {
  return <TooltipIconButton size="sm" label={label} active={active} onClick={onClick}>{icon}</TooltipIconButton>
}

function Row({ label, value }: { label: string; value: string }): ReactElement {
  return <div className="flex gap-2"><dt className="w-20 shrink-0 text-[var(--text-quaternary)]">{label}</dt><dd className="min-w-0 break-all text-[var(--text-secondary)]">{value}</dd></div>
}
