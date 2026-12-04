/** The ink tools and their palette, shared by the top, left and bottom toolbar layouts. */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowRight,
  Circle,
  CircleDashed,
  Eraser,
  Files,
  History,
  Highlighter,
  LassoSelect,
  Layers,
  Link2,
  Mic,
  PaintBucket,
  PenLine,
  PenTool,
  Pencil,
  Redo2,
  Settings,
  Shapes,
  Smile,
  Sparkles,
  Square,
  Star,
  Type,
  Undo2,
  Volume2,
} from 'lucide-react'
import type { InknoteFavorite, InknoteShapeTool, InknoteTool } from '@shared/inknote/types'
import type { InknoteToolState } from '../engine/inknote-engine-types'
import { HIGHLIGHTER_COLORS, PEN_COLORS } from '@shared/inknote/constants'
import { cn } from '../../../lib/cn'
import { t, type MessageKey } from '../../../lib/i18n'
import { isImeComposing } from '../../../lib/ime'
import { Slider } from '../../../components/form'
import { TooltipIconButton } from '../../../components/tooltip-icon-button'
import { Tooltip } from '../../../components/overlay'
import { getVisibleViewport } from '../../../lib/viewport'

const PALETTE_GAP = 4
const PALETTE_VIEWPORT_MARGIN = 4

interface PalettePosition {
  top: number
  left: number
  maxWidth: number
  maxHeight: number
  placement: 'top' | 'bottom' | 'left' | 'right'
}

const TOOLS: readonly { id: InknoteTool; labelKey: string; icon: typeof PenLine; group: 'draw' | 'erase' | 'select' }[] = [
  { id: 'ballpen', labelKey: 'inknote.tool.ballpen', icon: PenLine, group: 'draw' },
  { id: 'pen', labelKey: 'inknote.tool.pen', icon: PenTool, group: 'draw' },
  { id: 'highlighter', labelKey: 'inknote.tool.highlighter', icon: Highlighter, group: 'draw' },
  { id: 'eraser', labelKey: 'inknote.tool.eraser', icon: Eraser, group: 'erase' },
  { id: 'pixelEraser', labelKey: 'inknote.tool.pixel_eraser', icon: CircleDashed, group: 'erase' },
  { id: 'lasso', labelKey: 'inknote.tool.lasso', icon: LassoSelect, group: 'select' },
  { id: 'text', labelKey: 'inknote.tool.text', icon: Type, group: 'select' },
  { id: 'shape', labelKey: 'inknote.tool.shape', icon: Shapes, group: 'select' },
]

const SHAPES: readonly { id: InknoteShapeTool; labelKey: string; icon: typeof Square }[] = [
  { id: 'line', labelKey: 'inknote.shape.line', icon: PenLine },
  { id: 'rect', labelKey: 'inknote.shape.rect', icon: Square },
  { id: 'ellipse', labelKey: 'inknote.shape.ellipse', icon: Circle },
  { id: 'arrow', labelKey: 'inknote.shape.arrow', icon: ArrowRight },
]

function toolLabel(tool: InknoteTool): string {
  const entry = TOOLS.find((item) => item.id === tool)
  return t((entry?.labelKey ?? 'inknote.tool.ballpen') as MessageKey)
}

export function InkToolbar({ tool, onChange, onPages, onLayers, onSettings, onRecord, onRead, onMarkup, onStickers, onVersions, onLinks, onAi, onUndo, onRedo, canUndo, canRedo, orientation = 'horizontal', favorites = [], showFavorites = false, onApplyFavorite, onSaveFavorite }: {
  tool: InknoteToolState
  onUndo: () => void
  onRedo: () => void
  canUndo: boolean
  canRedo: boolean
  onChange: (patch: Partial<InknoteToolState>) => void
  onPages: () => void
  onLayers: () => void
  onSettings: () => void
  onRecord: () => void
  onRead: () => void
  onMarkup: () => void
  onStickers: () => void
  onVersions: () => void
  onLinks: () => void
  onAi: () => void
  orientation?: 'horizontal' | 'vertical'
  favorites?: readonly InknoteFavorite[]
  showFavorites?: boolean
  onApplyFavorite?: (favorite: InknoteFavorite) => void
  onSaveFavorite?: () => void
}) {
  const vertical = orientation === 'vertical'
  const [palette, setPalette] = useState<'pen' | 'highlighter' | null>(null)
  const [palettePosition, setPalettePosition] = useState<PalettePosition | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const colorButtonRef = useRef<HTMLButtonElement>(null)
  const paletteRef = useRef<HTMLDivElement>(null)
  const paletteId = useId()
  useEffect(() => {
    if (!palette) return
    const outside = (event: PointerEvent) => {
      const target = event.target as Node
      if (!rootRef.current?.contains(target) && !paletteRef.current?.contains(target)) setPalette(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      setPalette(null)
      colorButtonRef.current?.focus()
    }
    const focusOutside = (event: FocusEvent) => {
      const target = event.target as Node
      if (!rootRef.current?.contains(target) && !paletteRef.current?.contains(target)) setPalette(null)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', focusOutside)
    window.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', focusOutside)
      window.removeEventListener('keydown', escape)
    }
  }, [palette])
  useEffect(() => {
    if (!palette) return
    paletteRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus({ preventScroll: true })
  }, [palette])
  useLayoutEffect(() => {
    if (!palette) {
      setPalettePosition(null)
      return
    }
    const updatePosition = () => {
      const anchor = colorButtonRef.current
      const panel = paletteRef.current
      if (!anchor || !panel) return
      const anchorRect = anchor.getBoundingClientRect()
      const panelRect = panel.getBoundingClientRect()
      const viewport = getVisibleViewport()
      const maxWidth = Math.max(0, viewport.width - PALETTE_VIEWPORT_MARGIN * 2)
      const maxHeight = Math.max(0, viewport.height - PALETTE_VIEWPORT_MARGIN * 2)
      const width = Math.min(panelRect.width, maxWidth)
      const height = Math.min(panelRect.height, maxHeight)
      let top: number
      let left: number
      let placement: PalettePosition['placement']
      if (vertical) {
        const right = anchorRect.right + PALETTE_GAP
        const leftSide = anchorRect.left - PALETTE_GAP - width
        placement = right + width <= viewport.right - PALETTE_VIEWPORT_MARGIN || leftSide < viewport.left + PALETTE_VIEWPORT_MARGIN ? 'right' : 'left'
        left = placement === 'right' ? right : leftSide
        top = anchorRect.top
      } else {
        const below = anchorRect.bottom + PALETTE_GAP
        const above = anchorRect.top - PALETTE_GAP - height
        placement = below + height <= viewport.bottom - PALETTE_VIEWPORT_MARGIN || above < viewport.top + PALETTE_VIEWPORT_MARGIN ? 'bottom' : 'top'
        top = placement === 'bottom' ? below : above
        left = anchorRect.left
      }
      left = Math.min(Math.max(viewport.left + PALETTE_VIEWPORT_MARGIN, left), Math.max(viewport.left + PALETTE_VIEWPORT_MARGIN, viewport.right - PALETTE_VIEWPORT_MARGIN - width))
      top = Math.min(Math.max(viewport.top + PALETTE_VIEWPORT_MARGIN, top), Math.max(viewport.top + PALETTE_VIEWPORT_MARGIN, viewport.bottom - PALETTE_VIEWPORT_MARGIN - height))
      const next = { top, left, maxWidth, maxHeight, placement }
      setPalettePosition((current) => current?.top === next.top && current.left === next.left && current.maxWidth === next.maxWidth && current.maxHeight === next.maxHeight && current.placement === next.placement ? current : next)
    }
    updatePosition()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePosition)
    if (colorButtonRef.current) observer?.observe(colorButtonRef.current)
    if (paletteRef.current) observer?.observe(paletteRef.current)
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    window.visualViewport?.addEventListener('resize', updatePosition)
    window.visualViewport?.addEventListener('scroll', updatePosition)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
      window.visualViewport?.removeEventListener('resize', updatePosition)
      window.visualViewport?.removeEventListener('scroll', updatePosition)
    }
  }, [palette, vertical])
  const divider = vertical ? 'my-1 h-px w-6 shrink-0 bg-[var(--border-subtle)]' : 'mx-1 h-6 w-px shrink-0 bg-[var(--border-subtle)]'
  const colors = palette === 'highlighter' ? HIGHLIGHTER_COLORS : PEN_COLORS
  const activeColor = tool.color
  const widthValue = tool.tool === 'eraser' || tool.tool === 'pixelEraser' ? tool.eraserSize : tool.width
  const summary = tool.tool === 'eraser' || tool.tool === 'pixelEraser'
    ? `${toolLabel(tool.tool)} · ${widthValue}px`
    : t('inknote.toolbar.current', { tool: toolLabel(tool.tool), width: String(widthValue) })
  const groupTools = (group: 'draw' | 'erase' | 'select') => TOOLS.filter((entry) => entry.group === group)
  const handlePaletteKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return
    if (event.key !== 'Tab') return
    const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
    const first = focusable[0]
    const last = focusable.at(-1)
    if (!first || !last) return
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      setPalette(null)
      colorButtonRef.current?.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      setPalette(null)
      colorButtonRef.current?.focus()
    }
  }
  const handleToolbarKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return
    if (palette || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    const target = event.target
    if (target instanceof HTMLElement && target.matches('input, select, textarea, [contenteditable="true"]')) return
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])'))
    const current = target instanceof HTMLElement ? buttons.indexOf(target as HTMLButtonElement) : -1
    if (current < 0) return
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown'
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (forward ? 1 : -1) + buttons.length) % buttons.length
    event.preventDefault()
    buttons[next]?.focus()
  }

  return (
    <div ref={rootRef} onKeyDown={handleToolbarKeyDown} className={cn('inknote-toolbar relative flex min-w-0 items-center gap-0.5 px-1 py-0.5', vertical ? 'h-full min-h-0 flex-col overflow-y-auto overflow-x-hidden' : 'overflow-x-auto')} role="toolbar" aria-label={t('inknote.settings.tools')}>
      <div className={cn('flex shrink-0 items-center gap-0.5', vertical && 'flex-col')} role="group" aria-label={t('inknote.toolbar.group.history')}>
        <TooltipIconButton label={t('inknote.action.undo')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onUndo} disabled={!canUndo}><Undo2 size={16} /></TooltipIconButton>
        <TooltipIconButton label={t('inknote.action.redo')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onRedo} disabled={!canRedo}><Redo2 size={16} /></TooltipIconButton>
      </div>
      <span className={divider} />
      <div className={cn('flex shrink-0 items-center gap-0.5', vertical && 'flex-col')} role="group" aria-label={t('inknote.toolbar.group.draw')}>
        {groupTools('draw').map(({ id, labelKey, icon: Icon }) => (
          <TooltipIconButton
            key={id}
            label={t(labelKey as MessageKey)}
            size="sm"
            tooltipSide={vertical ? 'right' : 'bottom'}
            active={tool.tool === id}
            onClick={() => {
              onChange({ tool: id })
              if (id === 'highlighter') setPalette('highlighter')
              else setPalette('pen')
            }}
          >
            <Icon size={16} />
          </TooltipIconButton>
        ))}
      </div>
      <div className={cn('flex shrink-0 items-center gap-0.5', vertical && 'flex-col')} role="group" aria-label={t('inknote.toolbar.group.erase')}>
        {groupTools('erase').map(({ id, labelKey, icon: Icon }) => (
          <TooltipIconButton key={id} label={t(labelKey as MessageKey)} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} active={tool.tool === id} onClick={() => { onChange({ tool: id }); setPalette(null) }}>
            <Icon size={16} />
          </TooltipIconButton>
        ))}
      </div>
      <span className={divider} />
      <div className={cn('flex shrink-0 items-center gap-0.5', vertical && 'flex-col')} role="group" aria-label={t('inknote.toolbar.group.select')}>
        {groupTools('select').map(({ id, labelKey, icon: Icon }) => (
          <TooltipIconButton key={id} label={t(labelKey as MessageKey)} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} active={tool.tool === id} onClick={() => { onChange({ tool: id }); setPalette(null) }}>
            <Icon size={16} />
          </TooltipIconButton>
        ))}
      </div>
      <span className={divider} />
      <Tooltip label={t('inknote.color.current')} side={vertical ? 'right' : 'bottom'}>
        <button
          ref={colorButtonRef}
          type="button"
          aria-label={t('inknote.color.current')}
          aria-expanded={palette !== null}
          aria-controls={paletteId}
          className={cn('relative flex size-8 shrink-0 items-center justify-center rounded-[var(--r-md)] transition-colors hover:bg-[var(--bg-hover)]', palette !== null && 'bg-[var(--accent-soft)]')}
          onClick={() => setPalette((current) => current ? null : tool.tool === 'highlighter' ? 'highlighter' : 'pen')}
        >
          <span className="size-5 rounded-full ring-1 ring-[var(--border-default)]" style={{ background: activeColor }} />
        </button>
      </Tooltip>
      <span className="hidden shrink-0 whitespace-nowrap px-1 text-[length:var(--text-10)] text-[var(--text-tertiary)] lg:inline" aria-live="polite">{summary}</span>
      {tool.tool === 'shape' && (
        <TooltipIconButton label={t('inknote.shape.fill')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} active={Boolean(tool.shapeFill)} onClick={() => onChange({ shapeFill: tool.shapeFill ? null : tool.color })}><PaintBucket size={15}/></TooltipIconButton>
      )}
      <span className={divider} />
      <div className={cn('flex shrink-0 items-center gap-0.5', vertical && 'flex-col')} role="group" aria-label={t('inknote.toolbar.group.page')}>
        <TooltipIconButton label={t('inknote.action.pages')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onPages}><Files size={15} /></TooltipIconButton>
        <TooltipIconButton label={t('inknote.action.layers')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onLayers}><Layers size={15} /></TooltipIconButton>
        <TooltipIconButton label={t('inknote.action.record')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onRecord}><Mic size={15} /></TooltipIconButton>
        <TooltipIconButton label={t('inknote.action.read')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onRead}><Volume2 size={15} /></TooltipIconButton>
        <TooltipIconButton label={t('inknote.action.markup')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onMarkup}><Pencil size={15} /></TooltipIconButton>
        <TooltipIconButton label={t('inknote.sticker.title')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onStickers}><Smile size={15} /></TooltipIconButton>
        <TooltipIconButton label={t('inknote.versions.title')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onVersions}><History size={15} /></TooltipIconButton>
      </div>
      <span className={divider} />
      <div className={cn('flex shrink-0 items-center gap-0.5', vertical && 'flex-col')} role="group" aria-label={t('inknote.toolbar.group.note')}>
        <TooltipIconButton label={t('inknote.action.settings')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onSettings}><Settings size={15} /></TooltipIconButton>
        <TooltipIconButton label={t('inknote.links.title')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onLinks}><Link2 size={15} /></TooltipIconButton>
        <TooltipIconButton label={t('inknote.favorite.save')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onSaveFavorite}><Star size={15}/></TooltipIconButton>
        <TooltipIconButton label={t('inknote.action.ai')} size="sm" tooltipSide={vertical ? 'right' : 'bottom'} onClick={onAi}><Sparkles size={15} /></TooltipIconButton>
      </div>
      {showFavorites && favorites.length > 0 && (
        <div className={cn('flex shrink-0 items-center gap-1 border-l border-[var(--border-subtle)] pl-1', vertical && 'flex-col border-l-0 border-t pt-1')} role="group" aria-label={t('inknote.favorite.bar')}>
          {favorites.map((favorite, index) => (
            <Tooltip key={`${favorite.tool}:${favorite.color}:${favorite.width}:${index}`} label={t('inknote.favorite.apply', { tool: toolLabel(favorite.tool) })} side={vertical ? 'right' : 'bottom'}>
              <button
                type="button"
                aria-label={t('inknote.favorite.apply', { tool: toolLabel(favorite.tool) })}
                onClick={() => onApplyFavorite?.(favorite)}
                className="size-6 shrink-0 rounded-full ring-1 ring-[var(--border-default)]"
                style={{ background: favorite.color }}
              />
            </Tooltip>
          ))}
        </div>
      )}
      {palette && createPortal(
        <div
          ref={paletteRef}
          id={paletteId}
          data-inknote-palette=""
          data-placement={palettePosition?.placement}
          onKeyDown={handlePaletteKeyDown}
          className="fixed z-[var(--z-pop)] w-[min(92vw,430px)] overflow-y-auto rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-overlay)] p-2 shadow-[var(--shadow-pop)]"
          style={palettePosition ?? { top: 0, left: 0 }}
          role="group"
          aria-label={palette === 'highlighter' ? t('inknote.tool.highlighter') : t('inknote.text.color')}
        >
          <div className="mb-1 text-[length:var(--text-10)] font-medium text-[var(--text-tertiary)]">{palette === 'highlighter' ? t('inknote.tool.highlighter') : t('inknote.text.color')}</div>
          <div className="flex flex-wrap gap-1.5">
            {colors.map((color) => (
              <Tooltip key={color} label={color} side="bottom">
                <button
                  type="button"
                  aria-label={color}
                  aria-pressed={activeColor.toLowerCase() === color.toLowerCase()}
                  onClick={() => onChange({ color })}
                  className={cn('size-7 rounded-full ring-1 ring-[var(--border-default)]', activeColor.toLowerCase() === color.toLowerCase() && 'ring-2 ring-[var(--accent)]')}
                  style={{ background: color }}
                />
              </Tooltip>
            ))}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('inknote.settings.stroke_width')}</span>
            <Slider value={tool.width} min={1} max={30} step={0.5} onChange={(value) => onChange({ width: value })} label={t('inknote.settings.stroke_width')} className="flex-1" />
            <span className="w-9 shrink-0 text-end text-[length:var(--text-10)] tabular-nums text-[var(--text-tertiary)]">{tool.width}{t('inknote.unit.px')}</span>
          </div>
          {tool.tool === 'shape' && (
            <div className="mt-2 flex gap-1" role="group" aria-label={t('inknote.tool.shape')}>
              {SHAPES.map(({ id, labelKey, icon: Icon }) => (
                <TooltipIconButton key={id} label={t(labelKey as MessageKey)} size="sm" active={tool.shape === id} onClick={() => onChange({ shape: id })}>
                  <Icon size={15} />
                </TooltipIconButton>
              ))}
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  )
}
