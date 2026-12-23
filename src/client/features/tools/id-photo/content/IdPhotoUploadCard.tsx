import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Camera,
  RotateCcw,
  RotateCw,
  Trash2,
  UploadCloud,
} from 'lucide-react'
import { cn } from '../../../../lib/cn'
import { t, type MessageKey } from '../../../../lib/i18n'
import { Button, IconButton } from '../../../../components/primitives'
import { Tooltip } from '../../../../components/overlay'
import { useUi } from '../../../../store/ui'
import { useIdPhotoStore } from '../store'
import {
  ID_PHOTO_IMAGE_ACCEPT,
  ID_PHOTO_MAX_IMAGE_EDGE,
  probeImageDimensions,
  validateIdPhotoFile,
  type IdPhotoFileRejection,
} from '../image-file'

const REJECTION_KEYS: Record<IdPhotoFileRejection, MessageKey> = {
  unsupported_type: 'tools.id_photo.content.unsupported_type',
  too_large: 'tools.id_photo.content.file_too_large',
}

export function IdPhotoUploadCard() {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const readerRef = useRef<FileReader | null>(null)
  const uploadSeqRef = useRef(0)
  const [isDragging, setIsDragging] = useState(false)

  const imageSrc = useIdPhotoStore((s) => s.imageSrc)
  const setImageSrc = useIdPhotoStore((s) => s.setImageSrc)
  const rotateImage = useIdPhotoStore((s) => s.rotateImage)
  const rotation = useIdPhotoStore((s) => s.adjustOptions.rotation ?? 0)
  const renderMode = useIdPhotoStore((s) => s.renderMode)

  const showError = (key: MessageKey) => {
    useUi.getState().toast({ title: t(key), tone: 'danger' })
  }

  const handleFile = useCallback(
    (file: File) => {
      const rejection = validateIdPhotoFile(file)
      if (rejection) {
        showError(REJECTION_KEYS[rejection])
        return
      }

      const seq = ++uploadSeqRef.current
      readerRef.current?.abort()
      const reader = new FileReader()
      readerRef.current = reader
      reader.onload = async (e) => {
        if (seq !== uploadSeqRef.current) return
        const dataUrl = e.target?.result
        if (typeof dataUrl !== 'string' || !dataUrl) return
        const dimensions = await probeImageDimensions(dataUrl)
        if (seq !== uploadSeqRef.current) return
        if (!dimensions) {
          showError('tools.id_photo.content.decode_failed')
          return
        }
        if (Math.max(dimensions.width, dimensions.height) > ID_PHOTO_MAX_IMAGE_EDGE) {
          showError('tools.id_photo.content.image_too_large')
          return
        }
        if (await setImageSrc(dataUrl)) {
          if (seq !== uploadSeqRef.current) return
          return
        }
        if (seq === uploadSeqRef.current) showError('tools.id_photo.content.decode_failed')
      }
      reader.onerror = () => {
        if (seq !== uploadSeqRef.current) return
        showError('tools.id_photo.content.decode_failed')
      }
      reader.readAsDataURL(file)
    },
    [setImageSrc],
  )

  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.isContentEditable || /input|textarea|select/i.test(target.tagName))) return
      if (document.querySelector('[role="dialog"]')) return
      const image = Array.from(e.clipboardData?.items ?? []).find((item) => item.type.startsWith('image/'))
      if (!image) return
      const file = image.getAsFile()
      if (!file) return
      e.preventDefault()
      handleFile(file)
    }
    window.addEventListener('paste', handlePaste)
    return () => window.removeEventListener('paste', handlePaste)
  }, [handleFile])

  useEffect(
    () => () => {
      uploadSeqRef.current += 1
      readerRef.current?.abort()
    },
    [],
  )

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (file) handleFile(file)
  }

  return (
    <section
      aria-label={t('tools.id_photo.content.accordion_title')}
      className="flex flex-col gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3.5 shadow-sm"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept={ID_PHOTO_IMAGE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) handleFile(file)
          e.target.value = ''
        }}
      />

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Camera size={18} aria-hidden className="text-[var(--accent)]" />
          <h3 className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
            {t('tools.id_photo.content.accordion_title')}
          </h3>
        </div>

        {imageSrc && (
          <div className="flex items-center gap-1">
            <Tooltip label={t('tools.id_photo.content.rotate_left')}>
              <IconButton
                size="sm"
                label={t('tools.id_photo.content.rotate_left')}
                onClick={() => rotateImage(-90)}
              >
                <RotateCcw size={15} aria-hidden />
              </IconButton>
            </Tooltip>
            <Tooltip label={t('tools.id_photo.content.rotate_right')}>
              <IconButton
                size="sm"
                label={t('tools.id_photo.content.rotate_right')}
                onClick={() => rotateImage(90)}
              >
                <RotateCw size={15} aria-hidden />
              </IconButton>
            </Tooltip>
            <Tooltip label={t('tools.id_photo.content.reupload')}>
              <IconButton
                size="sm"
                label={t('tools.id_photo.content.reupload')}
                onClick={() => fileInputRef.current?.click()}
              >
                <UploadCloud size={15} aria-hidden />
              </IconButton>
            </Tooltip>
            <Tooltip label={t('tools.id_photo.content.remove_photo')}>
              <IconButton
                size="sm"
                variant="danger"
                label={t('tools.id_photo.content.remove_photo')}
                onClick={() => setImageSrc(null)}
              >
                <Trash2 size={15} aria-hidden />
              </IconButton>
            </Tooltip>
          </div>
        )}
      </div>

      {!imageSrc ? (
        <div
          onDragOver={(e) => {
            e.preventDefault()
            setIsDragging(true)
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
            setIsDragging(false)
          }}
          onDrop={handleDrop}
          className={cn(
            'relative flex flex-col items-center justify-center gap-2.5 rounded-[var(--r-md)] border-2 border-dashed p-6 text-center cursor-pointer select-none',
            'transition-[border-color,background-color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
            isDragging
              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
              : 'border-[var(--border-subtle)] hover:border-[var(--accent)] hover:bg-[var(--bg-hover)]',
          )}
        >
          <button
            type="button"
            aria-label={t('tools.id_photo.content.upload_photo')}
            onClick={() => fileInputRef.current?.click()}
            className="absolute inset-0 z-[var(--z-sticky)] rounded-[var(--r-md)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          />
          <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--bg-sunken)] text-[var(--accent)]">
            <UploadCloud size={22} aria-hidden />
          </div>
          <div className="flex flex-col gap-1">
            <p className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
              {t('tools.id_photo.content.upload_photo')}
            </p>
            <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {t('tools.id_photo.content.upload_drag_hint')}
            </p>
            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('tools.id_photo.content.paste_hint')}
            </p>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--r-sm)] bg-[var(--bg-sunken)] text-[var(--accent)] overflow-hidden">
              <img src={imageSrc} alt={t('tools.id_photo.common.thumbnail')} className="h-full w-full object-cover" />
            </div>
            <div className="flex flex-col min-w-0">
              <span className="truncate text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
                {t('tools.id_photo.content.upload_photo')}
              </span>
              <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {rotation !== 0
                  ? t('tools.id_photo.content.rotated', { degrees: rotation })
                  : t('tools.id_photo.content.ready')}
              </span>
            </div>
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => fileInputRef.current?.click()}
          >
            {t('tools.id_photo.content.reupload')}
          </Button>
        </div>
      )}
      {renderMode === 'archived' && (
        <p
          data-archived-edit-hint
          className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[length:var(--text-11)] text-[var(--text-secondary)]"
        >
          {t('tools.id_photo.history.archived_edit_hint')}
        </p>
      )}
    </section>
  )
}
