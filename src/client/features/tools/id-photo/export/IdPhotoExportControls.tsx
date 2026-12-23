import { useEffect, useRef, useState } from 'react'
import { Check, Cloud, Copy, Download, Printer } from 'lucide-react'
import type { IdPhotoExportFormat } from '@shared/tools/id-photo/types'
import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'
import { Input } from '../../../../components/form'
import { Button } from '../../../../components/primitives'
import { useUi } from '../../../../store/ui'
import { useIdPhotoStore } from '../store'
import { IdPhotoEngine } from '../engine/id-photo-engine'
import { specLabel } from '../spec-label'
import { describeSizeLimit } from '../specs/size-limit'
import { renderPrintSheet } from '../engine/print-layout-engine'
import {
  encodePrintSheet,
  exportFingerprint,
  extensionForExportFormat,
  mimeForExportFormat,
  triggerAnchorDownload,
} from '../engine/export-format'
import { createIdPhotoRecord } from '../api'

const kbOf = (bytes: number) => Math.round(bytes / 1024)


export function IdPhotoExportControls() {
  const [downloading, setDownloading] = useState(false)
  const [downloadingPrint, setDownloadingPrint] = useState(false)
  const [copying, setCopying] = useState(false)
  const [copied, setCopied] = useState(false)
  const [savingCloud, setSavingCloud] = useState(false)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    },
    [],
  )

  const imageElement = useIdPhotoStore((s) => s.imageElement)
  const getActiveSpec = useIdPhotoStore((s) => s.getActiveSpec)
  const adjustOptions = useIdPhotoStore((s) => s.adjustOptions)
  const printOptions = useIdPhotoStore((s) => s.printOptions)
  const exportFormat = useIdPhotoStore((s) => s.exportFormat)
  const setExportFormat = useIdPhotoStore((s) => s.setExportFormat)
  const targetMaxKb = useIdPhotoStore((s) => s.targetMaxKb)
  const setTargetMaxKb = useIdPhotoStore((s) => s.setTargetMaxKb)
  const lastExport = useIdPhotoStore((s) => s.lastExport)
  const setLastExport = useIdPhotoStore((s) => s.setLastExport)

  const activeSpec = getActiveSpec()
  const hasImage = Boolean(imageElement)

  const getEngine = () => new IdPhotoEngine(activeSpec, adjustOptions)
  const fingerprint = exportFingerprint(activeSpec, adjustOptions, exportFormat, targetMaxKb)

  const handleDownloadSingle = async () => {
    if (!imageElement) return
    setDownloading(true)
    try {
      const engine = getEngine()
      const result = await engine.exportDataUrl(imageElement, exportFormat, targetMaxKb)
      setLastExport({
        bytes: result.bytes,
        format: exportFormat,
        ...(targetMaxKb ? { targetKb: targetMaxKb } : {}),
        exceededTarget: !result.targetMet,
        widthPx: activeSpec.widthPx,
        heightPx: activeSpec.heightPx,
        fingerprint,
      })
      triggerAnchorDownload(
        result.dataUrl,
        `idphoto-${activeSpec.id}-${Date.now()}.${extensionForExportFormat(exportFormat)}`,
      )
      useUi.getState().toast(
        result.targetMet
          ? { title: t('tools.id_photo.export.download_photo'), tone: 'success' }
          : {
              title: t('tools.id_photo.export.over_target', {
                size: kbOf(result.bytes),
                target: String(targetMaxKb ?? 0),
              }),
              tone: 'warning',
            },
      )
    } catch {
      useUi.getState().toast({
        title: t('tools.id_photo.export.save_error'),
        tone: 'danger',
      })
    } finally {
      setDownloading(false)
    }
  }

  const handleDownloadPrint = async () => {
    if (!imageElement) return
    setDownloadingPrint(true)
    try {
      const engine = getEngine()
      const photoCanvas = await engine.renderCanvas(imageElement)
      const printCanvas = renderPrintSheet(
        photoCanvas,
        printOptions,
        activeSpec.widthMm,
        activeSpec.heightMm,
      )
      const dataUrl = printCanvas.toDataURL(mimeForExportFormat(exportFormat), 0.95)

      triggerAnchorDownload(
        dataUrl,
        `idphoto-${activeSpec.id}-print-${Date.now()}.${extensionForExportFormat(exportFormat)}`,
      )
      useUi.getState().toast({
        title: t('tools.id_photo.export.download_print'),
        tone: 'success',
      })
    } catch {
      useUi.getState().toast({
        title: t('tools.id_photo.export.save_error'),
        tone: 'danger',
      })
    } finally {
      setDownloadingPrint(false)
    }
  }

  const handleCopy = async () => {
    if (!imageElement) return
    setCopying(true)
    try {
      const engine = getEngine()
      const success = await engine.copyToClipboard(imageElement)
      if (success) {
        setCopied(true)
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = setTimeout(() => {
          copiedTimerRef.current = null
          setCopied(false)
        }, 2000)
        useUi.getState().toast({
          title: t('tools.id_photo.export.copy_success'),
          tone: 'success',
        })
      } else {
        useUi.getState().toast({
          title: t('tools.id_photo.export.copy_error'),
          tone: 'danger',
        })
      }
    } catch {
      useUi.getState().toast({
        title: t('tools.id_photo.export.copy_error'),
        tone: 'danger',
      })
    } finally {
      setCopying(false)
    }
  }

  const handleSaveToCloud = async () => {
    if (!imageElement) return
    setSavingCloud(true)
    try {
      const engine = getEngine()
      const photoCanvas = await engine.renderCanvas(imageElement)
      const photoExport = engine.encodeCanvas(photoCanvas, exportFormat, targetMaxKb)
      setLastExport({
        bytes: photoExport.bytes,
        format: exportFormat,
        ...(targetMaxKb ? { targetKb: targetMaxKb } : {}),
        exceededTarget: !photoExport.targetMet,
        widthPx: activeSpec.widthPx,
        heightPx: activeSpec.heightPx,
        fingerprint,
      })
      const printCanvas = renderPrintSheet(
        photoCanvas,
        printOptions,
        activeSpec.widthMm,
        activeSpec.heightMm,
      )
      const printDataUrl = encodePrintSheet(printCanvas, exportFormat, 0.92)

      await createIdPhotoRecord({
        title: `${specLabel(activeSpec)} - ${new Date().toISOString().slice(0, 10)}`,
        specId: activeSpec.id,
        specName: specLabel(activeSpec),
        widthPx: activeSpec.widthPx,
        heightPx: activeSpec.heightPx,
        widthMm: activeSpec.widthMm,
        heightMm: activeSpec.heightMm,
        dpi: activeSpec.dpi,
        bgColor: adjustOptions.bgColor,
        options: adjustOptions as unknown as Record<string, unknown>,
        fileData: photoExport.dataUrl,
        printFileData: printDataUrl,
        fileType: exportFormat,
      })

      useUi.getState().toast({
        title: t('tools.id_photo.export.save_success'),
        tone: 'success',
      })
    } catch {
      useUi.getState().toast({
        title: t('tools.id_photo.export.save_error'),
        tone: 'danger',
      })
    } finally {
      setSavingCloud(false)
    }
  }

  const formats: IdPhotoExportFormat[] = ['jpg', 'png', 'webp']

  return (
    <div className="flex flex-col gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4 shadow-sm">
      <div className="relative flex items-center justify-center">
        <div className="absolute inset-0 flex items-center">
          <div className="w-full border-t border-dashed border-[var(--border-subtle)]" />
        </div>
        <span className="relative bg-[var(--bg-sunken)] px-3 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
          {t('tools.id_photo.export.title')}
        </span>
      </div>

      {/* Target Max KB input and Format Selector */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
        <div className="flex flex-col gap-1">
          <span className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">
            {t('tools.id_photo.export.target_size_label')}
          </span>
          <Input
            type="number"
            min={10}
            max={5000}
            value={targetMaxKb ?? ''}
            onChange={(e) => {
              const val = e.target.value ? parseInt(e.target.value, 10) : undefined
              setTargetMaxKb(val)
            }}
            placeholder={t('tools.id_photo.export.target_size_placeholder')}
            aria-label={t('tools.id_photo.export.target_size_label')}
          />
          <p data-export-spec-limit className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {describeSizeLimit(activeSpec)
              ? t('tools.id_photo.export.spec_limit', { spec: specLabel(activeSpec), limit: describeSizeLimit(activeSpec)! })
              : t('tools.id_photo.export.spec_limit_unknown', { spec: specLabel(activeSpec) })}
          </p>
        </div>

        <div className="flex flex-col gap-1">
          <span
            id="id-photo-export-format-label"
            className="text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]"
          >
            {t('tools.id_photo.export.format_label')}
          </span>
          <div
            className="flex items-center gap-1"
            role="group"
            aria-labelledby="id-photo-export-format-label"
          >
            {formats.map((fmt) => {
              const isSelected = exportFormat === fmt
              return (
                <button
                  key={fmt}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setExportFormat(fmt)}
                  className={cn(
                    'flex-1 rounded-[var(--r-md)] border py-1.5 text-[length:var(--text-12)] font-semibold uppercase',
                    'transition-[border-color,background-color,color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                    isSelected
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
                  )}
                >
                  {fmt}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {lastExport && (
        <p
          role="status"
          aria-live="polite"
          className={cn(
            'text-[length:var(--text-11)] font-medium',
            lastExport.exceededTarget ? 'text-[var(--warning)]' : 'text-[var(--text-secondary)]',
          )}
        >
          {t('tools.id_photo.export.actual_size', { size: kbOf(lastExport.bytes) })}
          {lastExport.targetKb
            ? ` · ${t('tools.id_photo.export.size_limit', { target: lastExport.targetKb })}`
            : ''}
        </p>
      )}

      {/* Main Action Buttons */}
      <div className="flex flex-col gap-2 pt-2">
        <Button
          variant="primary"
          disabled={!hasImage || downloading}
          onClick={handleDownloadSingle}
          className="w-full"
        >
          <Download size={15} className="mr-1.5" aria-hidden />
          <span>{t('tools.id_photo.export.download_photo')}</span>
        </Button>

        <Button
          variant="secondary"
          disabled={!hasImage || downloadingPrint}
          onClick={handleDownloadPrint}
          className="w-full"
        >
          <Printer size={15} className="mr-1.5" aria-hidden />
          <span>{t('tools.id_photo.export.download_print')}</span>
        </Button>

        <div className="grid grid-cols-2 gap-2 pt-1">
          <Button
            variant="ghost"
            disabled={!hasImage || copying}
            onClick={handleCopy}
            className="w-full"
          >
            {copied ? (
              <Check size={14} className="mr-1" aria-hidden />
            ) : (
              <Copy size={14} className="mr-1" aria-hidden />
            )}
            <span>{copied ? t('tools.id_photo.export.copied') : t('tools.id_photo.export.copy_photo')}</span>
          </Button>

          <Button
            variant="ghost"
            disabled={!hasImage || savingCloud}
            onClick={handleSaveToCloud}
            className="w-full"
          >
            <Cloud size={14} className="mr-1 text-[var(--accent)]" aria-hidden />
            <span>{t('tools.id_photo.export.save_cloud')}</span>
          </Button>
        </div>
      </div>
    </div>
  )
}
