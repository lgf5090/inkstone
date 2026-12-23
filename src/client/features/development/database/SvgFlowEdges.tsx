import type { Dispatch, SetStateAction } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { FlowEdgeDef, FlowNodeLayout } from './flow-layout'
import { ARROW_MARKER_ID, type SvgFlowProps } from './svg-flow-types'
import { edgeGeometry, FLOW_FONT_FAMILY } from './flow-export'
import { orthogonalGeometry } from './erd-enhancements'
import type { Viewport } from './svg-flow-types'

type SvgFlowEdgesProps = {
  viewport: Viewport
  visibleEdges: FlowEdgeDef[]
  nodeById: Map<string, FlowNodeLayout>
  activeEdge: string | null
  focusedEdgeId: string | null
  onEdgeSelect?: SvgFlowProps['onEdgeSelect']
  onEdgeEdit?: SvgFlowProps['onEdgeEdit']
  onEdgeDelete?: SvgFlowProps['onEdgeDelete']
  onDeleteSelection?: SvgFlowProps['onDeleteSelection']
  edgeLabel?: SvgFlowProps['edgeLabel']
  routing?: SvgFlowProps['edgeRouting']
  setFocusedEdgeId: Dispatch<SetStateAction<string | null>>
  revealEdge: (id: string) => void
  onEdgeKeyDown: (event: ReactKeyboardEvent<SVGGElement>, id: string) => void
  selectEdge: (id: string) => void
}

export function SvgFlowEdges({
  viewport, visibleEdges, nodeById, activeEdge, focusedEdgeId, onEdgeSelect, onEdgeEdit, onEdgeDelete,
  onDeleteSelection, edgeLabel, routing, setFocusedEdgeId, revealEdge, onEdgeKeyDown, selectEdge,
}: SvgFlowEdgesProps) {
  return (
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
          const geometry = routing === 'orthogonal' ? orthogonalGeometry(source, target) : edgeGeometry(source, target)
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


  )
}
