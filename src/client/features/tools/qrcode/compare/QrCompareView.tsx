import React, { useEffect, useRef, useState, type RefObject } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Compass,
  Download,
  Grid,
  Layers,
  Sparkles,
} from 'lucide-react'
import { t } from '../../../../lib/i18n'
import { useQrCodeStore, useQrPayload } from '../store'
import { useUi } from '../../../../store/ui'
import { QrEngine } from '../engine/qr-engine'
import { ImageDropZone } from '../ImageDropZone'
import { Button } from '../../../../components/primitives'
import { Select, Slider } from '../../../../components/form'
import { GridAlignModal } from './GridAlignModal'
import {
  compareSegments,
  generateControlNetMask,
  segmentImageFromDataUrl,
  type DiffResult,
} from './diff-engine'

export const QrCompareView: React.FC = () => {
  const [aiImageUrl, setAiImageUrl] = useState<string | null>(null)
  const [refImageUrl, setRefImageUrl] = useState<string | null>(null)
  const [gridSize, setGridSize] = useState<number>(29)
  const [marginSize, setMarginSize] = useState<number>(2)
  const diffThreshold = 30

  const [blendMode, setBlendMode] = useState<GlobalCompositeOperation>('difference')
  const [overlayOpacity, setOverlayOpacity] = useState<number>(0.85)
  const [highlightMismatches, setHighlightMismatches] = useState<boolean>(true)

  const [diffResult, setDiffResult] = useState<DiffResult | null>(null)
  const [isProcessing, setIsProcessing] = useState<boolean>(false)
  const [alignModalOpen, setAlignModalOpen] = useState<boolean>(false)
  const [compareError, setCompareError] = useState<string | null>(null)

  const displayCanvasRef = useRef<HTMLCanvasElement>(null)
  const aiUrlRef = useRef<string | null>(null)
  const refUrlRef = useRef<string | null>(null)
  const showFile = (slot: RefObject<string | null>, setUrl: (url: string) => void) => (file: File) => {
    if (slot.current) URL.revokeObjectURL(slot.current)
    const url = URL.createObjectURL(file)
    slot.current = url
    setUrl(url)
  }
  const clearFile = (slot: RefObject<string | null>, setUrl: (url: string | null) => void) => () => {
    if (slot.current) URL.revokeObjectURL(slot.current)
    slot.current = null
    setUrl(null)
  }
  useEffect(
    () => () => {
      for (const url of [aiUrlRef.current, refUrlRef.current]) {
        if (url) URL.revokeObjectURL(url)
      }
    },
    []
  )

  const payload = useQrPayload()
  const options = useQrCodeStore((s) => s.options)

  // Use current generator QR as initial reference QR if empty
  const handleUseCurrentGeneratorAsRef = async () => {
    if (!payload.trim()) {
      useUi.getState().toast({ title: t('tools.qrcode.compare.no_content'), tone: 'danger' })
      return
    }
    try {
      const engine = new QrEngine(options, payload)
      const canvas = await engine.renderCanvas(800, 800)
      setRefImageUrl(canvas.toDataURL('image/png'))
    } catch {
      useUi.getState().toast({ title: t('tools.qrcode.preview.render_error'), tone: 'danger' })
    }
  }

  // Segment and compare whenever images or grid sizes change
  useEffect(() => {
    if (!aiImageUrl || !refImageUrl) {
      setDiffResult(null)
      setCompareError(null)
      return
    }

    let isMounted = true
    setIsProcessing(true)
    setCompareError(null)

    async function runDiff() {
      try {
        const [aiSegs, refSegs] = await Promise.all([
          segmentImageFromDataUrl(aiImageUrl!, gridSize),
          segmentImageFromDataUrl(refImageUrl!, gridSize),
        ])

        if (!isMounted) return

        const diff = compareSegments(aiSegs, refSegs, gridSize, marginSize, diffThreshold)
        setDiffResult(diff)
      } catch (error) {
        if (!isMounted) return
        setDiffResult(null)
        setCompareError(t('tools.qrcode.compare.load_error'))
        useUi.getState().toast({
          title: t('tools.qrcode.compare.load_error'),
          tone: 'danger',
        })
        // Kept for debugging in the console only; the reader sees the toast and inline alert above.
        console.warn('[qrcode/compare] diff failed', error)
      } finally {
        if (isMounted) setIsProcessing(false)
      }
    }

    runDiff()

    return () => {
      isMounted = false
    }
  }, [aiImageUrl, refImageUrl, gridSize, marginSize, diffThreshold])

  // Render composite display canvas
  useEffect(() => {
    if (!aiImageUrl || !displayCanvasRef.current) return

    const canvas = displayCanvasRef.current
    const ctx = canvas.getContext('2d')!
    const size = 500
    canvas.width = size
    canvas.height = size

    const imgAi = new Image()
    imgAi.crossOrigin = 'anonymous'
    imgAi.src = aiImageUrl
    imgAi.onerror = () => {
      setCompareError(t('tools.qrcode.compare.load_error'))
      useUi.getState().toast({ title: t('tools.qrcode.compare.load_error'), tone: 'danger' })
    }
    imgAi.onload = () => {
      ctx.clearRect(0, 0, size, size)
      ctx.drawImage(imgAi, 0, 0, size, size)

      if (refImageUrl) {
        const imgRef = new Image()
        imgRef.crossOrigin = 'anonymous'
        imgRef.src = refImageUrl
        imgRef.onerror = () => {
          setCompareError(t('tools.qrcode.compare.load_error'))
        }
        imgRef.onload = () => {
          ctx.save()
          ctx.globalAlpha = overlayOpacity
          ctx.globalCompositeOperation = blendMode
          ctx.drawImage(imgRef, 0, 0, size, size)
          ctx.restore()

          // Draw highlight boxes on mismatches
          if (highlightMismatches && diffResult) {
            const cellSize = size / gridSize
            ctx.lineWidth = 1.5

            ctx.strokeStyle = '#ef4444' // Red for dark mismatches
            for (const m of diffResult.mismatchDark) {
              ctx.strokeRect(m.x * cellSize + 1, m.y * cellSize + 1, cellSize - 2, cellSize - 2)
            }

            ctx.strokeStyle = '#3b82f6' // Blue for light mismatches
            for (const m of diffResult.mismatchLight) {
              ctx.strokeRect(m.x * cellSize + 1, m.y * cellSize + 1, cellSize - 2, cellSize - 2)
            }
          }
        }
      }
    }
  }, [aiImageUrl, refImageUrl, blendMode, overlayOpacity, highlightMismatches, diffResult, gridSize])

  const downloadControlNetMask = (type: 'mask' | 'correction') => {
    if (!diffResult) return
    const maskCanvas = generateControlNetMask(diffResult, gridSize, type)
    const a = document.createElement('a')
    a.href = maskCanvas.toDataURL('image/png')
    a.download = `controlnet-${type}-${Date.now()}.png`
    // Firefox only starts a download for anchors attached to the document.
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto p-4 sm:p-6 lg:p-8">
      <div className="mx-auto w-full max-w-5xl space-y-6">
        {/* Header */}
        <div className="border-b border-[var(--border-subtle)] pb-4">
          <div className="flex items-center gap-2">
            <Compass size={22} className="text-[var(--accent)]" />
            <h2 className="text-xl font-bold text-[var(--text-primary)]">
              {t('tools.qrcode.compare.title')}
            </h2>
          </div>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            {t('tools.qrcode.compare.subtitle')}
          </p>
        </div>

        {/* Upload Panels Row */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {/* AI Image Upload */}
          <div className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
            <div className="flex items-center justify-between">
              <span className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
                {t('tools.qrcode.compare.ai_image_label')}
              </span>
              {aiImageUrl && (
                <Button variant="subtle" size="sm" onClick={clearFile(aiUrlRef, setAiImageUrl)}>
                  {t('tools.qrcode.scanner.clear_image')}
                </Button>
              )}
            </div>

            {aiImageUrl ? (
              <div className="relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-[var(--r-md)] bg-[var(--bg-inset)]">
                <img
                  src={aiImageUrl}
                  alt={t('tools.qrcode.compare.ai_image_label')}
                  className="h-full w-full object-contain"
                />
              </div>
            ) : (
              <ImageDropZone
                className="aspect-square"
                label={t('tools.qrcode.compare.upload_ai_prompt')}
                onFile={showFile(aiUrlRef, setAiImageUrl)}
              />
            )}
          </div>

          {/* Reference QR Upload / Generator Hook */}
          <div className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">

            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                {t('tools.qrcode.compare.reference_qr_label')}
              </span>
              <div className="flex items-center gap-2">
                <Button variant="subtle" size="sm" onClick={handleUseCurrentGeneratorAsRef} icon={<Sparkles size={12} />}>
                  {t('tools.qrcode.compare.use_current')}
                </Button>
              </div>
            </div>

            {refImageUrl ? (
              <div className="relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-[var(--r-md)] bg-[var(--bg-inset)]">
                <img
                  src={refImageUrl}
                  alt={t('tools.qrcode.compare.reference_qr_label')}
                  className="h-full w-full object-contain"
                />
                <Button
                  className="absolute right-2 bottom-2"
                  variant="secondary"
                  size="sm"
                  onClick={clearFile(refUrlRef, setRefImageUrl)}
                >
                  {t('tools.qrcode.scanner.clear_image')}
                </Button>
              </div>
            ) : (
              <ImageDropZone
                className="aspect-square"
                label={t('tools.qrcode.compare.upload_ref_prompt')}
                onFile={showFile(refUrlRef, setRefImageUrl)}
              />
            )}
          </div>
        </div>

        {/* Diagnostics & Comparison Workspace */}
        {aiImageUrl && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Viewport Canvas */}
            <div className="space-y-4 lg:col-span-7">
              <div className="flex flex-col items-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
                <canvas
                  ref={displayCanvasRef}
                  role="img"
                  aria-label={t('tools.qrcode.compare.canvas_label')}
                  className="max-h-[420px] w-auto max-w-full rounded-lg object-contain shadow-xs bg-[var(--media-stage)]"
                />

                <div className="mt-4 flex w-full flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3 text-xs">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setAlignModalOpen(true)}
                    icon={<Grid size={14} className="text-[var(--accent)]" />}
                  >
                    {t('tools.qrcode.compare.align_grid')}
                  </Button>

                  <div className="flex items-center gap-4">
                    <label className="flex cursor-pointer items-center gap-1.5 text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={highlightMismatches}
                        onChange={(e) => setHighlightMismatches(e.target.checked)}
                        className="rounded accent-[var(--accent)]"
                      />
                      <span>{t('tools.qrcode.compare.highlight_mismatches')}</span>
                    </label>
                  </div>
                </div>
              </div>

              {/* Blend Mode & Opacity Controls */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Layers size={15} className="text-[var(--accent)]" />
                    <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      {t('tools.qrcode.compare.blend_controls')}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <span className="text-xs text-[var(--text-secondary)]">
                      {t('tools.qrcode.compare.blend_mode')}
                    </span>
                    <Select
                      aria-label={t('tools.qrcode.compare.blend_mode')}
                      value={blendMode}
                      onChange={(e) => setBlendMode(e.target.value as GlobalCompositeOperation)}
                      className="h-8 w-full px-2.5 py-1.5 text-xs"
                    >
                      <option value="difference">{t('tools.qrcode.compare.blend_difference')}</option>
                      <option value="source-over">{t('tools.qrcode.compare.blend_normal')}</option>
                      <option value="multiply">{t('tools.qrcode.compare.blend_multiply')}</option>
                      <option value="screen">{t('tools.qrcode.compare.blend_screen')}</option>
                      <option value="overlay">{t('tools.qrcode.compare.blend_overlay')}</option>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-xs text-[var(--text-secondary)]">
                      <span>{t('tools.qrcode.compare.opacity')}</span>
                      <span>{Math.round(overlayOpacity * 100)}%</span>
                    </div>
                    <Slider
                      label={t('tools.qrcode.compare.opacity')}
                      min={0}
                      max={1}
                      step={0.05}
                      value={overlayOpacity}
                      onChange={(value) => setOverlayOpacity(value)}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Diagnostics Stats and Mask Exports */}
            <div className="space-y-4 lg:col-span-5">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-5 space-y-4 shadow-sm">
                <h3 className="text-sm font-semibold text-[var(--text-primary)] border-b border-[var(--border-subtle)] pb-3">
                  {t('tools.qrcode.compare.diagnostics_title')}
                </h3>

                {isProcessing ? (
                  <div className="flex items-center justify-center py-8 text-xs text-[var(--text-tertiary)]">
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-[var(--accent)] border-t-transparent mr-2" />
                    <span>{t('common.loading')}</span>
                  </div>
                ) : compareError ? (
                  <div role="alert" className="flex items-center gap-2 rounded-lg border border-[var(--danger)]/30 bg-[var(--bg-inset)] p-3 text-xs text-[var(--danger)]">
                    <AlertCircle size={16} />
                    <span>{compareError}</span>
                  </div>
                ) : diffResult ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between rounded-lg bg-[var(--bg-inset)] p-3">
                      <div>
                        <span className="text-xs text-[var(--text-tertiary)]">
                          {t('tools.qrcode.compare.scanability')}
                        </span>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          {diffResult.scanabilityScore >= 75 ? (
                            <CheckCircle2 size={16} className="text-success" />
                          ) : (
                            <AlertCircle size={16} className="text-warning" />
                          )}
                          <span className="font-bold text-sm text-[var(--text-primary)]">
                            {diffResult.scanabilityScore}%
                          </span>
                        </div>
                      </div>

                      <div className="text-right">
                        <span className="text-xs text-[var(--text-tertiary)]">
                          {t('tools.qrcode.compare.mismatch_count')}
                        </span>
                        <p className="font-mono text-[length:var(--text-14)] font-bold text-danger mt-0.5">
                          {diffResult.mismatchCount}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded border border-[var(--border-subtle)] p-2">
                        <span className="text-[var(--text-tertiary)]">
                          {t('tools.qrcode.compare.mismatch_dark')}
                        </span>
                        <p className="font-mono font-medium text-danger mt-0.5">
                          {diffResult.mismatchDark.length}
                        </p>
                      </div>
                      <div className="rounded border border-[var(--border-subtle)] p-2">
                        <span className="text-[var(--text-tertiary)]">
                          {t('tools.qrcode.compare.mismatch_light')}
                        </span>
                        <p className="font-mono font-medium text-[var(--accent)] mt-0.5">
                          {diffResult.mismatchLight.length}
                        </p>
                      </div>
                    </div>

                    {/* ControlNet Mask Export Actions */}
                    <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                      <span className="text-xs font-semibold text-[var(--text-secondary)]">
                        {t('tools.qrcode.compare.export_sd_masks')}
                      </span>

                      <Button
                        variant="secondary"
                        size="sm"
                        block
                        onClick={() => downloadControlNetMask('mask')}
                        icon={<Download size={14} />}
                      >
                        {t('tools.qrcode.compare.export_inpaint_mask')}
                      </Button>

                      <Button
                        variant="secondary"
                        size="sm"
                        block
                        onClick={() => downloadControlNetMask('correction')}
                        icon={<Download size={14} />}
                      >
                        {t('tools.qrcode.compare.export_correction_map')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-6 text-xs text-[var(--text-tertiary)]">
                    {t('tools.qrcode.compare.ready_prompt')}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        <GridAlignModal
          open={alignModalOpen}
          imageUrl={aiImageUrl || ''}
          initialGridSize={gridSize}
          initialMarginSize={marginSize}
          onClose={() => setAlignModalOpen(false)}
          onApply={(g, m) => {
            setGridSize(g)
            setMarginSize(m)
            setAlignModalOpen(false)
          }}
        />
      </div>
    </div>
  )
}
