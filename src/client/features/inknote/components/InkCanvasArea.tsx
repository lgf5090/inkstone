/** The live page: engine mount, text overlay and the selection bar. */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ClipboardCopy, Copy, Crop, FileImage, ImageUp, RotateCw, ScanText, Sigma, SquareDashed, Trash2, X } from 'lucide-react'
import type { InknoteNoteMeta, InknotePage, InknotePageContent, InknoteSettings, InknoteTextBox } from '@shared/inknote/types'
import { INKNOTE_LIMITS } from '@shared/inknote/constants'
import { isLayerVisible, layersOf } from '@shared/inknote/layers'
import { serializePageContent } from '@shared/inknote/parse'
import { normalizeFormulaInput } from '@shared/inknote/study'
import { randomLocalId } from '../../../lib/random-id'
import { inknoteTextDefaults } from '../tool-state'
import { autoTextBoxSize, fontStackFor } from '../../../lib/inknote/text-layout'
import { getLocale, t } from '../../../lib/i18n'
import { isImeComposing } from '../../../lib/ime'
import { Button, IconButton } from '../../../components/primitives'
import { Slider } from '../../../components/form'
import { ColorWellField } from '../../../components/color-field'
import { prompt } from '../../../components/overlay'
import { detectInknoteText } from '../../../lib/inknote/text-detector'
import { scaledCornerPoint } from '../../../lib/inknote/document-ops'
import { InknoteEngineImpl, type InknoteEngineApi, type InknoteEngineHostExtras } from '../engine/inknote-engine'
import { renderPageToCanvas } from '../engine/renderer'
import { shareOrDownload } from '../../../lib/inknote/share'
import { safeFileName } from '../../../lib/export-note'
import { inknoteApi } from '../api'
import { CropDialog } from '../io/CropDialog'
import { commitImageAsset } from '../io/operations'
import type { InknoteEngineHost, InknotePageMetrics, InknoteToolState } from '../engine/inknote-engine-types'
import { InkTextStyleBar } from './InkTextStyleBar'
import { useInknoteStore } from '../store'
import { useUi } from '../../../store/ui'

interface Props {
  note: InknoteNoteMeta
  page: InknotePage
  pageIndex: number
  pageCount: number
  previousPage: InknotePage | null
  nextPage: InknotePage | null
  settings: InknoteSettings
  activeLayerId: string | null
  onSelectPage: (id: string) => void
  onPrevPage: () => void
  onNextPage: () => void
  onEngine: (engine: InknoteEngineApi | null) => void
  tool: InknoteToolState
}

interface Editing {
  id: string
  item: InknoteTextBox
  value: string
  /** The page as it was before the text box appeared or was edited, for one undo step. */
  before: string
  scale: number
  screen: { left: number; top: number; width: number; minHeight: number; fontSize: number; color: string }
}

const KEYBOARD_MOVE_STEP = 2
const KEYBOARD_MOVE_STEP_FAST = 10
const KEYBOARD_SCALE_FACTOR = 1.1
const SHAPE_LABEL_KEYS = {
  line: 'inknote.shape.line',
  rect: 'inknote.shape.rect',
  ellipse: 'inknote.shape.ellipse',
  arrow: 'inknote.shape.arrow',
  square: 'inknote.shape.square',
  circle: 'inknote.shape.circle',
  polygon: 'inknote.shape.polygon',
  curve: 'inknote.shape.curve',
} as const

function cssFont(settings: InknoteSettings): string {
  return fontStackFor(settings.fontFamily)
}

function measureWithCanvas(): (text: string, fontSpec: string) => number {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  return (text, fontSpec) => {
    if (!context) return text.length
    context.font = fontSpec
    return context.measureText(text).width
  }
}

function PagePreview({ page, note, settings, label, onSelect }: { page: InknotePage; note: InknoteNoteMeta; settings: InknoteSettings; label: string; onSelect: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const rendered = renderPageToCanvas(page.content, note.paper, {
      width: note.pageWidth, height: note.pageHeight, contentWidth: note.contentWidth, contentHeight: note.contentHeight,
    }, 640, cssFont(settings))
    const target = ref.current
    if (!rendered || !target) return
    target.width = rendered.width
    target.height = rendered.height
    target.getContext('2d')?.drawImage(rendered, 0, 0)
  }, [page.content, page.rev, note.paper, note.pageWidth, note.pageHeight, note.contentWidth, note.contentHeight, settings])
  return (
    <button type="button" aria-label={label} onClick={onSelect} className="block w-full overflow-hidden rounded-[2px] border border-[var(--border-subtle)] opacity-75 shadow-[var(--shadow-soft)] transition-opacity hover:opacity-100 focus-visible:opacity-100">
      <canvas ref={ref} className="block w-full bg-white"/>
    </button>
  )
}

export function InkCanvasArea({ note, page, pageIndex, pageCount, previousPage, nextPage, settings, activeLayerId, onPrevPage, onNextPage, onEngine, tool }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<InknoteEngineApi | null>(null)
  const [zoom, setZoom] = useState(1)
  const [, setViewportRevision] = useState(0)
  const [selection, setSelection] = useState<string[]>([])
  const [keyboardObjectIndex, setKeyboardObjectIndex] = useState(-1)
  const [keyboardSelectionLabel, setKeyboardSelectionLabel] = useState('')
  const replaceInput = useRef<HTMLInputElement>(null)
  const [cropImageId, setCropImageId] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [ttsCue, setTtsCue] = useState<{ pageId: string; textId: string } | null>(null)
  const latest = useRef({ note, page, settings, tool, activeLayerId })
  latest.current = { note, page, settings, tool, activeLayerId }
  const toast = useUi((state) => state.toast)
  const touchPage = useInknoteStore((state) => state.touchPage)
  const savePage = useInknoteStore((state) => state.savePage)
  const recordContentHistory = useInknoteStore((state) => state.recordContentHistory)
  const createPage = useInknoteStore((state) => state.createPage)
  const setActivePage = useInknoteStore((state) => state.setActivePage)
  const updateSettings = useInknoteStore((state) => state.updateSettings)
  const metrics: InknotePageMetrics = useMemo(() => ({
    width: note.pageWidth,
    height: note.pageHeight,
    contentWidth: note.contentWidth,
    contentHeight: note.contentHeight,
  }), [note.pageWidth, note.pageHeight, note.contentWidth, note.contentHeight])
  // The paper is read from primitives, not from the object: a server refresh rebuilds the note's paper
  // object even when it says the same thing, and an object dependency re-ran setPage/fitView on every
  // save, interrupting a stroke and snapping the zoom back to the default.
  const paperStyle = note.paper.style
  const paperColor = note.paper.color
  const paperSpacing = note.paper.spacing
  const locale = getLocale()
  const keyboardObjects = useMemo(() => {
    const layers = layersOf(page.content)
    const visible = (item: { layer?: string }) => isLayerVisible(item, layers)
    return [
      ...page.content.strokes.filter(visible).map((item, index) => ({ id: item.id, label: t('inknote.canvas.object_stroke', { index: String(index + 1) }) })),
      ...page.content.texts.filter(visible).map((item, index) => ({ id: `t:${item.id}`, label: t('inknote.canvas.object_text', { index: String(index + 1), text: item.text.slice(0, 80) }) })),
      ...page.content.images.filter(visible).map((item, index) => ({ id: `i:${item.id}`, label: t('inknote.canvas.object_image', { index: String(index + 1) }) })),
    ]
  }, [page.content, locale])

  const openTextEditor = useCallback((world: { x: number; y: number }) => {
    const engine = engineRef.current
    if (!engine) return
    const hit = engine.hitText(world)
    const existing = hit ?? null
    const current = latest.current
    const item: InknoteTextBox = existing ?? {
      ...inknoteTextDefaults(),
      x: Math.max(0.02, Math.min(0.82, world.x / current.note.pageWidth)),
      y: Math.max(0.02, Math.min(0.9, world.y / current.note.pageHeight)),
      ...(current.activeLayerId ? { layer: current.activeLayerId } : {}),
    }
    const before = serializePageContent(current.page.content)
    if (!existing) {
      current.page.content.texts.push(item)
      engine.invalidate()
    }
    const topLeft = engine.worldToScreen(item.x * current.note.pageWidth, item.y * current.note.pageHeight)
    const scale = engine.getScale()
    setEditing({
      id: item.id,
      item,
      value: item.text,
      before,
      scale,
      screen: {
        left: topLeft.x,
        top: topLeft.y,
        width: Math.max(120, item.w * current.note.pageWidth * scale),
        minHeight: Math.max(32, item.fontSize * (item.lh || 1.3) * scale),
        fontSize: Math.max(12, item.fontSize * scale),
        color: item.color,
      },
    })
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !hostRef.current) return
    const engine = new InknoteEngineImpl()
    engineRef.current = engine
    const host: InknoteEngineHost & InknoteEngineHostExtras = {
      getPage: () => latest.current.page.content,
      getPaper: () => latest.current.note.paper,
      getPageMetrics: () => ({
        width: latest.current.note.pageWidth,
        height: latest.current.note.pageHeight,
        contentWidth: latest.current.note.contentWidth,
        contentHeight: latest.current.note.contentHeight,
      }),
      getFont: () => cssFont(latest.current.settings),
      getTool: () => latest.current.tool,
      onContentChange: () => touchPage(),
      onCommit: (before, after, label) => {
        touchPage()
        recordContentHistory(latest.current.page.id, before, after, label)
        window.dispatchEvent(new CustomEvent('inknote:content', { detail: { pageId: latest.current.page.id, before, after, at: Date.now() } }))
      },
      onTextTap: (world) => openTextEditor(world),
      onSelectionChange: (ids) => setSelection(ids),
      onGesture: (action) => {
        if (action === 'undo') void useInknoteStore.getState().undo()
        else if (action === 'redo') void useInknoteStore.getState().redo()
        else {
          const state = useInknoteStore.getState()
          const index = state.activePageIndex + (action === 'page-next' ? 1 : -1)
          const target = state.pages[index]
          if (target) setActivePage(target.id)
        }
      },
      onAutoPage: () => {
        const state = useInknoteStore.getState()
        if (state.activePageIndex < state.pages.length - 1) setActivePage(state.pages[state.activePageIndex + 1]!.id)
        else void createPage()
      },
      ownsHistory: true,
      getActiveLayerId: () => latest.current.activeLayerId,
      onScroll: (dy: number) => {
        const scroller = scrollRef.current
        if (!scroller) return false
        const before = scroller.scrollTop
        scroller.scrollTop += dy
        return scroller.scrollTop !== before
      },
      onViewportChange: (nextZoom) => {
        setZoom(nextZoom)
        setViewportRevision((value) => value + 1)
      },
      getSettings: () => ({
        fingerDraw: latest.current.settings.fingerDraw,
        autoPage: latest.current.settings.autoPage,
        twoFingerAction: latest.current.settings.twoFingerAction,
        threeFingerAction: latest.current.settings.threeFingerAction,
      }),
      onShapeRecognized: (kind) => {
        toast({ title: t('inknote.shape.recognized', { shape: t(SHAPE_LABEL_KEYS[kind]) }) })
      },
    }
    engine.mount(canvas, host)
    onEngine(engine)
    engine.setPage(page.content, note.paper, metrics)
    engine.setTool(tool)
    engine.setFont(cssFont(settings))
    engine.fitView()
    return () => {
      engine.destroy()
      engineRef.current = null
      onEngine(null)
    }
    // The engine is mounted once; page/tool changes are handled by the effects below.

  }, [])

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.setPage(page.content, note.paper, metrics)
    engine.setFont(cssFont(settings))
    engine.setTool(tool)
  }, [note.id, page.id, paperStyle, paperColor, paperSpacing, metrics, settings.fontFamily])

  useEffect(() => {
    const handler = (event: Event) => setTtsCue((event as CustomEvent<{ pageId: string; textId: string } | null>).detail ?? null)
    window.addEventListener('inknote:tts-cue', handler)
    return () => window.removeEventListener('inknote:tts-cue', handler)
  }, [])

  useEffect(() => {
    engineRef.current?.loadContent(page.content)
  }, [page.content])

  useEffect(() => {
    setKeyboardObjectIndex(-1)
    setKeyboardSelectionLabel('')
    window.dispatchEvent(new CustomEvent('inknote:page', { detail: { pageId: page.id, to: pageIndex, at: Date.now() } }))
    if (typeof frameRef.current?.scrollIntoView === 'function') {
      const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      frameRef.current.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' })
    }
  }, [page.id, pageIndex])

  useEffect(() => {
    const invalidate = () => engineRef.current?.invalidate()
    window.addEventListener('inknote:invalidate', invalidate)
    return () => window.removeEventListener('inknote:invalidate', invalidate)
  }, [])

  useEffect(() => {
    engineRef.current?.setTool(tool)
  }, [tool])

  const commitText = useCallback(() => {
    const current = editing
    setEditing(null)
    if (!current) return
    const text = current.value.replace(/\n+$/g, '')
    const item = current.item
    if (!text.trim()) {
      latest.current.page.content.texts = latest.current.page.content.texts.filter((entry) => entry.id !== item.id)
    } else {
      item.text = text
      const measure = measureWithCanvas()
      const size = autoTextBoxSize(text, item, measure, {
        pageWidth: latest.current.note.pageWidth,
        pageHeight: latest.current.note.pageHeight,
        font: cssFont(latest.current.settings),
      })
      item.w = Math.max(0.12, size.w / latest.current.note.pageWidth)
      item.h = Math.max(0.04, size.h / latest.current.note.pageHeight)
    }
    const after = serializePageContent(latest.current.page.content)
    if (after === current.before) {
      engineRef.current?.invalidate()
      return
    }
    engineRef.current?.commitExternal(current.before, after, 'text')
    engineRef.current?.invalidate()
    void savePage()
  }, [editing, savePage])

  const cancelText = useCallback(() => {
    const current = editing
    setEditing(null)
    if (!current) return
    try {
      const before = JSON.parse(current.before) as InknotePageContent
      const content = latest.current.page.content
      content.strokes = before.strokes
      content.texts = before.texts
      content.images = before.images
      content.bg = before.bg
    } catch (error) {
      throw new Error('The inknote text snapshot is not valid JSON', { cause: error })
    }
    engineRef.current?.invalidate()
  }, [editing])

  const patchEditing = useCallback((patch: Partial<InknoteTextBox>) => {
    setEditing((current) => {
      if (!current) return current
      Object.assign(current.item, patch)
      return { ...current }
    })
    engineRef.current?.invalidate()
  }, [])

  const savePreset = useCallback((name: string) => {
    if (!editing) return
    const item = editing.item
    const next = [
      { name, fontSize: item.fontSize, bold: item.bold, italic: item.italic, underline: item.underline },
      ...settings.textPresets.filter((preset) => preset.name !== name),
    ].slice(0, INKNOTE_LIMITS.textPresetsMax)
    void updateSettings({ textPresets: next })
  }, [editing, settings.textPresets, updateSettings])

  const selectionAction = (action: 'delete' | 'copy' | 'select-all' | 'rotate' | 'clear') => {
    const engine = engineRef.current
    if (!engine) return
    let changed = false
    if (action === 'delete') changed = engine.deleteSelection()
    else if (action === 'copy') changed = engine.copySelection()
    else if (action === 'select-all') engine.selectAll()
    else if (action === 'rotate') changed = engine.rotateSelection()
    else engine.clearSelection()
    engine.renderNow()
    if (changed && (action === 'delete' || action === 'rotate')) touchPage()
  }

  const renderSelectionCrop = (): HTMLCanvasElement | null => {
    const box = engineRef.current?.selectionBox()
    if (!box) return null
    const rendered = renderPageToCanvas(page.content, note.paper, {
      width: note.pageWidth,
      height: note.pageHeight,
      contentWidth: note.contentWidth,
      contentHeight: note.contentHeight,
    }, note.pageWidth, fontStackFor(settings.fontFamily))
    if (!rendered) return null
    const crop = document.createElement('canvas')
    crop.width = Math.max(1, Math.ceil(box.w))
    crop.height = Math.max(1, Math.ceil(box.h))
    const context = crop.getContext('2d')
    if (!context) return null
    context.drawImage(rendered, box.x, box.y, box.w, box.h, 0, 0, crop.width, crop.height)
    return crop
  }

  const recognizeSelection = async () => {
    const engine = engineRef.current
    const box = engine?.selectionBox()
    if (!engine || !box) return
    const ids = engine.selectionIds()
    const crop = renderSelectionCrop()
    if (!crop) { toast({ title: t('inknote.ocr.failed'), tone: 'danger' }); return }
    try {
      const detected = await detectInknoteText(crop)
      if (detected === null && !firstSelectedStroke?.ocrText) {
        toast({ title: t('inknote.ocr.unsupported'), tone: 'danger' })
        return
      }
      const value = await prompt({
        title: t('inknote.ocr.title'),
        description: t('inknote.ocr.description'),
        defaultValue: detected ?? firstSelectedStroke?.ocrText ?? '',
        confirmLabel: t('inknote.save'),
      })
      if (value === null) return
      engine.selectIds(ids)
      engine.setSelectionOcrText(value)
      touchPage()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    }
  }

  const recognizeFormulaSelection = async () => {
    const engine = engineRef.current
    const box = engine?.selectionBox()
    if (!engine || !box) return
    const crop = renderSelectionCrop()
    if (!crop) { toast({ title: t('inknote.formula.failed'), tone: 'danger' }); return }
    try {
      const detected = await detectInknoteText(crop)
      const value = await prompt({
        title: t('inknote.formula.title'),
        description: detected === null && !firstSelectedStroke?.ocrText
          ? `${t('inknote.formula.unsupported')} ${t('inknote.formula.description')}`
          : t('inknote.formula.description'),
        defaultValue: detected ?? firstSelectedStroke?.ocrText ?? '',
        confirmLabel: t('inknote.formula.insert'),
      })
      if (value === null) return
      const formula = normalizeFormulaInput(value)
      if (!formula) return
      const item: InknoteTextBox = {
        ...inknoteTextDefaults(),
        id: randomLocalId('formula'),
        x: Math.min(0.95, Math.max(0, box.x / note.pageWidth)),
        y: Math.min(0.95, Math.max(0, box.y / note.pageHeight)),
        w: Math.min(0.9, Math.max(0.1, box.w / note.pageWidth)),
        h: 0.14,
        text: `$${formula}$`,
        fontSize: settings.textSize,
        color: tool.color,
        ...(activeLayerId ? { layer: activeLayerId } : {}),
      }
      const saved = await useInknoteStore.getState().appendText(page.id, [item])
      if (!saved) toast({ title: t('inknote.save_failed'), tone: 'danger' })
      engine.clearSelection()
      engine.renderNow()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    }
  }

  const selectKeyboardObject = (index: number) => {
    const object = keyboardObjects[index]
    const engine = engineRef.current
    if (!object || !engine) return
    engine.selectIds([object.id])
    setKeyboardObjectIndex(index)
    setKeyboardSelectionLabel(t('inknote.canvas.object_selected', { name: object.label }))
  }

  const handleCanvasKeyDown = (event: ReactKeyboardEvent<HTMLCanvasElement>) => {
    if (isImeComposing(event)) return
    const engine = engineRef.current
    if (!engine) return
    const key = event.key
    if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === 'a') {
      event.preventDefault()
      engine.selectAll()
      setKeyboardSelectionLabel(t('inknote.canvas.object_selected', { name: t('inknote.select_all') }))
      return
    }
    if (key === 'Escape') {
      event.preventDefault()
      engine.clearSelection()
      setKeyboardSelectionLabel('')
      return
    }
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) {
      event.preventDefault()
      const selected = engine.getSelectionIds()
      if (event.altKey || selected.length === 0) {
        if (keyboardObjects.length === 0) return
        const current = selected[0] ? keyboardObjects.findIndex((object) => object.id === selected[0]) : keyboardObjectIndex
        const direction = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1
        selectKeyboardObject(current < 0 ? (direction > 0 ? 0 : keyboardObjects.length - 1) : (current + direction + keyboardObjects.length) % keyboardObjects.length)
        return
      }
      const step = event.shiftKey ? KEYBOARD_MOVE_STEP_FAST : KEYBOARD_MOVE_STEP
      engine.moveSelection(key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0, key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0)
      return
    }
    const selected = engine.getSelectionIds()
    if ((key === 'Delete' || key === 'Backspace') && selected.length) {
      event.preventDefault()
      engine.deleteSelection()
      setKeyboardSelectionLabel('')
      return
    }
    if (key === 'Enter' && selected.length === 1) {
      const item = page.content.texts.find((entry) => `t:${entry.id}` === selected[0])
      if (item) {
        event.preventDefault()
        openTextEditor({ x: (item.x + 0.01) * note.pageWidth, y: (item.y + 0.01) * note.pageHeight })
      }
      return
    }
    if (!event.metaKey && !event.ctrlKey && key.toLowerCase() === 'r' && selected.length) {
      event.preventDefault()
      engine.rotateSelection()
      return
    }
    if ((key === '+' || key === '=' || key === '-') && selected.length) {
      event.preventDefault()
      const box = engine.selectionBox()
      if (!box) return
      const factor = key === '-' ? 1 / KEYBOARD_SCALE_FACTOR : KEYBOARD_SCALE_FACTOR
      engine.scaleSelection('se', scaledCornerPoint(box, 'se', factor))
    }
  }

  const selectedImages = selection.filter((id) => id.startsWith('i:') && page.content.images.some((image) => `i:${image.id}` === id))
  const selectedStrokes = selection.filter((id) => page.content.strokes.some((stroke) => id === stroke.id || id === `s:${stroke.id}`))
  const selectedTexts = selection.filter((id) => id.startsWith('t:') && page.content.texts.some((item) => `t:${item.id}` === id))
  const firstSelectedStroke = page.content.strokes.find((stroke) => selectedStrokes.includes(stroke.id) || selectedStrokes.includes(`s:${stroke.id}`))
  const firstSelectedText = page.content.texts.find((item) => selectedTexts.includes(`t:${item.id}`))
  const selectionColor = firstSelectedStroke?.color ?? firstSelectedText?.color ?? tool.color
  const selectionWidth = firstSelectedStroke?.width ?? tool.width

  const copySelectedText = () => {
    const text = page.content.texts.filter((item) => selectedTexts.includes(`t:${item.id}`)).map((item) => item.text).join('\n')
    if (!text.trim()) { toast({ title: t('inknote.selection.no_text') }); return }
    void navigator.clipboard.writeText(text)
      .then(() => toast({ title: t('inknote.selection.copied') }))
      .catch((error) => toast({ title: String(error), tone: 'danger' }))
  }

  const exportSelection = async () => {
    const engine = engineRef.current
    const box = engine?.selectionBox()
    if (!engine || !box) return
    const rendered = renderPageToCanvas(page.content, note.paper, metrics, 1600, cssFont(settings))
    if (!rendered) return
    const scale = rendered.width / note.pageWidth
    const crop = document.createElement('canvas')
    crop.width = Math.max(1, Math.round(box.w * scale))
    crop.height = Math.max(1, Math.round(box.h * scale))
    const context = crop.getContext('2d')
    if (!context) return
    context.drawImage(rendered, Math.round(box.x * scale), Math.round(box.y * scale), crop.width, crop.height, 0, 0, crop.width, crop.height)
    const blob = await new Promise<Blob | null>((resolve) => crop.toBlob((value) => resolve(value), 'image/png'))
    if (blob) await shareOrDownload(blob, `${safeFileName(note.title) || 'inknote'}-selection.png`).catch((error) => toast({ title: String(error), tone: 'danger' }))
  }

  const replaceSelectedImage = async (file: File) => {
    const imageId = selectedImages[0]?.slice(2)
    if (!imageId) return
    try {
      const asset = await inknoteApi.uploadAsset(file, 'image', note.id)
      if (!await commitImageAsset(note.id, page.id, imageId, asset)) {
        await inknoteApi.deleteAsset(asset.id).catch((error) => console.warn('[inkstone] Could not remove a stale image upload:', error))
      }
    } catch (error) {
      toast({ title: String(error), tone: 'danger' })
    }
  }

  const applyCrop = async (blob: Blob, size: { width: number; height: number }) => {
    const imageId = cropImageId
    if (!imageId) return
    const asset = await inknoteApi.uploadAsset(new File([blob], 'crop.png', { type: 'image/png' }), 'image', note.id)
    const state = useInknoteStore.getState()
    const image = state.pages.find((entry) => entry.id === page.id)?.content.images.find((entry) => entry.id === imageId)
    if (!image) {
      await inknoteApi.deleteAsset(asset.id).catch((error) => console.warn('[inkstone] Could not remove a stale crop upload:', error))
      return
    }
    const nextHeight = Math.max(0.04, Math.min(0.9, image.w * (note.pageWidth / note.pageHeight) * (size.height / Math.max(1, size.width))))
    if (!await commitImageAsset(note.id, page.id, imageId, asset, nextHeight)) {
      await inknoteApi.deleteAsset(asset.id).catch((error) => console.warn('[inkstone] Could not remove a stale crop upload:', error))
    }
  }

  const ttsItem = ttsCue && ttsCue.pageId === page.id ? page.content.texts.find((item) => item.id === ttsCue.textId) ?? null : null
  const ttsBox = (() => {
    const engine = engineRef.current
    if (!ttsItem || !engine) return null
    const origin = engine.worldToScreen(ttsItem.x * note.pageWidth, ttsItem.y * note.pageHeight)
    const scale = engine.getScale()
    return {
      left: origin.x,
      top: origin.y,
      width: Math.max(40, ttsItem.w * note.pageWidth * scale),
      height: Math.max(20, ttsItem.h * note.pageHeight * scale),
    }
  })()

  return (
    <div className="inknote-canvas-area relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-sunken)]" ref={hostRef}>
      <div className="inknote-page-scroll flex min-h-0 flex-1 flex-col items-center gap-3 overflow-auto p-3 md:p-6" ref={scrollRef} tabIndex={0} aria-label={t('inknote.canvas.scroll')}>
        {previousPage && (
          <div className="w-[min(100%,860px)] shrink-0" style={{ aspectRatio: `${note.pageWidth} / ${note.pageHeight}` }}>
            <PagePreview page={previousPage} note={note} settings={settings} label={`${t('inknote.page.prev')} ${pageIndex}`} onSelect={onPrevPage}/>
          </div>
        )}
        <div ref={frameRef} className="inknote-page-frame relative w-[min(100%,860px)] shrink-0 shadow-[var(--shadow-soft)]" style={{ aspectRatio: `${note.pageWidth} / ${note.pageHeight}` }}>
          <canvas
            ref={canvasRef}
            data-page-rev={page.rev}
            role="application"
            tabIndex={0}
            onKeyDown={handleCanvasKeyDown}
            className="inknote-canvas block size-full touch-none rounded-[2px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            aria-label={`${t('inknote.canvas.label', { title: note.title, page: String(pageIndex + 1) })}. ${t('inknote.canvas.keyboard_help')}`}
          />
          <p className="sr-only" role="status" aria-live="polite">{keyboardSelectionLabel}</p>
          {ttsBox && (
            <div data-ink-tts-cue="" aria-hidden="true" className="pointer-events-none absolute z-[calc(var(--z-float)_-_2)] rounded-[3px] border-2 border-[var(--accent)] bg-[color-mix(in_oklab,var(--accent)_14%,transparent)]" style={{ left: ttsBox.left, top: ttsBox.top, width: ttsBox.width, height: ttsBox.height }}/>
          )}
          {editing && (
            <div className="absolute inset-0 z-[var(--z-float)]" aria-hidden="true" onPointerDown={(event) => { event.preventDefault(); commitText() }} />
          )}
          {editing && (
            <InkTextStyleBar item={editing.item} presets={settings.textPresets} onChange={patchEditing} onSavePreset={savePreset} />
          )}
          {editing && (
            <textarea
              autoFocus
              aria-label={t('inknote.text.placeholder')}
              value={editing.value}
              onChange={(event) => setEditing({ ...editing, value: event.target.value })}
              onBlur={(event) => {
                if (event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest('[data-ink-text-style]')) return
                commitText()
              }}
              onKeyDown={(event) => {
                if (isImeComposing(event)) return
                if (event.key === 'Escape') { event.preventDefault(); cancelText() }
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); commitText() }
              }}
              className="inknote-text-editor absolute z-[calc(var(--z-float)_+_1)] resize-none rounded-[2px] border border-[var(--accent)] bg-transparent p-0 outline-none"
              style={{
                left: editing.screen.left,
                top: editing.screen.top,
                width: editing.screen.width,
                minHeight: editing.screen.minHeight,
                fontSize: Math.max(12, editing.item.fontSize * editing.scale),
                lineHeight: editing.item.lh,
                fontWeight: editing.item.bold ? 600 : 400,
                fontStyle: editing.item.italic ? 'italic' : 'normal',
                textDecoration: editing.item.underline ? 'underline' : 'none',
                textAlign: editing.item.align,
                color: editing.item.color,
                caretColor: editing.item.color,
                background: editing.item.hl
                  ? `color-mix(in srgb, ${editing.item.hl} 55%, transparent)`
                  : 'color-mix(in oklab, var(--bg-overlay) 88%, transparent)',
                fontFamily: cssFont(settings),
              }}
            />
          )}
        </div>
        {nextPage && (
          <div className="w-[min(100%,860px)] shrink-0" style={{ aspectRatio: `${note.pageWidth} / ${note.pageHeight}` }}>
            <PagePreview page={nextPage} note={note} settings={settings} label={`${t('inknote.page.next')} ${pageIndex + 2}`} onSelect={onNextPage}/>
          </div>
        )}
      </div>
      <div className="flex h-9 shrink-0 items-center justify-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[length:var(--text-11)] text-[var(--text-tertiary)]">
        <Button size="sm" variant="ghost" aria-label={t('inknote.page.prev')} onClick={onPrevPage} disabled={pageIndex <= 0}>‹</Button>
        <span data-page-indicator="" aria-live="polite">{pageIndex + 1} / {pageCount}</span>
        <Button size="sm" variant="ghost" aria-label={t('inknote.page.next')} onClick={onNextPage} disabled={pageIndex >= pageCount - 1}>›</Button>
        <span className="mx-2">{Math.round(zoom * 100)}%</span>
      </div>
      <CropDialog open={cropImageId !== null} imageUrl={page.content.images.find((entry) => entry.id === cropImageId)?.url ?? null} onClose={() => setCropImageId(null)} onApply={applyCrop}/>
      <input ref={replaceInput} data-ink-replace-image="" type="file" accept="image/*" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void replaceSelectedImage(file) }}/>
      {selection.length > 0 && (
        <div className="absolute bottom-12 left-1/2 flex max-w-[calc(100%-0.5rem)] -translate-x-1/2 items-center gap-1 overflow-x-auto rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-overlay)] p-1 shadow-[var(--shadow-pop)]" role="toolbar" aria-label={t('inknote.selection.toolbar')}>
          <IconButton label={t('inknote.action.delete_selection')} size="sm" onClick={() => selectionAction('delete')}><Trash2 size={14}/></IconButton>
          <IconButton label={t('inknote.action.copy_selection')} size="sm" onClick={() => selectionAction('copy')}><Copy size={14}/></IconButton>
          {selectedTexts.length > 0 && <IconButton label={t('inknote.selection.copy_text')} size="sm" onClick={copySelectedText}><ClipboardCopy size={14}/></IconButton>}
          {(selectedStrokes.length > 0 || selectedTexts.length > 0) && <ColorWellField value={selectionColor} label={t('inknote.text.color')} onChange={(color) => engineRef.current?.setSelectionColor(color)}/>}
          {selectedStrokes.length > 0 && <IconButton label={t('inknote.ocr.title')} size="sm" onClick={() => void recognizeSelection()}><ScanText size={14}/></IconButton>}
          {selectedStrokes.length > 0 && <IconButton label={t('inknote.formula.title')} size="sm" onClick={() => void recognizeFormulaSelection()}><Sigma size={14}/></IconButton>}
          {selectedStrokes.length > 0 && <Slider value={selectionWidth} min={0.5} max={30} step={0.5} label={t('inknote.settings.stroke_width')} onChange={(width) => engineRef.current?.setSelectionWidth(width)} className="w-20 shrink-0"/>}
          {selectedImages.length === 1 && <IconButton label={t('inknote.selection.replace_image')} size="sm" onClick={() => replaceInput.current?.click()}><ImageUp size={14}/></IconButton>}
          {selectedImages.length === 1 && <IconButton label={t('inknote.selection.crop')} size="sm" onClick={() => setCropImageId(selectedImages[0]!.slice(2))}><Crop size={14}/></IconButton>}
          <IconButton label={t('inknote.selection.export')} size="sm" onClick={() => void exportSelection()}><FileImage size={14}/></IconButton>
          <IconButton label={t('inknote.action.rotate')} size="sm" onClick={() => selectionAction('rotate')}><RotateCw size={14}/></IconButton>
          <IconButton label={t('inknote.action.select_all')} size="sm" onClick={() => selectionAction('select-all')}><SquareDashed size={14}/></IconButton>
          <IconButton label={t('inknote.action.close_selection')} size="sm" onClick={() => selectionAction('clear')}><X size={14}/></IconButton>
        </div>
      )}
    </div>
  )
}
