import type { ReactNode } from 'react'
import type { FlowEdgeDef, FlowNodeLayout } from './flow-layout'
import type { FlowExportNode } from './flow-export'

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
  edgeRouting?: 'curved' | 'orthogonal'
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

export interface MarqueeState {
  startX: number
  startY: number
  currentX: number
  currentY: number
  additive: boolean
  moved: boolean
}

export interface DragState {
  mode: 'pan' | 'node'
  startX: number
  startY: number
  origin: Viewport
  nodeId?: string
  nodeStart?: { x: number; y: number }
}

export const MIN_ZOOM = 0.02
export const MAX_ZOOM = 2.5
export const ZOOM_STEP = 1.2
export const FIT_PADDING = 40
export const FIT_MAX_ZOOM = 1.2
export const FIT_MIN_ZOOM = 0.02
export const NODE_NUDGE = 12
export const NODE_NUDGE_FINE = 1
export const PAN_STEP = 40
export const NODE_VIEW_PADDING = 24
export const MINIMAP_WIDTH = 120
export const MINIMAP_MIN_HEIGHT = 40
export const MINIMAP_MAX_HEIGHT = 160
export const MINIMAP_MIN_NODE_PX = 2
export const ARROW_MARKER_ID = 'arrow'

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}


