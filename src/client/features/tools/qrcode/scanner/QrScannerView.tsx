import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Camera,
  Check,
  Compass,
  Copy,
  Download,
  ExternalLink,
  FileImage,
  KeyRound,
  RotateCcw,
  ScanLine,
  Sliders,
  Sparkles,
  Upload,
} from 'lucide-react'
import { t } from '../../../../lib/i18n'
import { useQrCodeStore } from '../store'
import {
  detectQrContentType,
  parseQrPayload,
  type QrContentPatch,
} from '../../../../../shared/tools/qrcode/payload'
import { saveBlobAsFile } from '../engine/export-pipeline'
import { useUi } from '../../../../store/ui'
import { useToolsStore } from '../../store'
import { CameraScanner } from './CameraScanner'
import { batchScanToCsv, scanImageFile, type BatchScanRow } from './batch-scan'
import { ImageDropZone } from '../ImageDropZone'
import { Button } from '../../../../components/primitives'
import { Slider, Switch } from '../../../../components/form'
import {
  preprocessImageToCanvas,
  scanCanvas,
  type PreprocessOptions,
  type ScanResult,
} from './scan-pipeline'

export const QrScannerView: React.FC = () => {
  const [mode, setMode] = useState<'file' | 'camera'>('file')
  const [uploadedImageUrl, setUploadedImageUrl] = useState<string | null>(null)
  const [scanResult, setScanResult] = useState<ScanResult | null>(null)
  const [isScanning, setIsScanning] = useState<boolean>(false)
  const [copied, setCopied] = useState<boolean>(false)
  const [scanError, setScanError] = useState<string | null>(null)
  const [cameraKey, setCameraKey] = useState<number>(0)

  const [preprocessOpts, setPreprocessOpts] = useState<PreprocessOptions>({
    contrast: 100,
    brightness: 100,
    blur: 0,
    grayscale: false,
    resize: 1000,
  })
  // Dragging a slider fires many change events; the decode runs on the settled values instead of
  // re-reading the whole bitmap on every tick.
  const [debouncedOpts, setDebouncedOpts] = useState<PreprocessOptions>(preprocessOpts)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedOpts(preprocessOpts), 200)
    return () => window.clearTimeout(timer)
  }, [preprocessOpts])

  const previewCanvasRef = useRef<HTMLCanvasElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const batchInputRef = useRef<HTMLInputElement>(null)
  const [batchRows, setBatchRows] = useState<BatchScanRow[]>([])
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null)
  // A picked or pasted image only has to outlive the decode; without releasing it the page kept one
  // blob URL alive per file for the rest of the session.
  const objectUrlRef = useRef<string | null>(null)
  const showImage = (file: File) => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    const url = URL.createObjectURL(file)
    objectUrlRef.current = url
    setUploadedImageUrl(url)
    setMode('file')
  }
  useEffect(
    () => () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    },
    []
  )

  const setActiveQrCodeView = useToolsStore((s) => s.setActiveQrCodeView)
  const restoreContent = useQrCodeStore((s) => s.restoreContent)

  // Paste image from clipboard
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items
      if (!items) return
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile()
          if (file) showImage(file)
        }
      }
    }

    window.addEventListener('paste', handlePaste)
    return () => window.removeEventListener('paste', handlePaste)
  }, [])

  // Process and scan image
  useEffect(() => {
    if (!uploadedImageUrl) {
      setScanResult(null)
      setScanError(null)
      setIsScanning(false)
      return
    }

    let isMounted = true
    setIsScanning(true)
    setScanError(null)

    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.src = uploadedImageUrl
    img.onload = async () => {
      if (!isMounted) return
      const processedCanvas = preprocessImageToCanvas(img, debouncedOpts)
      const res = await scanCanvas(processedCanvas)

      if (isMounted) {
        setScanResult(res)
        setIsScanning(false)

        // Draw preview with bounding box if detected
        const displayCanvas = previewCanvasRef.current
        if (displayCanvas) {
          displayCanvas.width = processedCanvas.width
          displayCanvas.height = processedCanvas.height
          const ctx = displayCanvas.getContext('2d')!
          ctx.drawImage(processedCanvas, 0, 0)

          if (res?.location) {
            const loc = res.location
            ctx.strokeStyle = '#22c55e'
            ctx.lineWidth = 4
            ctx.beginPath()
            ctx.moveTo(loc.topLeft.x, loc.topLeft.y)
            ctx.lineTo(loc.topRight.x, loc.topRight.y)
            ctx.lineTo(loc.bottomRight.x, loc.bottomRight.y)
            ctx.lineTo(loc.bottomLeft.x, loc.bottomLeft.y)
            ctx.closePath()
            ctx.stroke()

            ctx.fillStyle = 'rgba(34, 197, 94, 0.2)'
            ctx.fill()
          }
        }
      }
    }
    img.onerror = () => {
      if (!isMounted) return
      setIsScanning(false)
      setScanResult(null)
      setScanError(t('tools.qrcode.scanner.scan_failed'))
      useUi.getState().toast({ title: t('tools.qrcode.scanner.scan_failed'), tone: 'danger' })
    }

    return () => {
      isMounted = false
    }
  }, [uploadedImageUrl, debouncedOpts])

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) showImage(file)
  }

  const handleBatchFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).slice(0, 50)
    e.target.value = ''
    if (files.length === 0) return
    setBatchRows([])
    const rows: BatchScanRow[] = []
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      setBatchProgress({ current: i + 1, total: files.length })
      try {
        const text = await scanImageFile(file, preprocessOpts)
        rows.push({ filename: file.name, text: text || '', status: text ? 'found' : 'not_found' })
      } catch (error) {
        console.warn('[qrcode/scanner] batch image failed', file.name, error)
        rows.push({ filename: file.name, text: '', status: 'error' })
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    setBatchRows(rows)
    setBatchProgress(null)
  }

  const handleExportBatchCsv = () => {
    if (batchRows.length === 0) return
    saveBlobAsFile(
      new Blob([batchScanToCsv(batchRows)], { type: 'text/csv;charset=utf-8' }),
      `qr-scan-results-${Date.now()}.csv`,
    )
  }

  const handleCopy = async () => {
    if (!scanResult?.text) return
    try {
      await navigator.clipboard.writeText(scanResult.text)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.scanner.copy_failed'), tone: 'danger' })
    }
  }

  const handleCopyPassword = async (password: string) => {
    try {
      await navigator.clipboard.writeText(password)
      useUi.getState().toast({ title: t('tools.qrcode.export.copied'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.scanner.copy_failed'), tone: 'danger' })
    }
  }

  const structuredResult = useMemo(() => {
    if (!scanResult) return null
    const type = detectQrContentType(scanResult.text)
    if (type === 'text') return null
    const parsed = parseQrPayload(type, scanResult.text)
    if (!parsed.structured) return null
    return { type, state: parsed.state as QrContentPatch }
  }, [scanResult])

  const handleRescan = () => {
    setScanResult(null)
    setScanError(null)
    setCameraKey((prev) => prev + 1)
  }

  const handleSendToGenerator = () => {
    if (!scanResult?.text) return
    // Scanned text may be a WiFi / vCard / mailto payload; restoring it by detected type fills the
    // structured form instead of pasting the raw string into the plain-text box.
    restoreContent({
      contentType: detectQrContentType(scanResult.text),
      contentRaw: scanResult.text,
    })
    setActiveQrCodeView('generator')
  }

  const handleSendToCompare = () => {
    setActiveQrCodeView('compare')
  }

  const resetFilters = () => {
    setPreprocessOpts({
      contrast: 100,
      brightness: 100,
      blur: 0,
      grayscale: false,
      resize: 1000,
    })
  }

  // Both capture modes share one result card: a camera hit used to write scanResult that nothing rendered.
  const resultCard = (
    <div className="flex flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-5 shadow-sm space-y-4">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
        <div className="flex items-center gap-2">
          <ScanLine size={18} className="text-[var(--accent)]" />
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            {t('tools.qrcode.scanner.result_title')}
          </h3>
        </div>
        {scanResult && (
          <div className="flex items-center gap-2">
            <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {`${t('tools.qrcode.scanner.bytes_label', { count: new TextEncoder().encode(scanResult.text).length })}${scanResult.version ? ` · v${scanResult.version}` : ''}`}
            </span>
            <span className="rounded-full bg-success/10 px-2 py-0.5 text-[length:var(--text-11)] font-mono text-success">
              {`${scanResult.durationMs}ms`}
            </span>
          </div>
        )}
      </div>

      {isScanning ? (
        <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-[var(--text-tertiary)]">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--accent)] border-t-transparent" />
          <p className="mt-2">{t('tools.qrcode.scanner.scanning_in_progress')}</p>
        </div>
      ) : scanResult ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3.5">
            <p className="break-all font-mono text-xs text-[var(--text-primary)] leading-relaxed select-all max-h-48 overflow-y-auto">
              {scanResult.text}
            </p>
          </div>

          {structuredResult && (
            <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-3 text-xs">
              <div className="font-semibold text-[var(--text-primary)]">
                {t(`tools.qrcode.content.tab_${structuredResult.type}`)}
              </div>
              {structuredResult.state.wifiContent && (
                <div className="space-y-1 text-[var(--text-secondary)]">
                  <div>{`${t('tools.qrcode.content.wifi_ssid')}: ${structuredResult.state.wifiContent.ssid}`}</div>
                  <div>{`${t('tools.qrcode.content.wifi_encryption')}: ${structuredResult.state.wifiContent.encryption}`}</div>
                  {structuredResult.state.wifiContent.password && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate">{`${t('tools.qrcode.content.wifi_password')}: ••••`}</span>
                      <Button
                        variant="subtle"
                        size="sm"
                        icon={<KeyRound size={13} />}
                        onClick={() => handleCopyPassword(structuredResult.state.wifiContent!.password || '')}
                      >
                        {t('tools.qrcode.scanner.copy_wifi_password')}
                      </Button>
                    </div>
                  )}
                </div>
              )}
              {structuredResult.state.vcardContent && (
                <div className="space-y-1 text-[var(--text-secondary)]">
                  <div>{[structuredResult.state.vcardContent.lastName, structuredResult.state.vcardContent.firstName].filter(Boolean).join(' ')}</div>
                  {structuredResult.state.vcardContent.organization && <div>{structuredResult.state.vcardContent.organization}</div>}
                  {structuredResult.state.vcardContent.phone && <div>{structuredResult.state.vcardContent.phone}</div>}
                  {structuredResult.state.vcardContent.email && <div>{structuredResult.state.vcardContent.email}</div>}
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Download size={13} />}
                    onClick={() =>
                      saveBlobAsFile(
                        new Blob([scanResult.text], { type: 'text/vcard;charset=utf-8' }),
                        'contact.vcf',
                      )
                    }
                  >
                    {t('tools.qrcode.scanner.download_vcf')}
                  </Button>
                </div>
              )}
              {structuredResult.state.emailContent && (
                <div className="space-y-1 text-[var(--text-secondary)]">
                  <div>{`${t('tools.qrcode.content.email_to')}: ${structuredResult.state.emailContent.to}`}</div>
                  {structuredResult.state.emailContent.subject && (
                    <div>{`${t('tools.qrcode.content.email_subject')}: ${structuredResult.state.emailContent.subject}`}</div>
                  )}
                </div>
              )}
              {structuredResult.state.phoneContent && (
                <div className="text-[var(--text-secondary)]">
                  {`${t('tools.qrcode.content.phone_number')}: ${structuredResult.state.phoneContent.phone}`}
                </div>
              )}
              {structuredResult.state.urlContent && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<ExternalLink size={13} />}
                  onClick={() =>
                    window.open(structuredResult.state.urlContent, '_blank', 'noopener,noreferrer')
                  }
                >
                  {t('tools.qrcode.scanner.open_link')}
                </Button>
              )}
              {structuredResult.state.geoContent && (
                <div className="space-y-1 text-[var(--text-secondary)]">
                  <div>{`${t('tools.qrcode.content.geo_latitude')}: ${structuredResult.state.geoContent.latitude}, ${t('tools.qrcode.content.geo_longitude')}: ${structuredResult.state.geoContent.longitude}`}</div>
                  {structuredResult.state.geoContent.label && <div>{structuredResult.state.geoContent.label}</div>}
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<ExternalLink size={13} />}
                    onClick={() => {
                      const { latitude, longitude } = structuredResult.state.geoContent!
                      window.open(
                        `https://www.openstreetmap.org/?mlat=${encodeURIComponent(latitude)}&mlon=${encodeURIComponent(longitude)}#map=16/${encodeURIComponent(latitude)}/${encodeURIComponent(longitude)}`,
                        '_blank',
                        'noopener,noreferrer',
                      )
                    }}
                  >
                    {t('tools.qrcode.scanner.open_map')}
                  </Button>
                </div>
              )}
              {structuredResult.state.veventContent && (
                <div className="space-y-1 text-[var(--text-secondary)]">
                  <div>{structuredResult.state.veventContent.title}</div>
                  {structuredResult.state.veventContent.location && <div>{structuredResult.state.veventContent.location}</div>}
                  {structuredResult.state.veventContent.start && <div>{structuredResult.state.veventContent.start}</div>}
                </div>
              )}
              {structuredResult.state.mecardContent && (
                <div className="space-y-1 text-[var(--text-secondary)]">
                  {structuredResult.state.mecardContent.name && <div>{structuredResult.state.mecardContent.name}</div>}
                  {structuredResult.state.mecardContent.phone && <div>{structuredResult.state.mecardContent.phone}</div>}
                  {structuredResult.state.mecardContent.email && <div>{structuredResult.state.mecardContent.email}</div>}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-2">
            <Button variant="secondary" size="sm" block onClick={handleCopy}>
              {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
              <span>{copied ? t('tools.qrcode.export.copied') : t('tools.qrcode.scanner.copy_result')}</span>
            </Button>

            <Button variant="primary" size="sm" block onClick={handleSendToGenerator} icon={<Sparkles size={14} />}>
              {t('tools.qrcode.scanner.send_to_generator')}
            </Button>

            <Button variant="secondary" size="sm" block onClick={handleSendToCompare} icon={<Compass size={14} />}>
              {t('tools.qrcode.scanner.send_to_compare')}
            </Button>

            <Button variant="subtle" size="sm" block onClick={handleRescan} icon={<RotateCcw size={14} />}>
              {t('tools.qrcode.scanner.rescan')}
            </Button>
          </div>
        </div>
      ) : scanError ? (
        <div role="alert" className="flex flex-col items-center justify-center py-12 text-center text-xs text-[var(--danger)]">
          <ScanLine size={32} className="mb-2 opacity-40" />
          <p>{scanError}</p>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-[var(--text-tertiary)]">
          <ScanLine size={32} className="mb-2 opacity-40" />
          <p>{t('tools.qrcode.scanner.no_result')}</p>
        </div>
      )}
    </div>
  )

  return (
    <div className="flex h-full flex-col overflow-y-auto p-4 sm:p-6 lg:p-8">
      <div className="mx-auto w-full max-w-5xl space-y-6">
        {/* Header with Mode Switcher */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-[var(--border-subtle)] pb-4">
          <div>
            <h2 className="text-xl font-bold text-[var(--text-primary)]">
              {t('tools.qrcode.scanner.title')}
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              {t('tools.qrcode.scanner.subtitle')}
            </p>
          </div>

          <div
            role="tablist"
            aria-label={t('tools.qrcode.scanner.title')}
            className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-1"
          >
            <Button
              variant={mode === 'file' ? 'primary' : 'ghost'}
              size="sm"
              role="tab"
              aria-selected={mode === 'file'}
              onClick={() => setMode('file')}
              icon={<FileImage size={14} />}
            >
              {t('tools.qrcode.scanner.mode_file')}
            </Button>
            <Button
              variant={mode === 'camera' ? 'primary' : 'ghost'}
              size="sm"
              role="tab"
              aria-selected={mode === 'camera'}
              onClick={() => setMode('camera')}
              icon={<Camera size={14} />}
            >
              {t('tools.qrcode.scanner.mode_camera')}
            </Button>
          </div>
        </div>

        {mode === 'camera' ? (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <CameraScanner
                key={cameraKey}
                onScan={(res) => {
                  setIsScanning(false)
                  setScanResult(res)
                }}
                preprocessOptions={preprocessOpts}
              />
            </div>
            <div className="space-y-4 lg:col-span-5">{resultCard}</div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Left: Upload and Viewport */}
            <div className="space-y-4 lg:col-span-7">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleFileChange}
                className="hidden"
              />

              {!uploadedImageUrl ? (
                <ImageDropZone
                  className="min-h-[300px] bg-[var(--bg-sunken)]"
                  label={t('tools.qrcode.scanner.upload_prompt')}
                  hint={t('tools.qrcode.scanner.paste_hint')}
                  onFile={showImage}
                />
              ) : (
                <div className="relative flex flex-col items-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
                  <canvas
                    ref={previewCanvasRef}
                    className="max-h-[420px] w-auto max-w-full rounded-lg object-contain shadow-xs"
                  />
                  <div className="mt-3 flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => fileInputRef.current?.click()}
                      icon={<Upload size={13} />}
                    >
                      {t('tools.qrcode.scanner.change_image')}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
                        objectUrlRef.current = null
                        setUploadedImageUrl(null)
                        setScanResult(null)
                      }}
                    >
                      {t('tools.qrcode.scanner.clear_image')}
                    </Button>
                  </div>
                </div>
              )}

              {/* Batch image recognition */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4 space-y-3">
                <input
                  ref={batchInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={handleBatchFiles}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text-secondary)]">
                    {t('tools.qrcode.scanner.batch_title')}
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={batchProgress !== null}
                      loading={batchProgress !== null}
                      onClick={() => batchInputRef.current?.click()}
                      icon={<Upload size={13} />}
                    >
                      {batchProgress
                        ? t('tools.qrcode.scanner.batch_progress', {
                            current: batchProgress.current,
                            total: batchProgress.total,
                          })
                        : t('tools.qrcode.scanner.batch_select')}
                    </Button>
                    {batchRows.length > 0 && (
                      <Button
                        variant="subtle"
                        size="sm"
                        onClick={handleExportBatchCsv}
                        icon={<Download size={13} />}
                      >
                        {t('tools.qrcode.scanner.batch_export_csv')}
                      </Button>
                    )}
                  </div>
                </div>
                {batchRows.length > 0 && (
                  <div className="max-h-56 overflow-auto rounded-lg border border-[var(--border-subtle)]">
                    <table className="w-full text-left text-[length:var(--text-11)]">
                      <thead className="bg-[var(--bg-inset)] text-[var(--text-tertiary)]">
                        <tr>
                          <th className="px-2 py-1.5">{t('tools.qrcode.scanner.batch_col_file')}</th>
                          <th className="px-2 py-1.5">{t('tools.qrcode.scanner.batch_col_result')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {batchRows.map((row, index) => (
                          <tr key={`${row.filename}-${index}`} className="border-t border-[var(--border-subtle)]">
                            <td className="max-w-[140px] truncate px-2 py-1.5 text-[var(--text-secondary)]">{row.filename}</td>
                            <td className="break-all px-2 py-1.5 font-mono text-[var(--text-primary)]">
                              {row.status === 'found'
                                ? row.text
                                : row.status === 'not_found'
                                  ? t('tools.qrcode.scanner.batch_not_found')
                                  : t('tools.qrcode.scanner.batch_error')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Preprocessing Sliders */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Sliders size={15} className="text-[var(--accent)]" />
                    <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      {t('tools.qrcode.scanner.preprocess_title')}
                    </span>
                  </div>
                  <Button
                    variant="subtle"
                    size="sm"
                    onClick={resetFilters}
                    icon={<RotateCcw size={12} />}
                  >
                    {t('tools.qrcode.scanner.reset_filters')}
                  </Button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                  <Slider
                    label={t('tools.qrcode.scanner.contrast')}
                    min={50}
                    max={200}
                    value={preprocessOpts.contrast ?? 100}
                    suffix="%"
                    onChange={(value) => setPreprocessOpts((prev) => ({ ...prev, contrast: value }))}
                  />
                  <Slider
                    label={t('tools.qrcode.scanner.brightness')}
                    min={50}
                    max={200}
                    value={preprocessOpts.brightness ?? 100}
                    suffix="%"
                    onChange={(value) => setPreprocessOpts((prev) => ({ ...prev, brightness: value }))}
                  />
                  <Slider
                    label={t('tools.qrcode.scanner.blur')}
                    min={0}
                    max={8}
                    step={0.5}
                    value={preprocessOpts.blur ?? 0}
                    suffix="px"
                    onChange={(value) => setPreprocessOpts((prev) => ({ ...prev, blur: value }))}
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                    <Switch
                      checked={Boolean(preprocessOpts.grayscale)}
                      onChange={(checked) => setPreprocessOpts((prev) => ({ ...prev, grayscale: checked }))}
                      label={t('tools.qrcode.scanner.grayscale')}
                    />
                    <span>{t('tools.qrcode.scanner.grayscale')}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Right: Results Card */}
            <div className="space-y-4 lg:col-span-5">{resultCard}</div>
          </div>
        )}
      </div>
    </div>
  )
}
