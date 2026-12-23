import { useEffect, useRef, useState } from 'react'
import { Archive, Download, Plus, Trash2, UploadCloud } from 'lucide-react'
import { downloadZip } from 'client-zip'
import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'
import { Button, IconButton } from '../../../../components/primitives'
import { useUi } from '../../../../store/ui'
import { useIdPhotoStore } from '../store'
import { IdPhotoEngine } from '../engine/id-photo-engine'
import { extensionForExportFormat } from '../engine/export-format'
import {
  ID_PHOTO_IMAGE_ACCEPT,
  ID_PHOTO_MAX_IMAGE_EDGE,
  sanitizeIdPhotoFileName,
  validateIdPhotoFile,
} from '../image-file'
import { specLabel } from '../spec-label'

const MAX_BATCH_ITEMS = 60
const REVOKE_DELAY_MS = 1000

interface BatchItem {
  id: string
  name: string
  file: File
  imgUrl: string
}

let batchSequence = 0

function shortName(fileName: string) {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(0, dot) : fileName
}

function decodeImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('decode failed'))
    img.src = url
  })
}

export function IdPhotoBatchView() {
  const [items, setItems] = useState<BatchItem[]>([])
  const [dragging, setDragging] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const itemsRef = useRef<BatchItem[]>([])
  const processingRef = useRef(false)
  const cancelRef = useRef(false)
  const unmountedRef = useRef(false)

  const getActiveSpec = useIdPhotoStore((s) => s.getActiveSpec)
  const adjustOptions = useIdPhotoStore((s) => s.adjustOptions)
  const exportFormat = useIdPhotoStore((s) => s.exportFormat)
  const targetMaxKb = useIdPhotoStore((s) => s.targetMaxKb)

  const activeSpec = getActiveSpec()

  useEffect(
    () => () => {
      unmountedRef.current = true
      cancelRef.current = true
      itemsRef.current.forEach((item) => URL.revokeObjectURL(item.imgUrl))
    },
    [],
  )

  const addFiles = (files: FileList | File[] | null) => {
    if (!files || processingRef.current) return
    const incoming = Array.from(files)
    const supported = incoming.filter((file) => validateIdPhotoFile(file) === null)
    const rejected = incoming.length - supported.length

    const room = Math.max(0, MAX_BATCH_ITEMS - itemsRef.current.length)
    const taken = supported.slice(0, room)
    const overflow = supported.length - taken.length

    if (taken.length) {
      const added = taken.map((file) => ({
        id: `batch_${Date.now()}_${batchSequence++}`,
        name: sanitizeIdPhotoFileName(shortName(file.name)),
        file,
        imgUrl: URL.createObjectURL(file),
      }))
      const next = [...itemsRef.current, ...added]
      itemsRef.current = next
      setItems(next)
    }

    if (rejected > 0) {
      useUi.getState().toast({
        title: t('tools.id_photo.batch.rejected', { count: rejected }),
        tone: 'danger',
      })
    }
    if (overflow > 0) {
      useUi.getState().toast({
        title: t('tools.id_photo.batch.limit', { max: MAX_BATCH_ITEMS }),
        tone: 'warning',
      })
    }
  }

  const removeItem = (id: string) => {
    if (processingRef.current) return
    const target = itemsRef.current.find((item) => item.id === id)
    if (!target) return
    const next = itemsRef.current.filter((item) => item.id !== id)
    itemsRef.current = next
    setItems(next)
    URL.revokeObjectURL(target.imgUrl)
  }

  const handleCancel = () => {
    cancelRef.current = true
  }

  const handleExportZip = async () => {
    if (items.length === 0 || processingRef.current) return
    processingRef.current = true
    cancelRef.current = false
    const snapshot = itemsRef.current
    // Batches frame each portrait independently; manual crop coordinates belong to the studio photo.
    const batchOptions = {
      ...adjustOptions,
      cropX: undefined,
      cropY: undefined,
      cropWidth: undefined,
      cropHeight: undefined,
      attireOffsetX: 0,
      attireOffsetY: 0,
    }
    const engine = new IdPhotoEngine(activeSpec, batchOptions)
    const used = new Map<string, number>()
    const zipFiles: Array<{ name: string; input: Blob }> = []
    let failed = 0
    let overTarget = 0

    setProgress({ done: 0, total: snapshot.length })
    try {
      for (let index = 0; index < snapshot.length; index++) {
        if (cancelRef.current || unmountedRef.current) break
        const item = snapshot[index]
        try {
          const image = await decodeImage(item.imgUrl)
          if (Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height) > ID_PHOTO_MAX_IMAGE_EDGE) {
            failed++
          } else {
            const blob = await engine.exportBlob(image, exportFormat, targetMaxKb)
            if (targetMaxKb && exportFormat !== 'png' && blob.size > targetMaxKb * 1024) overTarget++
            const base = `${item.name}-${activeSpec.id}`
            const seen = used.get(base) ?? 0
            used.set(base, seen + 1)
            const fileName = seen ? `${base}-${seen + 1}.${extensionForExportFormat(exportFormat)}` : `${base}.${extensionForExportFormat(exportFormat)}`
            zipFiles.push({ name: fileName, input: blob })
          }
        } catch {
          failed++
        }
        if (!cancelRef.current && !unmountedRef.current) {
          setProgress({ done: index + 1, total: snapshot.length })
        }
      }

      if (unmountedRef.current) return
      if (cancelRef.current) {
        useUi.getState().toast({ title: t('tools.id_photo.batch.cancelled'), tone: 'default' })
        return
      }

      if (zipFiles.length === 0) {
        useUi.getState().toast({
          title: t('tools.id_photo.batch.failed', { count: failed }),
          tone: 'danger',
        })
        return
      }

      const zipBlob = await downloadZip(zipFiles).blob()
      if (unmountedRef.current) return
      const url = URL.createObjectURL(zipBlob)
      const a = document.createElement('a')
      a.href = url
      a.download = `idphotos-batch-${Date.now()}.zip`
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS)

      if (overTarget > 0) {
        useUi.getState().toast({
          title: t('tools.id_photo.batch.target_unmet', { count: overTarget }),
          tone: 'warning',
        })
      }
      useUi.getState().toast({
        title: failed
          ? t('tools.id_photo.batch.failed', { count: failed })
          : t('tools.id_photo.batch.export_zip'),
        tone: failed ? 'warning' : 'success',
      })
    } catch {
      if (!unmountedRef.current) {
        useUi.getState().toast({
          title: t('tools.id_photo.export.save_error'),
          tone: 'danger',
        })
      }
    } finally {
      processingRef.current = false
      if (!unmountedRef.current) setProgress(null)
    }
  }

  const processing = progress !== null

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-y-auto p-4 sm:p-6 max-w-5xl mx-auto gap-5">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ID_PHOTO_IMAGE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          addFiles(e.target.files)
          e.target.value = ''
        }}
      />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-[var(--r-md)] bg-[var(--accent-soft)] text-[var(--accent-on-soft)]">
            <Archive size={22} aria-hidden />
          </div>
          <div>
            <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
              {t('tools.id_photo.batch.title')}
            </h2>
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {t('tools.id_photo.batch.desc')}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" disabled={processing} onClick={() => fileInputRef.current?.click()}>
            <Plus size={14} aria-hidden className="mr-1" />
            <span>{t('tools.id_photo.batch.upload_btn')}</span>
          </Button>
          {processing ? (
            <Button size="sm" variant="secondary" onClick={handleCancel}>
              <span>{t('tools.id_photo.batch.cancel')}</span>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              disabled={items.length === 0}
              onClick={() => {
                void handleExportZip()
              }}
            >
              <Download size={14} aria-hidden className="mr-1" />
              <span>{t('tools.id_photo.batch.export_zip')}</span>
            </Button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <div
          onDragOver={(e) => {
            e.preventDefault()
            if (!processing) setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            addFiles(e.dataTransfer.files)
          }}
          className={cn(
            'relative flex w-full flex-col items-center justify-center gap-3 rounded-[var(--r-lg)] border-2 p-12 text-center cursor-pointer select-none',
            'transition-[border-color,background-color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
            dragging
              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
              : 'border-[var(--border-subtle)] hover:border-[var(--accent)] hover:bg-[var(--bg-hover)]',
          )}
        >
          <button
            type="button"
            aria-label={t('tools.id_photo.batch.upload_btn')}
            onClick={() => fileInputRef.current?.click()}
            className="absolute inset-0 z-[var(--z-sticky)] rounded-[var(--r-lg)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          />
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--bg-sunken)] text-[var(--accent)]">
            <UploadCloud size={24} aria-hidden />
          </div>
          <div className="flex flex-col gap-1">
            <p className="text-[length:var(--text-14)] font-medium text-[var(--text-primary)]">
              {t('tools.id_photo.batch.upload_btn')}
            </p>
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {t('tools.id_photo.content.upload_drag_hint')}
            </p>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between text-[length:var(--text-12)] text-[var(--text-secondary)]">
            <span>
              {progress
                ? t('tools.id_photo.batch.processing', { done: progress.done, total: progress.total })
                : t('tools.id_photo.batch.items_count', { count: items.length })}
            </span>
            <span>
              {t('tools.id_photo.common.target_spec')}: {activeSpec.flagEmoji}{' '}
              {specLabel(activeSpec)} (
              {activeSpec.widthPx}×{activeSpec.heightPx} {t('tools.id_photo.unit.px')})
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
            {items.map((item) => (
              <div
                key={item.id}
                className="relative flex flex-col rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2 shadow-xs"
              >
                <div className="relative aspect-[3/4] w-full overflow-hidden rounded-[var(--r-sm)] bg-[var(--bg-base)]">
                  <img src={item.imgUrl} alt={item.name} loading="lazy" className="h-full w-full object-cover" />
                </div>
                <div className="flex items-center justify-between gap-1 pt-1.5">
                  <span className="truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
                    {item.name}
                  </span>
                  <IconButton
                    size="xs"
                    variant="danger"
                    disabled={processing}
                    label={`${t('tools.id_photo.common.delete')}: ${item.name}`}
                    onClick={() => removeItem(item.id)}
                  >
                    <Trash2 size={12} aria-hidden />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}