import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, LayoutGrid, Printer } from 'lucide-react'
import { PRINT_SHEET_PRESETS } from '@shared/tools/id-photo/presets'
import { BUILTIN_ID_PHOTO_SPECS } from '@shared/tools/id-photo/specs'
import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'
import { Field, Slider, Switch } from '../../../../components/form'
import { Button } from '../../../../components/primitives'
import { useUi } from '../../../../store/ui'
import { useIdPhotoStore } from '../store'
import { IdPhotoEngine } from '../engine/id-photo-engine'
import { calculatePrintLayout, renderPrintSheet } from '../engine/print-layout-engine'
import {
  encodePrintSheet,
  extensionForExportFormat,
  triggerAnchorDownload,
} from '../engine/export-format'

const PREVIEW_DPI = 110

export function IdPhotoPrintView() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const renderGeneration = useRef(0)
  const [exporting, setExporting] = useState(false)
  const [sheetFailed, setSheetFailed] = useState(false)

  const imageElement = useIdPhotoStore((s) => s.imageElement)
  const selectedSpecId = useIdPhotoStore((s) => s.selectedSpecId)
  const customSpecs = useIdPhotoStore((s) => s.customSpecs)
  const adjustOptions = useIdPhotoStore((s) => s.adjustOptions)
  const printOptions = useIdPhotoStore((s) => s.printOptions)
  const setPrintOptions = useIdPhotoStore((s) => s.setPrintOptions)
  const exportFormat = useIdPhotoStore((s) => s.exportFormat)

  const activeSpec = useMemo(
    () =>
      customSpecs.find((spec) => spec.id === selectedSpecId) ??
      BUILTIN_ID_PHOTO_SPECS.find((spec) => spec.id === selectedSpecId) ??
      BUILTIN_ID_PHOTO_SPECS[0],
    [customSpecs, selectedSpecId],
  )

  const draftWidthPx = Math.round((activeSpec.widthMm / 25.4) * PREVIEW_DPI)
  const draftHeightPx = Math.round((activeSpec.heightMm / 25.4) * PREVIEW_DPI)

  const layout = useMemo(
    () => calculatePrintLayout(activeSpec.widthMm, activeSpec.heightMm, printOptions),
    [activeSpec.widthMm, activeSpec.heightMm, printOptions],
  )
  const draftOptions = useMemo(() => ({ ...printOptions, dpi: PREVIEW_DPI }), [printOptions])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    if (!imageElement || !layout.fits) {
      renderGeneration.current += 1
      canvas.width = 0
      canvas.height = 0
      setSheetFailed(false)
      return
    }

    const generation = ++renderGeneration.current
    setSheetFailed(false)
    const engine = new IdPhotoEngine(activeSpec, adjustOptions)

    engine
      .renderCanvas(imageElement, draftWidthPx, draftHeightPx)
      .then((photoCanvas) => {
        if (generation !== renderGeneration.current) return
        const sheetCanvas = renderPrintSheet(
          photoCanvas,
          draftOptions,
          activeSpec.widthMm,
          activeSpec.heightMm,
        )
        canvas.width = sheetCanvas.width
        canvas.height = sheetCanvas.height
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          setSheetFailed(true)
          return
        }
        ctx.drawImage(sheetCanvas, 0, 0)
        setSheetFailed(false)
      })
      .catch(() => {
        if (generation !== renderGeneration.current) return
        setSheetFailed(true)
      })
    return () => {
      renderGeneration.current += 1
    }
  }, [imageElement, activeSpec, adjustOptions, draftOptions, layout, draftWidthPx, draftHeightPx])

  const handleDownloadSheet = async () => {
    if (!imageElement || !layout.fits) return
    setExporting(true)
    try {
      const engine = new IdPhotoEngine(activeSpec, adjustOptions)
      const photoCanvas = await engine.renderCanvas(imageElement)
      const sheetCanvas = renderPrintSheet(
        photoCanvas,
        printOptions,
        activeSpec.widthMm,
        activeSpec.heightMm,
      )

      const dataUrl = encodePrintSheet(sheetCanvas, exportFormat, 0.95)
      triggerAnchorDownload(
        dataUrl,
        `print-sheet-${printOptions.paperSize}-${Date.now()}.${extensionForExportFormat(exportFormat)}`,
      )

      useUi.getState().toast({
        title: t('tools.id_photo.print.download_btn'),
        tone: 'success',
      })
    } catch {
      useUi.getState().toast({
        title: t('tools.id_photo.export.save_error'),
        tone: 'danger',
      })
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
      {/* Left Settings Panel */}
      <div className="flex w-full lg:w-[380px] xl:w-[420px] shrink-0 flex-col gap-4 p-4 lg:p-6 overflow-y-auto border-b lg:border-b-0 lg:border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)]/20">
        <div className="flex items-center gap-2 pb-2 border-b border-[var(--border-subtle)]">
          <Printer size={18} className="text-[var(--accent)]" aria-hidden />
          <h3 className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
            {t('tools.id_photo.print.title')}
          </h3>
        </div>

        {/* Paper Size Selector */}
        <div className="flex flex-col gap-2">
          <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {t('tools.id_photo.print.paper_select')}
          </span>
          <div className="grid grid-cols-3 gap-2" role="group" aria-label={t('tools.id_photo.print.paper_select')}>
            {PRINT_SHEET_PRESETS.map((p) => {
              const isSelected = printOptions.paperSize === p.id
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setPrintOptions({ paperSize: p.id })}
                  className={cn(
                    'flex flex-col items-center justify-center gap-1 rounded-[var(--r-md)] border p-2.5 text-center',
                    'transition-[border-color,background-color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
                    isSelected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] shadow-sm'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-base)] hover:bg-[var(--bg-hover)]',
                  )}
                >
                  <span className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
                    {t(p.nameKey)}
                  </span>
                  <span className="text-[length:var(--text-10)] text-[var(--text-tertiary)] font-mono">
                    {p.widthMm}×{p.heightMm}{t('tools.id_photo.unit.mm')}
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Orientation */}
        <div className="flex flex-col gap-2">
          <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {t('tools.id_photo.print.orientation_label')}
          </span>
          <div className="flex items-center gap-2" role="group" aria-label={t('tools.id_photo.print.orientation_label')}>
            <button
              type="button"
              aria-pressed={printOptions.orientation === 'portrait'}
              onClick={() => setPrintOptions({ orientation: 'portrait' })}
              className={cn(
                'flex-1 rounded-[var(--r-md)] border py-1.5 text-[length:var(--text-12)] font-medium',
                printOptions.orientation === 'portrait'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-on-soft)] font-semibold'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)]',
              )}
            >
              {t('tools.id_photo.print.orientation_portrait')}
            </button>
            <button
              type="button"
              aria-pressed={printOptions.orientation === 'landscape'}
              onClick={() => setPrintOptions({ orientation: 'landscape' })}
              className={cn(
                'flex-1 rounded-[var(--r-md)] border py-1.5 text-[length:var(--text-12)] font-medium',
                printOptions.orientation === 'landscape'
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-on-soft)] font-semibold'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)]',
              )}
            >
              {t('tools.id_photo.print.orientation_landscape')}
            </button>
          </div>
        </div>

        {/* Guides switch */}
        <div className="flex items-center justify-between rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-3">
          <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {t('tools.id_photo.print.crop_marks')}
          </span>
          <Switch
            checked={printOptions.showCropMarks}
            label={t('tools.id_photo.print.crop_marks')}
            onChange={(checked: boolean) => setPrintOptions({ showCropMarks: checked })}
          />
        </div>

        {/* Spacing & Margin Sliders */}
        <Field label={t('tools.id_photo.print.gap_label')}>
          <Slider
            min={0}
            max={8}
            step={1}
            suffix={t('tools.id_photo.unit.mm')}
            value={printOptions.gapMm}
            onChange={(val) => setPrintOptions({ gapMm: val })}
          />
        </Field>

        <Field label={t('tools.id_photo.print.margin_label')}>
          <Slider
            min={2}
            max={15}
            step={1}
            suffix={t('tools.id_photo.unit.mm')}
            value={printOptions.marginMm}
            onChange={(val) => setPrintOptions({ marginMm: val })}
          />
        </Field>

        {/* Download Button */}
        <div className="pt-2">
          <Button
            variant="primary"
            disabled={!imageElement || exporting || !layout.fits}
            onClick={handleDownloadSheet}
            className="w-full"
          >
            <Download size={15} className="mr-1.5" aria-hidden />
            <span>{t('tools.id_photo.print.download_btn')}</span>
          </Button>
        </div>
      </div>

      {/* Right Print Preview Canvas */}
      <div className="flex flex-1 flex-col items-center justify-center p-6 bg-[var(--bg-base)] min-h-[420px]">
        {!imageElement ? (
          <div className="flex flex-col items-center justify-center gap-2 text-center text-[var(--text-tertiary)]">
            <LayoutGrid size={36} aria-hidden />
            <p className="text-[length:var(--text-13)]">
              {t('tools.id_photo.preview.empty_desc')}
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3">
            <canvas
              ref={canvasRef}
              role="img"
              aria-label={t('tools.id_photo.print.title')}
              className="max-h-[420px] w-auto max-w-full rounded-[var(--r-sm)] shadow-[var(--shadow-pop)]"
            />
            {sheetFailed && (
              <p className="text-[length:var(--text-12)] font-medium text-[var(--danger)]">
                {t('tools.id_photo.preview.render_failed')}
              </p>
            )}
            <div className="flex items-center gap-2 rounded-full bg-[var(--bg-sunken)] px-3 py-1 text-[length:var(--text-11)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
              <span>{layout.rows} × {layout.cols}</span>
              <span>•</span>
              <span className="font-semibold text-[var(--accent-on-soft)]">
                {t('tools.id_photo.print.preview_summary', { count: layout.totalCount })}
              </span>
            </div>

            {!layout.fits && (
              <p className="max-w-[420px] text-center text-[length:var(--text-12)] font-medium text-[var(--danger)]">
                {t('tools.id_photo.print.not_fit')}
              </p>
            )}

            {layout.dpiReduced && (
              <p className="text-[length:var(--text-11)] text-[var(--warning)]">
                {t('tools.id_photo.print.dpi_reduced', { dpi: layout.dpi })}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
