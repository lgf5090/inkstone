import { Download, Maximize2, Minus, Plus } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { IconButton, Spinner } from '../../../components/primitives'
import { Tooltip } from '../../../components/overlay'
import type { FlowNodeLayout } from './flow-layout'
import type { FlowExportNode } from './flow-export'
import { MINIMAP_MIN_NODE_PX, ZOOM_STEP } from './svg-flow-types'

type Minimap = {
  width: number
  height: number
  scaleX: number
  scaleY: number
  minX: number
  minY: number
  viewRect: { x: number; y: number; width: number; height: number }
} | null

type SvgFlowChromeProps = {
  minimap: Minimap
  nodes: FlowNodeLayout[]
  viewportSize: { width: number; height: number }
  zoomBy: (factor: number, centerX?: number, centerY?: number) => void
  fitView: () => void
  exportNode?: (id: string) => FlowExportNode | null
  exporting: boolean
  downloadPng: () => Promise<void>
}

export function SvgFlowChrome({
  minimap, nodes, viewportSize, zoomBy, fitView, exportNode, exporting, downloadPng,
}: SvgFlowChromeProps) {
  return (
    <>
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
          onClick={() => zoomBy(ZOOM_STEP, viewportSize.width / 2, viewportSize.height / 2)}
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
          onClick={() => zoomBy(1 / ZOOM_STEP, viewportSize.width / 2, viewportSize.height / 2)}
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

    </>
  )
}
