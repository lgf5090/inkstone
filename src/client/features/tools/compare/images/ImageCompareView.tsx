/**
 * Two images compared as pictures.
 *
 * Four ways to look at the same pair: side by side, blended, as a mask of the pixels that differ,
 * and behind a movable seam. The diff is computed on a downscaled copy — the highlight a reader
 * needs is "where", not "every one of four million pixels" — so a phone photo pair does not allocate
 * two full-resolution buffers twice. Differing image sizes are laid out under an explicit alignment
 * so the diff still answers something useful instead of refusing.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Download, Image as ImageIcon, RotateCcw, Upload, X } from 'lucide-react'
import { ASSET_LIMITS, IMAGE_LIMITS, type ImageViewMode } from '@shared/tools/compare/types'
import { diffPercent, diffPixels, imageDimensionsFromHeader, imageSizeAllowed, type ImageAlign, type PixelDiff } from '@shared/tools/compare/image'
import { formatBytes } from '@shared/byte-format'
import { Button, IconButton } from '../../../../components/primitives'
import { Slider } from '../../../../components/form'
import { Tabs } from '../../../../components/tabs'
import { Tooltip } from '../../../../components/overlay'
import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'
import { useUi } from '../../../../store/ui'
import { compareApi } from '../api'
import { useCompareStore } from '../store'
import { SaveDialog } from '../components/SaveDialog'
import { downloadBlob, safeFilename } from '../lib/download'
import { useDebouncedValue } from '../lib/use-debounced'
import { useRecordRun } from '../lib/use-record-run'

interface ImageSide {
  file: File
  url: string
  width: number
  height: number
}

interface SampleReading {
  x: number
  y: number
  left: [number, number, number, number] | null
  right: [number, number, number, number] | null
}

async function openImage(file: File): Promise<ImageSide> {
  if (file.size > ASSET_LIMITS.image) throw new Error('too-large')
  const headerBytes = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer())
  const header = imageDimensionsFromHeader(headerBytes)
  if (header && !imageSizeAllowed(header, IMAGE_LIMITS.maxEdge, IMAGE_LIMITS.maxPixels)) {
    throw new Error('too-large-pixels')
  }
  const bitmap = await createImageBitmap(file)
  const width = bitmap.width
  const height = bitmap.height
  if (!imageSizeAllowed({ width, height }, IMAGE_LIMITS.maxEdge, IMAGE_LIMITS.maxPixels)) {
    bitmap.close()
    throw new Error('too-large-pixels')
  }
  const side: ImageSide = { file, url: URL.createObjectURL(file), width, height }
  bitmap.close()
  return side
}

/** Common canvas and per-side draw boxes for two images under an alignment mode. */
function layoutFor(left: ImageSide, right: ImageSide, align: ImageAlign) {
  const width = Math.max(left.width, right.width)
  const height = Math.max(left.height, right.height)
  const box = (side: ImageSide) => {
    if (side.width === width && side.height === height) return { x: 0, y: 0, w: width, h: height }
    if (align === 'topleft') return { x: 0, y: 0, w: side.width, h: side.height }
    if (align === 'center') return { x: Math.round((width - side.width) / 2), y: Math.round((height - side.height) / 2), w: side.width, h: side.height }
    const scale = Math.min(width / side.width, height / side.height)
    const w = Math.max(1, Math.round(side.width * scale))
    const h = Math.max(1, Math.round(side.height * scale))
    return { x: Math.round((width - w) / 2), y: Math.round((height - h) / 2), w, h }
  }
  return { width, height, left: box(left), right: box(right) }
}

function samplePixel(image: HTMLImageElement | null, x: number, y: number): [number, number, number, number] | null {
  if (!image || !image.complete || image.naturalWidth === 0) return null
  if (x < 0 || y < 0 || x >= image.naturalWidth || y >= image.naturalHeight) return null
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  context.drawImage(image, x, y, 1, 1, 0, 0, 1, 1)
  const data = context.getImageData(0, 0, 1, 1).data
  return [data[0]!, data[1]!, data[2]!, data[3]!]
}

export function ImageCompareView() {
  const [left, setLeft] = useState<ImageSide | null>(null)
  const [right, setRight] = useState<ImageSide | null>(null)
  const [mode, setMode] = useState<ImageViewMode>('side_by_side')
  const [opacity, setOpacity] = useState(50)
  const [seam, setSeam] = useState(50)
  const [zoom, setZoom] = useState(100)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [tolerance, setTolerance] = useState<number>(IMAGE_LIMITS.defaultTolerance)
  const [align, setAlign] = useState<ImageAlign>('fit')
  const [diff, setDiff] = useState<PixelDiff | null>(null)
  const [diffSize, setDiffSize] = useState<{ width: number, height: number } | null>(null)
  const [computing, setComputing] = useState(false)
  const [reading, setReading] = useState<SampleReading | null>(null)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const dragRef = useRef<{ x: number, y: number, panX: number, panY: number } | null>(null)
  const diffCanvas = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const sliderBoxRef = useRef<HTMLDivElement>(null)
  const imageCache = useRef<{ left: HTMLImageElement | null, right: HTMLImageElement | null }>({ left: null, right: null })
  const tokens = useRef({ left: 0, right: 0 })
  const replaceInputs = useRef<{ left: HTMLInputElement | null, right: HTMLInputElement | null }>({ left: null, right: null })
  const pendingImages = useCompareStore((s) => s.pendingImages)
  const setPendingImages = useCompareStore((s) => s.setPendingImages)
  const debouncedTolerance = useDebouncedValue(tolerance, 150)

  const loadSide = useCallback(async (side: 'left' | 'right', file: File) => {
    const token = ++tokens.current[side]
    try {
      const opened = await openImage(file)
      if (tokens.current[side] !== token) {
        URL.revokeObjectURL(opened.url)
        return
      }
      if (side === 'left') setLeft(opened)
      else setRight(opened)
    } catch (error) {
      if (tokens.current[side] !== token) return
      const message = error instanceof Error && error.message === 'too-large'
        ? t('tools.compare.text.file_too_large')
        : error instanceof Error && error.message === 'too-large-pixels'
          ? t('tools.compare.image.too_large_pixels')
          : t('tools.compare.image.load_failed')
      useUi.getState().toast({ title: message, tone: 'danger' })
    }
  }, [])

  const clearSide = (side: 'left' | 'right') => {
    tokens.current[side] += 1
    if (side === 'left') setLeft(null)
    else setRight(null)
  }

  // Files handed over from the file or directory screen open here without asking again.
  useEffect(() => {
    if (!pendingImages) return
    if (pendingImages.left) void loadSide('left', pendingImages.left)
    if (pendingImages.right) void loadSide('right', pendingImages.right)
    setPendingImages(null)
  }, [pendingImages, loadSide, setPendingImages])

  useEffect(() => {
    let cancelled = false
    setDiff(null)
    setDiffSize(null)
    setComputing(Boolean(left && right))
    if (!left || !right) return
    const layout = layoutFor(left, right, align)
    const scale = Math.min(1, IMAGE_LIMITS.diffSampleEdge / Math.max(layout.width, layout.height))
    const width = Math.max(1, Math.round(layout.width * scale))
    const height = Math.max(1, Math.round(layout.height * scale))
    void (async () => {
      const [leftBitmap, rightBitmap] = await Promise.all([createImageBitmap(left.file), createImageBitmap(right.file)])
      const canvasLeft = new OffscreenCanvas(width, height)
      const canvasRight = new OffscreenCanvas(width, height)
      const contextLeft = canvasLeft.getContext('2d')
      const contextRight = canvasRight.getContext('2d')
      if (!contextLeft || !contextRight) {
        leftBitmap.close()
        rightBitmap.close()
        return
      }
      contextLeft.drawImage(leftBitmap, layout.left.x * scale, layout.left.y * scale, layout.left.w * scale, layout.left.h * scale)
      contextRight.drawImage(rightBitmap, layout.right.x * scale, layout.right.y * scale, layout.right.w * scale, layout.right.h * scale)
      leftBitmap.close()
      rightBitmap.close()
      const dataLeft = contextLeft.getImageData(0, 0, width, height)
      const dataRight = contextRight.getImageData(0, 0, width, height)
      const result = diffPixels(dataLeft.data, dataRight.data, debouncedTolerance)
      if (cancelled) return
      setDiff(result)
      setDiffSize({ width, height })
      setComputing(false)
    })().catch(() => {
      if (cancelled) return
      setComputing(false)
      useUi.getState().toast({ title: t('tools.compare.image.diff_failed'), tone: 'danger' })
    })
    return () => { cancelled = true }
  }, [left, right, align, debouncedTolerance])

  useEffect(() => {
    if (mode !== 'difference' || !diff || !diffSize || !diffCanvas.current) return
    const canvas = diffCanvas.current
    canvas.width = diffSize.width
    canvas.height = diffSize.height
    const context = canvas.getContext('2d')
    if (!context) return
    const image = new ImageData(new Uint8ClampedArray(diff.mask), diffSize.width, diffSize.height)
    context.putImageData(image, 0, 0)
  }, [diff, diffSize, mode])

  useEffect(() => () => {
    if (left) URL.revokeObjectURL(left.url)
  }, [left])
  useEffect(() => () => {
    if (right) URL.revokeObjectURL(right.url)
  }, [right])

  // Cache decoded images for the 1x1 colour sampler without decoding on every pointer move.
  useEffect(() => {
    if (!left) { imageCache.current.left = null; return }
    const image = new Image()
    image.src = left.url
    imageCache.current.left = image
    return () => { if (imageCache.current.left === image) imageCache.current.left = null }
  }, [left])
  useEffect(() => {
    if (!right) { imageCache.current.right = null; return }
    const image = new Image()
    image.src = right.url
    imageCache.current.right = image
    return () => { if (imageCache.current.right === image) imageCache.current.right = null }
  }, [right])

  const mismatch = Boolean(left && right && (left.width !== right.width || left.height !== right.height))
  const both = left && right

  useRecordRun({
    kind: 'image',
    mode,
    leftName: left?.file.name ?? null,
    rightName: right?.file.name ?? null,
    leftBytes: left?.file.size ?? 0,
    rightBytes: right?.file.size ?? 0,
    identical: Boolean(diff && diff.differing === 0 && !mismatch),
    changedBlocks: diff?.differing ?? 0,
    optionsKey: `${left?.width ?? 0}x${left?.height ?? 0}|${right?.width ?? 0}x${right?.height ?? 0}|${align}|${debouncedTolerance}|${mode}`,
  }, Boolean(both) && !computing)

  const tabs = useMemo(() => ([
    { id: 'side_by_side' as ImageViewMode, label: t('tools.compare.image.mode.side_by_side') },
    { id: 'overlay' as ImageViewMode, label: t('tools.compare.image.mode.overlay') },
    { id: 'difference' as ImageViewMode, label: t('tools.compare.image.mode.difference') },
    { id: 'slider' as ImageViewMode, label: t('tools.compare.image.mode.slider') },
  ]), [])

  const save = async (name: string) => {
    if (!left || !right) return
    setSaving(true)
    try {
      const [leftAsset, rightAsset] = await Promise.all([
        compareApi.uploadAsset('image', left.file),
        compareApi.uploadAsset('image', right.file),
      ])
      await compareApi.createProject({
        name,
        kind: 'image',
        left_label: left.file.name,
        right_label: right.file.name,
        summary: {
          image: {
            width: left.width,
            height: left.height,
            differing: diff?.differing ?? 0,
            total: diff?.total ?? Math.max(left.width * left.height, right.width * right.height),
            ...(mismatch ? { sizeMismatch: true } : {}),
          },
        },
        left_asset_id: leftAsset.id,
        right_asset_id: rightAsset.id,
      })
      useUi.getState().toast({ title: t('tools.compare.save.saved'), tone: 'success' })
      setSaveOpen(false)
    } catch {
      useUi.getState().toast({ title: t('tools.compare.save.failed'), tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }

  const exportDiff = () => {
    if (!diff || !diffSize || !left) return
    const canvas = document.createElement('canvas')
    canvas.width = diffSize.width
    canvas.height = diffSize.height
    const context = canvas.getContext('2d')
    if (!context) return
    context.putImageData(new ImageData(new Uint8ClampedArray(diff.mask), diffSize.width, diffSize.height), 0, 0)
    canvas.toBlob((blob) => {
      if (!blob) {
        useUi.getState().toast({ title: t('tools.compare.image.export_failed'), tone: 'danger' })
        return
      }
      const stem = left.file.name.replace(/\.[^.]+$/, '')
      downloadBlob(safeFilename(`${stem}-diff`, 'comparison-diff', '.png'), blob, 'image/png')
    }, 'image/png')
  }

  const beginPan = (event: ReactPointerEvent) => {
    if (zoom <= 100 || mode === 'slider') return
    dragRef.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const movePan = (event: ReactPointerEvent) => {
    const start = dragRef.current
    if (!start) return
    setPan({ x: start.panX + (event.clientX - start.x), y: start.panY + (event.clientY - start.y) })
  }
  const endPan = (event: ReactPointerEvent) => {
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const updateSeamFromEvent = (event: ReactPointerEvent) => {
    const box = sliderBoxRef.current?.getBoundingClientRect()
    if (!box || box.width <= 0) return
    const percent = ((event.clientX - box.left) / box.width) * 100
    setSeam(Math.max(0, Math.min(100, Math.round(percent))))
  }
  const sliderPointerDown = (event: ReactPointerEvent) => {
    if (mode !== 'slider') return
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    updateSeamFromEvent(event)
  }
  const sliderPointerMove = (event: ReactPointerEvent) => {
    if (mode !== 'slider' || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    updateSeamFromEvent(event)
  }
  const sliderPointerUp = (event: ReactPointerEvent) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const readSample = (event: ReactPointerEvent) => {
    if (!left || !right || !stageRef.current) return
    const rect = stageRef.current.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const layout = layoutFor(left, right, align)
    const x = Math.max(0, Math.min(layout.width - 1, Math.round(((event.clientX - rect.left) / rect.width) * layout.width)))
    const y = Math.max(0, Math.min(layout.height - 1, Math.round(((event.clientY - rect.top) / rect.height) * layout.height)))
    setReading({
      x,
      y,
      left: samplePixel(imageCache.current.left, x, y),
      right: samplePixel(imageCache.current.right, x, y),
    })
  }

  const alignLabel = { fit: 'tools.compare.image.align.fit', center: 'tools.compare.image.align.center', topleft: 'tools.compare.image.align.topleft' } as const
  const formatSample = (value: [number, number, number, number] | null) => value ? `rgba(${value[0]},${value[1]},${value[2]},${(value[3] / 255).toFixed(2)})` : '—'

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-3 overflow-y-auto p-3 sm:p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{t('tools.compare.image.title')}</h2>
          <p className="mt-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('tools.compare.image.desc')}</p>
        </div>
        <div className="flex items-center gap-1.5">
          {diff && diffSize && (
            <Button size="sm" variant="ghost" onClick={exportDiff}>
              <span className="flex items-center gap-1"><Download size={13} aria-hidden="true" />{t('tools.compare.image.export_diff')}</span>
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => setSaveOpen(true)} disabled={!both}>
            {t('tools.compare.save.open')}
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs label={t('tools.compare.image.mode.label')} value={mode} onChange={setMode} items={tabs} />
        <div className="flex flex-wrap items-center gap-2">
          {both && (
            <>
              <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.compare.image.tolerance')}</span>
              <Slider value={tolerance} min={0} max={255} step={1} onChange={setTolerance} label={t('tools.compare.image.tolerance')} className="w-[110px]" />
              <span className="font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">{tolerance}</span>
            </>
          )}
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.compare.image.zoom')}</span>
          <Slider value={zoom} min={100} max={400} step={10} onChange={setZoom} suffix="%" label={t('tools.compare.image.zoom')} className="w-[130px]" />
          <Tooltip label={t('tools.compare.image.reset_view')}>
            <IconButton size="sm" label={t('tools.compare.image.reset_view')} onClick={() => { setZoom(100); setPan({ x: 0, y: 0 }); setSeam(50); setOpacity(50) }}>
              <RotateCcw size={13} />
            </IconButton>
          </Tooltip>
        </div>
      </div>

      {mode === 'overlay' && (
        <div className="flex items-center gap-3">
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.compare.image.opacity')}</span>
          <Slider value={opacity} min={0} max={100} step={1} onChange={setOpacity} suffix="%" label={t('tools.compare.image.opacity')} className="w-[200px]" />
        </div>
      )}
      {mode === 'slider' && (
        <div className="flex items-center gap-3">
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.compare.image.seam')}</span>
          <Slider value={seam} min={0} max={100} step={1} onChange={setSeam} suffix="%" label={t('tools.compare.image.seam')} className="w-[240px]" />
        </div>
      )}

      {mismatch && left && right && (
        <div className="flex flex-wrap items-center gap-2 rounded-[var(--r-sm)] border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-2 py-1 text-[length:var(--text-11)] text-[var(--warning)]">
          <span>{t('tools.compare.image.size_mismatch', { left: `${left.width}×${left.height}`, right: `${right.width}×${right.height}` })}</span>
          <span>{t('tools.compare.image.align')}</span>
          {(['fit', 'center', 'topleft'] as const).map((option) => (
            <Button
              key={option}
              size="sm"
              variant={align === option ? 'secondary' : 'ghost'}
              aria-pressed={align === option}
              onClick={() => setAlign(option)}
            >
              {t(alignLabel[option])}
            </Button>
          ))}
        </div>
      )}

      {!both ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <ImageCard label={t('tools.compare.text.left')} side={left} onFile={(file) => void loadSide('left', file)} onClear={() => clearSide('left')} />
          <ImageCard label={t('tools.compare.text.right')} side={right} onFile={(file) => void loadSide('right', file)} onClear={() => clearSide('right')} />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            <div className="flex flex-wrap items-center gap-2">
              <span>{left.file.name} · {left.width}×{left.height} · {formatBytes(left.file.size)}</span>
              <span aria-hidden="true">↔</span>
              <span>{right.file.name} · {right.width}×{right.height} · {formatBytes(right.file.size)}</span>
              {diff && diffSize && (
                <span className="text-[var(--text-secondary)]">
                  {t('tools.compare.image.pixels', { percent: diffPercent(diff), differing: diff.differing, total: diff.total })}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => replaceInputs.current.left?.click()}>{t('tools.compare.image.replace', { side: t('tools.compare.text.left') })}</Button>
              <Button size="sm" variant="ghost" onClick={() => replaceInputs.current.right?.click()}>{t('tools.compare.image.replace', { side: t('tools.compare.text.right') })}</Button>
              <input
                ref={(element) => { replaceInputs.current.left = element }}
                type="file"
                accept="image/*"
                className="hidden"
                aria-label={`${t('tools.compare.image.replace', { side: t('tools.compare.text.left') })}`}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) void loadSide('left', file)
                  event.target.value = ''
                }}
              />
              <input
                ref={(element) => { replaceInputs.current.right = element }}
                type="file"
                accept="image/*"
                className="hidden"
                aria-label={`${t('tools.compare.image.replace', { side: t('tools.compare.text.right') })}`}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) void loadSide('right', file)
                  event.target.value = ''
                }}
              />
            </div>
          </div>

          <div
            className={cn(
              'relative flex min-h-[360px] flex-1 items-center justify-center overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[repeating-conic-gradient(var(--bg-sunken)_0_25%,var(--bg-base)_0_50%)] bg-[length:20px_20px]',
              zoom > 100 && mode !== 'slider' ? 'cursor-grab active:cursor-grabbing' : 'cursor-default',
            )}
            onPointerDown={beginPan}
            onPointerMove={movePan}
            onPointerUp={endPan}
            onPointerCancel={endPan}
          >
            <div
              ref={stageRef}
              className="relative flex max-h-full max-w-full items-center justify-center"
              style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom / 100})`, transformOrigin: 'center' }}
              onPointerMove={readSample}
            >
              {mode === 'side_by_side' && (
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <img src={left.url} alt={left.file.name} className="max-h-[52vh] max-w-[45%] rounded-[var(--r-sm)] object-contain shadow-[var(--shadow-pop)]" />
                  <img src={right.url} alt={right.file.name} className="max-h-[52vh] max-w-[45%] rounded-[var(--r-sm)] object-contain shadow-[var(--shadow-pop)]" />
                </div>
              )}
              {mode === 'overlay' && (
                <div className="relative">
                  <img src={left.url} alt={left.file.name} className="max-h-[60vh] max-w-full rounded-[var(--r-sm)] object-contain shadow-[var(--shadow-pop)]" />
                  <img
                    src={right.url}
                    alt={right.file.name}
                    className="absolute inset-0 h-full w-full rounded-[var(--r-sm)] object-contain"
                    style={{ opacity: opacity / 100 }}
                  />
                </div>
              )}
              {mode === 'difference' && (
                diff && diffSize ? (
                  <canvas
                    ref={diffCanvas}
                    role="img"
                    aria-label={t('tools.compare.image.difference_canvas')}
                    className="max-h-[60vh] max-w-full rounded-[var(--r-sm)] bg-[var(--bg-base)] shadow-[var(--shadow-pop)]"
                  />
                ) : (
                  <p className="p-8 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                    {t('tools.compare.image.computing')}
                  </p>
                )
              )}
              {mode === 'slider' && (
                <div
                  ref={sliderBoxRef}
                  className="relative select-none touch-none"
                  onPointerDown={sliderPointerDown}
                  onPointerMove={sliderPointerMove}
                  onPointerUp={sliderPointerUp}
                  onPointerCancel={sliderPointerUp}
                >
                  <img src={right.url} alt={right.file.name} draggable={false} className="max-h-[60vh] max-w-full rounded-[var(--r-sm)] object-contain shadow-[var(--shadow-pop)]" />
                  <img
                    src={left.url}
                    alt={left.file.name}
                    draggable={false}
                    className="pointer-events-none absolute inset-0 h-full w-full rounded-[var(--r-sm)] object-contain"
                    style={{ clipPath: `inset(0 ${100 - seam}% 0 0)` }}
                  />
                  <div
                    role="separator"
                    aria-label={t('tools.compare.image.seam')}
                    aria-orientation="vertical"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={seam}
                    tabIndex={0}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowLeft') { event.preventDefault(); setSeam((value) => Math.max(0, value - 5)) }
                      else if (event.key === 'ArrowRight') { event.preventDefault(); setSeam((value) => Math.min(100, value + 5)) }
                    }}
                    className="absolute inset-y-0 z-10 flex w-4 -translate-x-1/2 cursor-col-resize items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    style={{ left: `${seam}%` }}
                  >
                    <span aria-hidden="true" className="h-full w-0.5 bg-[var(--accent)]" />
                  </div>
                </div>
              )}
            </div>
            {reading && (
              <div className="pointer-events-none absolute bottom-2 left-2 rounded-[var(--r-sm)] bg-[var(--bg-base)]/90 px-2 py-1 font-mono text-[length:var(--text-10-5)] text-[var(--text-secondary)] shadow-[var(--shadow-pop)]">
                {`${t('tools.compare.image.sample')} (${reading.x}, ${reading.y}) · L ${formatSample(reading.left)} · R ${formatSample(reading.right)}`}
              </div>
            )}
          </div>
        </>
      )}

      <SaveDialog
        open={saveOpen}
        defaultName={left && right ? `${left.file.name} ↔ ${right.file.name}` : t('tools.compare.save.default_name')}
        busy={saving}
        onClose={() => setSaveOpen(false)}
        onSave={(name) => void save(name)}
      />
    </div>
  )
}

function ImageCard({ label, side, onFile, onClear }: {
  label: string
  side: ImageSide | null
  onFile: (file: File) => void
  onClear: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  return (
    <section
      aria-label={label}
      onDragOver={(event) => { event.preventDefault(); setOver(true) }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault()
        setOver(false)
        const file = event.dataTransfer.files?.[0]
        if (file) onFile(file)
      }}
      className={cn(
        'flex min-h-[180px] flex-col items-center justify-center gap-2 rounded-[var(--r-md)] border-2 border-dashed p-3 text-center',
        over ? 'border-[var(--accent)] bg-[var(--bg-hover)]' : 'border-[var(--border-subtle)] bg-[var(--bg-sunken)]',
      )}
    >
      <div className="flex items-center justify-between self-stretch">
        <h3 className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{label}</h3>
        {side && (
          <Tooltip label={t('tools.compare.text.clear')}>
            <IconButton size="sm" label={t('tools.compare.text.clear')} onClick={onClear}><X size={13} /></IconButton>
          </Tooltip>
        )}
      </div>
      {side ? (
        <img src={side.url} alt={side.file.name} className="max-h-[160px] max-w-full rounded-[var(--r-sm)] object-contain" />
      ) : (
        <ImageIcon size={28} aria-hidden="true" className="text-[var(--text-quaternary)]" />
      )}
      <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
        {side ? `${side.file.name} · ${side.width}×${side.height}` : t('tools.compare.image.hint')}
      </span>
      <Button size="sm" variant="secondary" onClick={() => inputRef.current?.click()}>
        <span className="flex items-center gap-1"><Upload size={13} aria-hidden="true" />{t('tools.compare.image.pick')}</span>
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label={label}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) onFile(file)
          event.target.value = ''
        }}
      />
    </section>
  )
}