import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { Download, Maximize2, Minus, Plus } from 'lucide-react'
import { cn } from '../../../lib/cn'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { IconButton, Spinner } from '../../../components/primitives'
import { Tooltip } from '../../../components/overlay'
import type { FlowEdgeDef, FlowNodeLayout } from './flow-layout'
import { downloadFlowPng, edgeGeometry, FLOW_FONT_FAMILY, type FlowExportNode } from './flow-export'

export type { FlowEdgeDef, FlowNodeLayout } from './flow-layout'
export type { FlowExportNode } from './flow-export'

export interface SvgFlowProps {
  nodes: FlowNodeLayout[]
  edges: FlowEdgeDef[]
  renderNode: (id: string) => ReactNode
  nodeLabel?: (id: string) => string
  selectedId?: string | null
  onSelect?: (id: string | null) => void
  onNodesChange?: (id: string, x: number, y: number) => void
  onNodeContextMenu?: (id: string, point: { x: number; y: number }) => void
  exportNode?: (id: string) => FlowExportNode | null
  exportName?: string
  onError?: (message: string) => void
  className?: string
  selectionMode?: 'pan' | 'marquee'
  selectedIds?: ReadonlySet<string>
  onSelectionChange?: (ids: Set<string>) => void
  selectedEdgeId?: string | null
  onEdgeSelect?: (edgeId: string | null) => void
  edgeLabel?: (edge: FlowEdgeDef) => string
  onEdgeEdit?: (edgeId: string) => void
  onEdgeDelete?: (edgeId: string) => void
  onDeleteSelection?: () => void
  snapGrid?: number
  viewport?: Viewport
  onViewportChange?: (viewport: Viewport) => void
  renderOverlay?: (viewport: Viewport) => ReactNode
  onNodeDoubleClick?: (id: string) => void
}

export interface Viewport {
  x: number
  y: number
  zoom: number
}

interface MarqueeState {
  startX: number
  startY: number
  currentX: number
  currentY: number
  additive: boolean
  moved: boolean
}

interface DragState {
  mode: 'pan' | 'node'
  startX: number
  startY: number
  origin: Viewport
  nodeId?: string
  nodeStart?: { x: number; y: number }
}

const MIN_ZOOM = 0.02
const MAX_ZOOM = 2.5
const ZOOM_STEP = 1.2
const FIT_PADDING = 40
const FIT_MAX_ZOOM = 1.2
const FIT_MIN_ZOOM = 0.02
const NODE_NUDGE = 12
const NODE_NUDGE_FINE = 1
const PAN_STEP = 40
const NODE_VIEW_PADDING = 24
const MINIMAP_WIDTH = 120
const MINIMAP_MIN_HEIGHT = 40
const MINIMAP_MAX_HEIGHT = 160
const MINIMAP_MIN_NODE_PX = 2
const ARROW_MARKER_ID = 'arrow'

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

export function SvgFlow({
  nodes,
  edges,
  renderNode,
  nodeLabel,
  selectedId,
  onSelect,
  onNodesChange,
  onNodeContextMenu,
  exportNode,
  exportName = 'flow',
  onError,
  className,
  selectionMode = 'pan',
  selectedIds,
  onSelectionChange,
  selectedEdgeId,
  onEdgeSelect,
  edgeLabel,
  onEdgeEdit,
  onEdgeDelete,
  onDeleteSelection,
  snapGrid,
  viewport: controlledViewport,
  onViewportChange,
  renderOverlay,
  onNodeDoubleClick,
}: SvgFlowProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const pointerFocus = useRef(false)
  const fittedSignature = useRef<string | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [internalViewport, setInternalViewport] = useState<Viewport>({ x: 0, y: 0, zoom: 1 })
  const [internalSelected, setInternalSelected] = useState<string | null>(null)
  const [internalSelectedIds, setInternalSelectedIds] = useState<Set<string>>(() => new Set())
  const [internalEdge, setInternalEdge] = useState<string | null>(null)
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null)
  const [focusedEdgeId, setFocusedEdgeId] = useState<string | null>(null)
  const [marquee, setMarquee] = useState<MarqueeState | null>(null)
  const [exporting, setExporting] = useState(false)

  const viewport = controlledViewport ?? internalViewport
  const selected = selectedId !== undefined ? selectedId : internalSelected
  const activeEdge = selectedEdgeId !== undefined ? selectedEdgeId : internalEdge
  const selection = useMemo(() => {
    if (selectedIds) return selectedIds
    if (internalSelectedIds.size > 0) return internalSelectedIds
    return selected ? new Set([selected]) : new Set<string>()
  }, [internalSelectedIds, selected, selectedIds])
  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes])
  const navigableEdges = useMemo(
    () => edges.filter((edge) => nodeById.has(edge.source) && nodeById.has(edge.target)),
    [edges, nodeById],
  )
  const edgeFocusNodeIds = useMemo(() => {
    const ids = new Set<string>()
    for (const edge of edges) {
      if (edge.id !== activeEdge && edge.id !== focusedEdgeId) continue
      ids.add(edge.source)
      ids.add(edge.target)
    }
    return ids
  }, [activeEdge, edges, focusedEdgeId])
  const nodeSignature = nodes.map((node) => node.id).join('|')
  const shouldCull = nodes.length > 120

  const updateViewport = useCallback((next: Viewport) => {
    if (onViewportChange) onViewportChange(next)
    else setInternalViewport(next)
  }, [onViewportChange])

  const visibleRect = useMemo(() => {
    if (!shouldCull || size.width === 0 || size.height === 0) return null
    const margin = 240
    return {
      minX: -viewport.x / viewport.zoom - margin,
      minY: -viewport.y / viewport.zoom - margin,
      maxX: (size.width - viewport.x) / viewport.zoom + margin,
      maxY: (size.height - viewport.y) / viewport.zoom + margin,
    }
  }, [size.height, size.width, viewport])

  const visibleNodes = useMemo(() => {
    if (!visibleRect) return nodes
    return nodes.filter((node) => node.id === focusedNodeId
      || node.id === selected
      || edgeFocusNodeIds.has(node.id)
      || (node.x + node.width >= visibleRect.minX
        && node.x <= visibleRect.maxX
        && node.y + node.height >= visibleRect.minY
        && node.y <= visibleRect.maxY))
  }, [edgeFocusNodeIds, focusedNodeId, nodes, selected, visibleRect])

  const visibleEdges = useMemo(() => {
    if (!visibleRect) return edges
    return edges.filter((edge) => {
      if (edge.id === activeEdge || edge.id === focusedEdgeId) return true
      const source = nodeById.get(edge.source)
      const target = nodeById.get(edge.target)
      if (!source || !target) return false
      const padding = 160
      return Math.max(source.x + source.width, target.x + target.width) + padding >= visibleRect.minX
        && Math.min(source.x, target.x) - padding <= visibleRect.maxX
        && Math.max(source.y + source.height, target.y + target.height) + padding >= visibleRect.minY
        && Math.min(source.y, target.y) - padding <= visibleRect.maxY
    })
  }, [activeEdge, edges, focusedEdgeId, nodeById, visibleRect])

  const select = useCallback(
    (id: string | null) => {
      if (onSelectionChange) onSelectionChange(id ? new Set([id]) : new Set())
      else if (onSelect) onSelect(id)
      else setInternalSelected(id)
      if (onEdgeSelect) onEdgeSelect(null)
      else setInternalEdge(null)
    },
    [onEdgeSelect, onSelect, onSelectionChange],
  )

  const applySelection = useCallback(
    (ids: Set<string>) => {
      if (onSelectionChange) onSelectionChange(ids)
      else setInternalSelectedIds(ids)
      if (!onSelectionChange && onSelect) onSelect(ids.size === 1 ? [...ids][0] ?? null : null)
    },
    [onSelect, onSelectionChange],
  )

  const selectEdge = useCallback(
    (id: string | null) => {
      if (onEdgeSelect) onEdgeSelect(id)
      else setInternalEdge(id)
    },
    [onEdgeSelect],
  )

  const revealRect = useCallback((rect: { x: number; y: number; width: number; height: number }) => {
    if (size.width === 0 || size.height === 0) return
    const left = rect.x * viewport.zoom + viewport.x
    const top = rect.y * viewport.zoom + viewport.y
    const right = left + rect.width * viewport.zoom
    const bottom = top + rect.height * viewport.zoom
    let x = viewport.x
    let y = viewport.y
    if (left < NODE_VIEW_PADDING) x += NODE_VIEW_PADDING - left
    else if (right > size.width - NODE_VIEW_PADDING) x -= right - (size.width - NODE_VIEW_PADDING)
    if (top < NODE_VIEW_PADDING) y += NODE_VIEW_PADDING - top
    else if (bottom > size.height - NODE_VIEW_PADDING) y -= bottom - (size.height - NODE_VIEW_PADDING)
    if (x !== viewport.x || y !== viewport.y) updateViewport({ ...viewport, x, y })
  }, [size.height, size.width, updateViewport, viewport])

  const revealNode = useCallback((id: string) => {
    const node = nodeById.get(id)
    if (node) revealRect(node)
  }, [nodeById, revealRect])

  const revealEdge = useCallback((id: string) => {
    const edge = edges.find((entry) => entry.id === id)
    if (!edge) return
    const source = nodeById.get(edge.source)
    const target = nodeById.get(edge.target)
    if (!source || !target) return
    const x = Math.min(source.x, target.x)
    const y = Math.min(source.y, target.y)
    revealRect({
      x,
      y,
      width: Math.max(source.x + source.width, target.x + target.width) - x,
      height: Math.max(source.y + source.height, target.y + target.height) - y,
    })
  }, [edges, nodeById, revealRect])

  const focusNode = useCallback((id: string) => {
    if (!nodeById.has(id)) return
    setFocusedNodeId(id)
    const focus = () => {
      const target = [...containerRef.current?.querySelectorAll<HTMLElement>('[data-flow-node]') ?? []]
        .find((element) => element.dataset.flowNode === id)
      target?.focus({ preventScroll: true })
    }
    focus()
    setTimeout(focus, 0)
  }, [nodeById])

  const focusEdge = useCallback((id: string) => {
    if (!edges.some((edge) => edge.id === id)) return
    setFocusedEdgeId(id)
    const focus = () => {
      const target = [...containerRef.current?.querySelectorAll<SVGElement>('[data-flow-edge]') ?? []]
        .find((element) => element.getAttribute('data-flow-edge') === id)
      target?.focus({ preventScroll: true })
    }
    focus()
    setTimeout(focus, 0)
  }, [edges])

  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const update = () => setSize({ width: element.clientWidth, height: element.clientHeight })
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const fitView = useCallback(() => {
    if (nodes.length === 0 || size.width === 0 || size.height === 0) return
    const minX = Math.min(...nodes.map((node) => node.x))
    const minY = Math.min(...nodes.map((node) => node.y))
    const maxX = Math.max(...nodes.map((node) => node.x + node.width))
    const maxY = Math.max(...nodes.map((node) => node.y + node.height))
    const boxWidth = Math.max(maxX - minX, 1)
    const boxHeight = Math.max(maxY - minY, 1)
    const zoom = clamp(
      Math.min((size.width - FIT_PADDING * 2) / boxWidth, (size.height - FIT_PADDING * 2) / boxHeight),
      FIT_MIN_ZOOM,
      FIT_MAX_ZOOM,
    )
    updateViewport({
      zoom,
      x: (size.width - boxWidth * zoom) / 2 - minX * zoom,
      y: (size.height - boxHeight * zoom) / 2 - minY * zoom,
    })
  }, [nodes, size, updateViewport])

  useEffect(() => {
    if (nodes.length === 0 || size.width === 0 || size.height === 0) return
    if (fittedSignature.current === nodeSignature) return
    fittedSignature.current = nodeSignature
    fitView()
  }, [fitView, nodeSignature, nodes.length, size.height, size.width])

  const zoomBy = useCallback((factor: number, centerX?: number, centerY?: number) => {
    const zoom = clamp(viewport.zoom * factor, MIN_ZOOM, MAX_ZOOM)
    if (zoom === viewport.zoom) return
    const rect = containerRef.current?.getBoundingClientRect()
    const pointX = centerX ?? (rect ? rect.width / 2 : 0)
    const pointY = centerY ?? (rect ? rect.height / 2 : 0)
    const worldX = (pointX - viewport.x) / viewport.zoom
    const worldY = (pointY - viewport.y) / viewport.zoom
    updateViewport({ zoom, x: pointX - worldX * zoom, y: pointY - worldY * zoom })
  }, [updateViewport, viewport])

  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      if (event.deltaY === 0) return
      const rect = element.getBoundingClientRect()
      const factor = event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP
      zoomBy(factor, event.clientX - rect.left, event.clientY - rect.top)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [zoomBy])

  const onBackgroundPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 && event.button !== 1) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[data-flow-node], button, a, input, textarea, select, [role="menu"]')) return
      selectEdge(null)
      if (selectionMode === 'marquee' && event.button === 0) {
        const rect = event.currentTarget.getBoundingClientRect()
        const startX = event.clientX - rect.left
        const startY = event.clientY - rect.top
        setMarquee({
          startX,
          startY,
          currentX: startX,
          currentY: startY,
          additive: event.ctrlKey || event.metaKey,
          moved: false,
        })
        if (typeof event.currentTarget.setPointerCapture === 'function') {
          event.currentTarget.setPointerCapture(event.pointerId)
        }
        event.currentTarget.focus({ preventScroll: true })
        return
      }
      dragRef.current = {
        mode: 'pan',
        startX: event.clientX,
        startY: event.clientY,
        origin: viewport,
      }
      if (typeof event.currentTarget.setPointerCapture === 'function') {
        event.currentTarget.setPointerCapture(event.pointerId)
      }
      event.currentTarget.focus({ preventScroll: true })
    },
    [selectEdge, selectionMode, viewport],
  )

  const onNodePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, id: string) => {
      if (event.button !== 0) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('button, a, input, textarea, select, [contenteditable="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      const additive = event.ctrlKey || event.metaKey
      if (additive && (onSelectionChange || selectedIds)) {
        const next = new Set(selection)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        applySelection(next)
      } else if (!selection.has(id) || selection.size > 1) {
        select(id)
      } else {
        selectEdge(null)
      }
      const node = nodeById.get(id)
      if (!node) return
      dragRef.current = {
        mode: 'node',
        startX: event.clientX,
        startY: event.clientY,
        origin: viewport,
        nodeId: id,
        nodeStart: { x: node.x, y: node.y },
      }
      if (typeof event.currentTarget.setPointerCapture === 'function') {
        event.currentTarget.setPointerCapture(event.pointerId)
      }
      pointerFocus.current = true
      event.currentTarget.focus({ preventScroll: true })
      pointerFocus.current = false
    },
    [applySelection, nodeById, onSelectionChange, select, selectEdge, selectedIds, selection, viewport],
  )

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (marquee) {
        const rect = containerRef.current?.getBoundingClientRect()
        if (!rect) return
        const currentX = event.clientX - rect.left
        const currentY = event.clientY - rect.top
        setMarquee({
          ...marquee,
          currentX,
          currentY,
          moved: marquee.moved || Math.abs(currentX - marquee.startX) > 3 || Math.abs(currentY - marquee.startY) > 3,
        })
        return
      }
      const drag = dragRef.current
      if (!drag) return
      if (drag.mode === 'pan') {
        const dx = event.clientX - drag.startX
        const dy = event.clientY - drag.startY
        updateViewport({ ...drag.origin, x: drag.origin.x + dx, y: drag.origin.y + dy })
        return
      }
      if (!drag.nodeId || !drag.nodeStart) return
      const dx = (event.clientX - drag.startX) / drag.origin.zoom
      const dy = (event.clientY - drag.startY) / drag.origin.zoom
      let nextX = drag.nodeStart.x + dx
      let nextY = drag.nodeStart.y + dy
      if (snapGrid && snapGrid > 0) {
        nextX = Math.round(nextX / snapGrid) * snapGrid
        nextY = Math.round(nextY / snapGrid) * snapGrid
      }
      onNodesChange?.(drag.nodeId, nextX, nextY)
    },
    [marquee, onNodesChange, snapGrid, updateViewport],
  )

  const onPointerUp = useCallback(() => {
    if (marquee) {
      const rect = containerRef.current?.getBoundingClientRect()
      if (rect) {
        const left = Math.min(marquee.startX, marquee.currentX)
        const top = Math.min(marquee.startY, marquee.currentY)
        const right = Math.max(marquee.startX, marquee.currentX)
        const bottom = Math.max(marquee.startY, marquee.currentY)
        const worldLeft = (left - viewport.x) / viewport.zoom
        const worldTop = (top - viewport.y) / viewport.zoom
        const worldRight = (right - viewport.x) / viewport.zoom
        const worldBottom = (bottom - viewport.y) / viewport.zoom
        const hits = new Set<string>()
        if (marquee.moved) {
          for (const node of nodes) {
            const intersects = node.x + node.width >= worldLeft
              && node.x <= worldRight
              && node.y + node.height >= worldTop
              && node.y <= worldBottom
            if (intersects) hits.add(node.id)
          }
        }
        const next = marquee.additive ? new Set([...selection, ...hits]) : hits
        applySelection(next)
        if (next.size === 0) selectEdge(null)
      }
      setMarquee(null)
    }
    dragRef.current = null
  }, [applySelection, marquee, nodes, selectEdge, selection, viewport])

  const onNodeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>, id: string) => {
      if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const focusableDescendants = [
          ...event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]',
          ),
        ]
        const isWrapper = event.target === event.currentTarget
        const isLastDescendant = focusableDescendants.at(-1) === event.target
        if (isWrapper && !event.shiftKey && focusableDescendants.length > 0) return
        if (!isWrapper && !isLastDescendant) return
        const index = nodes.findIndex((node) => node.id === id)
        const nextIndex = event.shiftKey ? index - 1 : index + 1
        if (nextIndex >= 0 && nextIndex < nodes.length) {
          event.preventDefault()
          focusNode(nodes[nextIndex]!.id)
        } else if (event.shiftKey && index === 0 && onEdgeSelect && navigableEdges.length > 0) {
          event.preventDefault()
          focusEdge(navigableEdges[navigableEdges.length - 1]!.id)
        }
        return
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        select(id)
        return
      }
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        if (!onNodeContextMenu) return
        event.preventDefault()
        event.stopPropagation()
        select(id)
        const rect = event.currentTarget.getBoundingClientRect()
        onNodeContextMenu(id, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
        return
      }
      if (!event.key.startsWith('Arrow') || !onNodesChange) return
      const node = nodeById.get(id)
      if (!node) return
      event.preventDefault()
      event.stopPropagation()
      const step = event.shiftKey ? NODE_NUDGE_FINE : NODE_NUDGE
      const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
      const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
      if (dx === 0 && dy === 0) return
      select(id)
      onNodesChange(id, node.x + dx, node.y + dy)
    },
    [focusEdge, focusNode, navigableEdges, nodeById, nodes, onEdgeSelect, onNodeContextMenu, onNodesChange, select],
  )

  const onNodeContextMenuEvent = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>, id: string) => {
      if (!onNodeContextMenu) return
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.focus({ preventScroll: true })
      select(id)
      onNodeContextMenu(id, { x: event.clientX, y: event.clientY })
    },
    [onNodeContextMenu, select],
  )

  const onEdgeKeyDown = useCallback(
    (event: ReactKeyboardEvent<SVGGElement>, id: string) => {
      if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const index = navigableEdges.findIndex((edge) => edge.id === id)
        const nextIndex = event.shiftKey ? index - 1 : index + 1
        if (event.shiftKey && index === 0) {
          event.preventDefault()
          containerRef.current?.focus({ preventScroll: true })
        } else if (nextIndex >= 0 && nextIndex < navigableEdges.length) {
          event.preventDefault()
          focusEdge(navigableEdges[nextIndex]!.id)
        } else if (!event.shiftKey && nodes.length > 0) {
          event.preventDefault()
          focusNode(nodes[0]!.id)
        }
        return
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        event.stopPropagation()
        selectEdge(id)
        return
      }
      if (event.key === 'F2' && onEdgeEdit) {
        event.preventDefault()
        event.stopPropagation()
        selectEdge(id)
        onEdgeEdit(id)
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (!onEdgeDelete && !(activeEdge === id && onDeleteSelection)) return
        event.preventDefault()
        event.stopPropagation()
        selectEdge(id)
        if (onEdgeDelete) {
          onEdgeDelete(id)
          setFocusedEdgeId(null)
          containerRef.current?.focus({ preventScroll: true })
        } else {
          onDeleteSelection?.()
        }
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        selectEdge(null)
        containerRef.current?.focus({ preventScroll: true })
      }
    },
    [activeEdge, focusEdge, focusNode, navigableEdges, nodes, onDeleteSelection, onEdgeDelete, onEdgeEdit, selectEdge],
  )

  const onCanvasKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented) return
      const target = event.target instanceof Element ? event.target : null
      const editing = target?.closest('input, textarea, select, [contenteditable="true"]')
      if (
        !editing
        && event.key === 'Tab'
        && !event.ctrlKey
        && !event.metaKey
        && !event.altKey
        && event.target === event.currentTarget
        && !event.shiftKey
      ) {
        const firstEdge = onEdgeSelect ? navigableEdges[0] : undefined
        if (firstEdge) {
          event.preventDefault()
          focusEdge(firstEdge.id)
          return
        }
        if (nodes.length > 0) {
          event.preventDefault()
          focusNode(nodes[0]!.id)
          return
        }
      }
      if (!editing && event.target === event.currentTarget && event.key.startsWith('Arrow')) {
        const dx = event.key === 'ArrowLeft' ? 1 : event.key === 'ArrowRight' ? -1 : 0
        const dy = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
        if (dx === 0 && dy === 0) return
        event.preventDefault()
        const distance = PAN_STEP / viewport.zoom
        updateViewport({ ...viewport, x: viewport.x + dx * distance, y: viewport.y + dy * distance })
        return
      }
      if (!editing && onDeleteSelection && (selection.size > 0 || activeEdge)) {
        if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault()
          onDeleteSelection()
          return
        }
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        zoomBy(ZOOM_STEP, size.width / 2, size.height / 2)
        return
      }
      if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        zoomBy(1 / ZOOM_STEP, size.width / 2, size.height / 2)
      }
    },
    [activeEdge, focusEdge, focusNode, navigableEdges, nodes, onDeleteSelection, onEdgeSelect, selection, size.height, size.width, updateViewport, viewport, zoomBy],
  )

  const downloadPng = useCallback(async () => {
    if (!exportNode || exporting) return
    setExporting(true)
    try {
      await downloadFlowPng(nodes, edges, exportNode, exportName)
    } catch {
      const message = t('development.database.flow.export_failed')
      if (onError) onError(message)
      else useUi.getState().toast({ title: message, tone: 'danger' })
    } finally {
      setExporting(false)
    }
  }, [edges, exportName, exportNode, exporting, nodes, onError])

  const minimap = useMemo(() => {
    if (nodes.length === 0) return null
    const minX = Math.min(...nodes.map((node) => node.x))
    const minY = Math.min(...nodes.map((node) => node.y))
    const maxX = Math.max(...nodes.map((node) => node.x + node.width))
    const maxY = Math.max(...nodes.map((node) => node.y + node.height))
    const boxWidth = Math.max(maxX - minX, 1)
    const boxHeight = Math.max(maxY - minY, 1)
    const scaleX = MINIMAP_WIDTH / boxWidth
    const scaleY = Math.min(scaleX, MINIMAP_MAX_HEIGHT / boxHeight)
    const height = Math.max(MINIMAP_MIN_HEIGHT, Math.round(boxHeight * scaleY))
    const viewRect = {
      x: (-viewport.x / viewport.zoom - minX) * scaleX,
      y: (-viewport.y / viewport.zoom - minY) * scaleY,
      width: (size.width / viewport.zoom) * scaleX,
      height: (size.height / viewport.zoom) * scaleY,
    }
    return { width: MINIMAP_WIDTH, height, scaleX, scaleY, minX, minY, viewRect }
  }, [nodes, size.height, size.width, viewport])

  return (
    <div
      ref={containerRef}
      data-flow-canvas="true"
      data-flow-zoom={viewport.zoom}
      role="region"
      aria-label={t('development.database.flow.canvas')}
      tabIndex={0}
      className={cn(
        'relative h-full w-full touch-none select-none overflow-hidden bg-[var(--bg-sunken)] outline-none',
        'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)]',
        className,
      )}
      onPointerDown={onBackgroundPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onCanvasKeyDown}
    >
      <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden={onEdgeSelect ? undefined : true}>
        <defs>
          <marker
            id={ARROW_MARKER_ID}
            markerWidth={8}
            markerHeight={8}
            refX={7}
            refY={4}
            orient="auto"
          >
            <path d="M0,0 L8,4 L0,8 Z" fill="var(--accent)" />
          </marker>
        </defs>
        <g transform={`translate(${viewport.x},${viewport.y}) scale(${viewport.zoom})`}>
          {visibleEdges.map((edge) => {
            const source = nodeById.get(edge.source)
            const target = nodeById.get(edge.target)
            if (!source || !target) return null
            const geometry = edgeGeometry(source, target)
            const isSelectedEdge = activeEdge === edge.id
            const isFocusedEdge = focusedEdgeId === edge.id
            const interactive = Boolean(onEdgeSelect)
            const shortcuts = [
              'Enter Space',
              onEdgeEdit ? 'F2' : null,
              onEdgeDelete || onDeleteSelection ? 'Delete' : null,
            ].filter(Boolean).join(' ')
            return (
              <g
                key={edge.id}
                data-flow-edge={edge.id}
                data-flow-edge-selected={isSelectedEdge ? 'true' : undefined}
                data-flow-edge-focused={isFocusedEdge ? 'true' : undefined}
                role={interactive ? 'button' : undefined}
                tabIndex={interactive ? 0 : undefined}
                aria-label={interactive ? (edgeLabel?.(edge) ?? edge.label ?? edge.id) : undefined}
                aria-pressed={interactive ? isSelectedEdge : undefined}
                aria-keyshortcuts={interactive ? shortcuts : undefined}
                className="outline-none"
                onFocus={() => {
                  setFocusedEdgeId(edge.id)
                  revealEdge(edge.id)
                }}
                onBlur={() => setFocusedEdgeId((current) => current === edge.id ? null : current)}
                onKeyDown={(event) => onEdgeKeyDown(event, edge.id)}
              >
                {interactive && (
                  <path
                    d={geometry.d}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={12}
                    style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                    onPointerDown={(event) => {
                      event.stopPropagation()
                      selectEdge(edge.id)
                    }}
                  />
                )}
                <path
                  d={geometry.d}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth={isSelectedEdge || isFocusedEdge ? 2.2 : 1.2}
                  strokeOpacity={isSelectedEdge || isFocusedEdge ? 1 : 0.65}
                  markerEnd={`url(#${ARROW_MARKER_ID})`}
                  style={interactive ? { pointerEvents: 'stroke', cursor: 'pointer' } : undefined}
                />
                {edge.label && (
                  <text
                    x={geometry.labelX}
                    y={geometry.labelY}
                    fontSize={9}
                    fontFamily={FLOW_FONT_FAMILY}
                    fill="var(--text-tertiary)"
                    textAnchor="middle"
                    style={{ pointerEvents: 'none' }}
                  >
                    {edge.label}
                  </text>
                )}
              </g>
            )
          })}
        </g>
      </svg>

      {renderOverlay && (
        <div className="pointer-events-none absolute inset-0" data-flow-overlay="true">
          {renderOverlay(viewport)}
        </div>
      )}

      <div
        data-flow-node-layer="true"
        className="absolute top-0 left-0"
        style={{
          transform: `translate(${viewport.x}px,${viewport.y}px) scale(${viewport.zoom})`,
          transformOrigin: '0 0',
        }}
      >
        {visibleNodes.map((node) => {
          const isSelected = selection.has(node.id)
          return (
            <div
              key={node.id}
              data-flow-node={node.id}
              role="group"
              tabIndex={0}
              aria-label={nodeLabel ? nodeLabel(node.id) : node.id}
              aria-current={isSelected ? 'true' : undefined}
              className={cn(
                'absolute touch-none rounded-[var(--r-lg)] outline-none',
                'focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-sunken)]',
                isSelected && 'ring-2 ring-[var(--accent)]',
              )}
              style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
              onPointerDown={(event) => onNodePointerDown(event, node.id)}
              onDoubleClick={() => onNodeDoubleClick?.(node.id)}
              onFocus={() => {
                setFocusedNodeId(node.id)
                if (!pointerFocus.current) revealNode(node.id)
              }}
              onBlur={(event) => {
                if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
                setFocusedNodeId((current) => current === node.id ? null : current)
              }}
              onKeyDown={(event) => onNodeKeyDown(event, node.id)}
              onContextMenu={(event) => onNodeContextMenuEvent(event, node.id)}
            >
              {renderNode(node.id)}
            </div>
          )
        })}
      </div>

      {marquee && marquee.moved && (
        <div
          data-flow-marquee="true"
          aria-hidden="true"
          className="pointer-events-none absolute z-10 border border-[var(--accent)] bg-[var(--accent-soft)] opacity-70"
          style={{
            left: Math.min(marquee.startX, marquee.currentX),
            top: Math.min(marquee.startY, marquee.currentY),
            width: Math.abs(marquee.currentX - marquee.startX),
            height: Math.abs(marquee.currentY - marquee.startY),
          }}
        />
      )}

      <div
        data-flow-controls="true"
        className="absolute right-3 bottom-3 flex flex-col gap-1"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <Tooltip label={t('development.database.flow.zoom_in')} side="left">
          <IconButton
            label={t('development.database.flow.zoom_in')}
            size="md"
            variant="secondary"
            className="bg-[var(--bg-overlay)] shadow-[var(--shadow-sm)]"
            onClick={() => zoomBy(ZOOM_STEP, size.width / 2, size.height / 2)}
          >
            <Plus size={14} />
          </IconButton>
        </Tooltip>
        <Tooltip label={t('development.database.flow.zoom_out')} side="left">
          <IconButton
            label={t('development.database.flow.zoom_out')}
            size="md"
            variant="secondary"
            className="bg-[var(--bg-overlay)] shadow-[var(--shadow-sm)]"
            onClick={() => zoomBy(1 / ZOOM_STEP, size.width / 2, size.height / 2)}
          >
            <Minus size={14} />
          </IconButton>
        </Tooltip>
        <Tooltip label={t('development.database.flow.fit_view')} side="left">
          <IconButton
            label={t('development.database.flow.fit_view')}
            size="md"
            variant="secondary"
            className="bg-[var(--bg-overlay)] shadow-[var(--shadow-sm)]"
            onClick={fitView}
          >
            <Maximize2 size={14} />
          </IconButton>
        </Tooltip>
        {exportNode && (
          <Tooltip label={t('development.database.flow.export_png')} side="left">
            <IconButton
              label={t('development.database.flow.export_png')}
              size="md"
              variant="secondary"
              className="bg-[var(--bg-overlay)] shadow-[var(--shadow-sm)]"
              onClick={() => void downloadPng()}
              disabled={exporting}
            >
              {exporting ? <Spinner size={13} /> : <Download size={14} />}
            </IconButton>
          </Tooltip>
        )}
      </div>

      {minimap && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-3 left-3 overflow-hidden rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-overlay)] p-1 shadow-[var(--shadow-sm)]"
        >
          <svg width={minimap.width} height={minimap.height} className="block">
            <rect width={minimap.width} height={minimap.height} fill="var(--bg-inset)" />
            {nodes.map((node) => (
              <rect
                key={node.id}
                x={(node.x - minimap.minX) * minimap.scaleX}
                y={(node.y - minimap.minY) * minimap.scaleY}
                width={Math.max(MINIMAP_MIN_NODE_PX, node.width * minimap.scaleX)}
                height={Math.max(MINIMAP_MIN_NODE_PX, node.height * minimap.scaleY)}
                rx={1.5}
                fill="var(--accent)"
                opacity={0.55}
              />
            ))}
            <rect
              x={minimap.viewRect.x}
              y={minimap.viewRect.y}
              width={minimap.viewRect.width}
              height={minimap.viewRect.height}
              fill="none"
              stroke="var(--text-secondary)"
              strokeWidth={1}
              strokeDasharray="3 2"
              opacity={0.6}
            />
          </svg>
        </div>
      )}
    </div>
  )
}
