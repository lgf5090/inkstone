import type { ReactNode, RefObject } from 'react'
import { GitBranch, Pencil } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { SvgFlow, type SvgFlowProps, type Viewport } from './SvgFlow'
import type { DiagramGroup } from './diagram-layout'
import type { RelationDrag } from './erd-view-support'
import { notify } from './erd-view-support'

type ErdCanvasProps = {
  wrapperRef: RefObject<HTMLDivElement | null>
  mode: 'view' | 'edit'
  canEdit: boolean
  onEnterEdit: () => void
  nodes: SvgFlowProps['nodes']
  edges: SvgFlowProps['edges']
  selectedIds: Set<string>
  onSelectionChange: SvgFlowProps['onSelectionChange']
  onNodesChange: SvgFlowProps['onNodesChange']
  onNodeContextMenu: SvgFlowProps['onNodeContextMenu']
  onDeleteSelection?: SvgFlowProps['onDeleteSelection']
  onNodeDoubleClick?: SvgFlowProps['onNodeDoubleClick']
  selectedEdgeId: string | null
  onEdgeSelect?: SvgFlowProps['onEdgeSelect']
  tableById: Map<string, import('./diagram').DiagramTable>
  onEdgeEdit?: SvgFlowProps['onEdgeEdit']
  onEdgeDelete?: SvgFlowProps['onEdgeDelete']
  viewport: Viewport
  onViewportChange: (viewport: Viewport) => void
  exportNode: SvgFlowProps['exportNode']
  relationDrag: RelationDrag | null
  renderNode: (id: string) => ReactNode
  tableCount: number
  edgeCount: number
  edgeRouting?: SvgFlowProps['edgeRouting']
  isEmpty: boolean
  groups?: DiagramGroup[]
  onRemoveGroup?: (id: string) => void
}

export function ErdCanvas(props: ErdCanvasProps) {
  const {
    wrapperRef, mode, canEdit, onEnterEdit, nodes, edges, selectedIds, onSelectionChange,
    onNodesChange, onNodeContextMenu, onDeleteSelection, onNodeDoubleClick, selectedEdgeId,
    onEdgeSelect, tableById, onEdgeEdit, onEdgeDelete, viewport, onViewportChange, exportNode,
    relationDrag, renderNode, tableCount, edgeCount, edgeRouting, isEmpty, groups = [], onRemoveGroup,
  } = props
  return (
    <div ref={wrapperRef} className="relative min-h-0 flex-1">
      {mode === 'view' && canEdit && (
        <div className="absolute top-3 left-3 z-10">
          <Button variant="secondary" size="sm" className="bg-[var(--bg-overlay)] shadow-[var(--shadow-sm)]" onClick={onEnterEdit}>
            <Pencil size={13} />
            {t('development.database.diagram.edit')}
          </Button>
        </div>
      )}

      <SvgFlow
        nodes={nodes}
        edges={edges}
        selectedIds={selectedIds}
        onSelectionChange={onSelectionChange}
        selectionMode={mode === 'edit' ? 'marquee' : 'pan'}
        snapGrid={mode === 'edit' ? 24 : undefined}
        edgeRouting={edgeRouting}
        onNodesChange={onNodesChange}
        onNodeContextMenu={onNodeContextMenu}
        onDeleteSelection={mode === 'edit' ? onDeleteSelection : undefined}
        onNodeDoubleClick={onNodeDoubleClick}
        selectedEdgeId={selectedEdgeId}
        onEdgeSelect={mode === 'edit' ? onEdgeSelect : undefined}
        edgeLabel={(edge) => {
          const source = tableById.get(edge.source)?.name ?? edge.source
          const target = tableById.get(edge.target)?.name ?? edge.target
          return `${t('development.database.diagram.relation_title')}: ${edge.label ?? edge.id} (${source} → ${target})`
        }}
        onEdgeEdit={mode === 'edit' ? onEdgeEdit : undefined}
        onEdgeDelete={mode === 'edit' ? onEdgeDelete : undefined}
        viewport={viewport}
        onViewportChange={onViewportChange}
        nodeLabel={(id) => t('development.database.erd.node_label', { table: id })}
        exportNode={exportNode}
        exportName="inkstone-erd"
        onError={(message) => notify(message, 'danger')}
        renderOverlay={(currentViewport) => {
          const nodeMap = new Map(nodes.map((node) => [node.id, node]))
          const boxes = groups.flatMap((group) => {
            const members = group.nodeIds
              .map((id) => nodeMap.get(id))
              .filter((node): node is NonNullable<typeof node> => node !== undefined)
            if (members.length === 0) return []
            const padding = 18
            const minX = Math.min(...members.map((node) => node.x)) - padding
            const minY = Math.min(...members.map((node) => node.y)) - padding - 16
            const maxX = Math.max(...members.map((node) => node.x + node.width)) + padding
            const maxY = Math.max(...members.map((node) => node.y + node.height)) + padding
            return [{ group, x: minX, y: minY, width: maxX - minX, height: maxY - minY + 16 }]
          })
          if (boxes.length === 0 && !relationDrag) return null
          return (
            <svg className="absolute inset-0 size-full" aria-hidden="true">
              <g transform={`translate(${currentViewport.x} ${currentViewport.y}) scale(${currentViewport.zoom})`}>
                {boxes.map(({ group, x, y, width, height }) => (
                  <g key={group.id} data-erd-group={group.id}>
                    <rect
                      x={x}
                      y={y}
                      width={width}
                      height={height}
                      rx={14}
                      fill="var(--accent)"
                      fillOpacity={0.06}
                      stroke="var(--accent)"
                      strokeOpacity={0.45}
                      strokeWidth={1.5}
                      strokeDasharray="6 4"
                    />
                    <text
                      x={x + 12}
                      y={y + 18}
                      fill="var(--accent)"
                      fontSize={12}
                      fontWeight={600}
                      style={{ pointerEvents: 'auto', cursor: onRemoveGroup ? 'pointer' : 'default' }}
                      onClick={() => onRemoveGroup?.(group.id)}
                    >
                      {group.name}
                    </text>
                  </g>
                ))}
              </g>
              {relationDrag && (
                <line
                  x1={relationDrag.screenX}
                  y1={relationDrag.screenY}
                  x2={relationDrag.currentX}
                  y2={relationDrag.currentY}
                  stroke="var(--accent)"
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                />
              )}
            </svg>
          )
        }}
        renderNode={renderNode}
      />

      <div
        data-erd-stats="true"
        data-tables={tableCount}
        data-foreign-keys={edgeCount}
        className="pointer-events-none absolute top-3 left-1/2 z-[var(--z-sticky)] flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-overlay)] px-3 py-1 text-[length:var(--text-11)] text-[var(--text-tertiary)] shadow-[var(--shadow-sm)]"
      >
        <GitBranch size={12} aria-hidden="true" />
        {t('development.database.erd.stats', {
          tables: tableCount,
          foreignKeys: edgeCount,
        })}
      </div>

      {isEmpty && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[length:var(--text-13)] text-[var(--text-tertiary)]">
          {t('development.database.erd.empty')}
        </div>
      )}
    </div>


  )
}
