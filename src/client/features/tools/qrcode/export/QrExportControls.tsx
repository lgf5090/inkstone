import { useState } from 'react'
import { Check, Cloud, Copy, Download } from 'lucide-react'
import type { QrExportFormat } from '../../../../../shared/tools/qrcode/types'
import {
  copyQrCodeToClipboard,
  downloadQrCode,
  downloadQrDocument,
  exportQrToBase64DataUrl,
} from '../engine/export-pipeline'
import { QrEngine } from '../engine/qr-engine'
import {
  EXPORT_SIZE_MAX,
  EXPORT_SIZE_MIN,
  EXPORT_SIZE_STEP,
  useQrCodeStore,
  useQrPayload,
} from '../store'
import { saveQrRecord } from '../api'
import { readRecentExport, writeRecentExport } from '../preferences'
import { Checkbox, Field, Input, Slider } from '../../../../components/form'
import { Button } from '../../../../components/primitives'
import { useUi } from '../../../../store/ui'
import { t } from '../../../../lib/i18n'

export function QrExportControls() {
  const [downloading, setDownloading] = useState(false)
  const [copying, setCopying] = useState(false)
  const [savingCloud, setSavingCloud] = useState(false)
  const [copied, setCopied] = useState(false)
  const [transparent, setTransparent] = useState(() => readRecentExport()?.transparent ?? false)
  const [recordTitle, setRecordTitle] = useState('')

  const exportSize = useQrCodeStore((s) => s.exportSize)
  const setExportSize = useQrCodeStore((s) => s.setExportSize)
  const exportFormat = useQrCodeStore((s) => s.exportFormat)
  const setExportFormat = useQrCodeStore((s) => s.setExportFormat)
  const autoSaveHistory = useQrCodeStore((s) => s.autoSaveHistory)
  const options = useQrCodeStore((s) => s.options)
  const contentType = useQrCodeStore((s) => s.contentType)
  const payload = useQrPayload()
  const hasContent = Boolean(payload.trim())

  const getEngine = (allowTransparent = false) =>
    new QrEngine(
      allowTransparent
        ? { ...options, backgroundOptions: { ...options.backgroundOptions, color: 'transparent' } }
        : options,
      payload,
    )

  const persistRecord = async (format: QrExportFormat) => {
    const engine = getEngine()
    const dataUrl = await exportQrToBase64DataUrl(engine, { width: exportSize, format })
    await saveQrRecord({
      ...(recordTitle.trim() ? { title: recordTitle.trim() } : {}),
      contentType,
      contentRaw: payload,
      options,
      fileData: dataUrl,
      fileType: format,
      width: exportSize,
      height: exportSize,
    })
  }

  const handleDownload = async (format: QrExportFormat) => {
    if (!hasContent) return
    setDownloading(true)
    setExportFormat(format)
    writeRecentExport({ format, size: exportSize, transparent })
    try {
      const engine = getEngine(transparent && (format === 'png' || format === 'svg'))
      await downloadQrCode(engine, {
        format,
        width: exportSize,
        filename: `qrcode-${Date.now()}.${format === 'jpeg' ? 'jpg' : format}`,
      })
      useUi.getState().toast({ title: t('tools.qrcode.export.download_success'), tone: 'success' })
      if (autoSaveHistory) {
        try {
          await persistRecord(format)
        } catch {
          // Download already succeeded; a failed history write only downgrades to a warning toast.
          useUi.getState().toast({ title: t('tools.qrcode.export.auto_save_error'), tone: 'warning' })
        }
      }
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.export.download_error'), tone: 'danger' })
    } finally {
      setDownloading(false)
    }
  }

  const handleDocumentDownload = async (kind: 'pdf' | 'eps') => {
    if (!hasContent) return
    setDownloading(true)
    try {
      await downloadQrDocument(getEngine(), kind, { width: exportSize })
      useUi.getState().toast({ title: t('tools.qrcode.export.download_success'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.export.download_error'), tone: 'danger' })
    } finally {
      setDownloading(false)
    }
  }

  const handleCopy = async () => {
    if (!hasContent) return
    setCopying(true)
    try {
      const engine = getEngine()
      const success = await copyQrCodeToClipboard(engine, { width: exportSize })
      if (success) {
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
        useUi.getState().toast({ title: t('tools.qrcode.export.copy_success'), tone: 'success' })
      } else {
        useUi.getState().toast({ title: t('tools.qrcode.export.copy_error'), tone: 'danger' })
      }
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.export.copy_error'), tone: 'danger' })
    } finally {
      setCopying(false)
    }
  }

  const handleSaveToCloud = async () => {
    if (!hasContent) return
    setSavingCloud(true)
    try {
      await persistRecord(exportFormat)
      useUi.getState().toast({ title: t('tools.qrcode.export.cloud_save_success'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.export.cloud_save_error'), tone: 'danger' })
    } finally {
      setSavingCloud(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4 shadow-sm">
      <div className="relative flex items-center justify-center">
        <div className="absolute inset-0 flex items-center">
          <div className="w-full border-t border-dashed border-[var(--border-subtle)]" />
        </div>
        <span className="relative bg-[var(--bg-sunken)] px-3 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
          {t('tools.qrcode.export.section_title')}
        </span>
      </div>

      <Field label={`${t('tools.qrcode.export.size_label')}: ${exportSize}px`}>
        <Slider
          value={exportSize}
          min={EXPORT_SIZE_MIN}
          max={EXPORT_SIZE_MAX}
          step={EXPORT_SIZE_STEP}
          onChange={(val) => {
            setExportSize(val)
            writeRecentExport({ format: exportFormat, size: val, transparent })
          }}
        />
        <div className="flex justify-between text-[length:var(--text-10)] text-[var(--text-tertiary)] px-1 mt-1">
          <span>{`${EXPORT_SIZE_MIN}px`}</span>
          <span>{`${EXPORT_SIZE_MAX}px`}</span>
        </div>
      </Field>

      <Checkbox
        checked={transparent}
        onChange={(checked) => {
          setTransparent(checked)
          writeRecentExport({ format: exportFormat, size: exportSize, transparent: checked })
        }}
        label={t('tools.qrcode.export.transparent_bg')}
      />

      <div className="flex flex-col gap-2">
        <label className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
          {t('tools.qrcode.export.format_label')}
        </label>
        <div className="grid grid-cols-2 gap-2">
          {(['png', 'jpeg', 'svg', 'webp'] as const).map((fmt) => (
            <Button
              key={fmt}
              variant={fmt === exportFormat ? 'primary' : 'secondary'}
              size="sm"
              disabled={!hasContent || downloading}
              onClick={() => handleDownload(fmt)}
              icon={<Download size={14} />}
            >
              {fmt.toUpperCase()}
            </Button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {(['pdf', 'eps'] as const).map((kind) => (
            <Button
              key={kind}
              variant="secondary"
              size="sm"
              disabled={!hasContent || downloading}
              onClick={() => handleDocumentDownload(kind)}
              icon={<Download size={14} />}
            >
              {kind.toUpperCase()}
            </Button>
          ))}
        </div>
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('tools.qrcode.export.document_hint')}
        </p>
      </div>

      <Field label={t('tools.qrcode.export.title_label')}>
        <Input
          value={recordTitle}
          onChange={(e) => setRecordTitle(e.target.value)}
          placeholder={t('tools.qrcode.export.title_placeholder')}
          maxLength={80}
        />
      </Field>

      <div className="flex items-center gap-2 pt-2 border-t border-[var(--border-subtle)]">
        <Button
          variant="secondary"
          size="sm"
          block
          disabled={!hasContent || copying}
          onClick={handleCopy}
          icon={copied ? <Check size={14} className="text-[var(--success)]" /> : <Copy size={14} />}
        >
          {copied ? t('tools.qrcode.export.copied') : t('tools.qrcode.export.copy_image')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          block
          loading={savingCloud}
          disabled={!hasContent || savingCloud}
          onClick={handleSaveToCloud}
          icon={<Cloud size={14} />}
        >
          {t('tools.qrcode.export.save_cloud')}
        </Button>
      </div>
    </div>
  )
}
