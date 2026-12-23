import type { ReactNode, RefObject } from 'react'
import { GitBranch, Pencil } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { SvgFlow, type SvgFlowProps, type Viewport } from './SvgFlow'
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
}

export function ErdCanvas(props: ErdCanvasProps) {
  const {
    wrapperRef, mode, canEdit, onEnterEdit, nodes, edges, selectedIds, onSelectionChange,
    onNodesChange, onNodeContextMenu, onDeleteSelection, onNodeDoubleClick, selectedEdgeId,
    onEdgeSelect, tableById, onEdgeEdit, onEdgeDelete, viewport, onViewportChange, exportNode,
    relationDrag, renderNode, tableCount, edgeCount, edgeRouting, isEmpty,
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
        renderOverlay={() => {
          if (!relationDrag) return null
          return (
            <svg className="absolute inset-0 size-full" aria-hidden="true">
              <line
                x1={relationDrag.screenX}
                y1={relationDrag.screenY}
                x2={relationDrag.currentX}
                y2={relationDrag.currentY}
                stroke="var(--accent)"
                strokeWidth={1.5}
                strokeDasharray="4 3"
              />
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
