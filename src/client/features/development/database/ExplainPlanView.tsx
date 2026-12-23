import { useEffect, useMemo, useState } from 'react'
import { cn } from '../../../lib/cn'
import { t, type MessageKey } from '../../../lib/i18n'
import { Segmented } from '../../../components/form'
import { SvgFlow } from './SvgFlow'
import { layoutExplainTree, type ExplainPlanRow } from './flow-layout'
import { buildPlanInsights } from './query-insights'

export type { ExplainPlanRow }

type NodeKind = 'scan' | 'search' | 'temp' | 'routine' | 'subquery' | 'other'

const KIND_LABEL: Record<NodeKind, string> = {
  scan: 'SCAN',
  search: 'SEARCH',
  temp: 'TEMP',
  routine: 'CO-ROUTINE',
  subquery: 'SUBQUERY',
  other: 'STEP',
}

const KIND_CLASS: Record<NodeKind, string> = {
  scan: 'border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]',
  search: 'border-[var(--success)]/50 bg-[var(--success-soft)] text-[var(--success)]',
  temp: 'border-[var(--warning)]/50 bg-[var(--warning-soft)] text-[var(--warning)]',
  routine: 'border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]',
  subquery: 'border-[var(--danger)]/40 bg-[var(--danger-soft)] text-[var(--danger)]',
  other: 'border-[var(--border-subtle)] bg-[var(--bg-inset)] text-[var(--text-tertiary)]',
}

function classify(detail: string): NodeKind {
  const text = detail.toUpperCase()
  if (text.includes('SCAN')) return 'scan'
  if (text.includes('SEARCH')) return 'search'
  if (text.includes('USE TEMP') || text.includes('TEMP B-TREE') || text.includes('TEMP BUFFER')) return 'temp'
  if (text.includes('CO-ROUTINE')) return 'routine'
  if (text.includes('SUBQUERY') || text.includes('SCALAR') || text.includes('CORRELATED')) return 'subquery'
  return 'other'
}

type PlanCost = 'high' | 'medium' | 'low'

const COST_LABEL: Record<PlanCost, MessageKey> = {
  high: 'development.database.explain.cost_high',
  medium: 'development.database.explain.cost_medium',
  low: 'development.database.explain.cost_low',
}

const COST_CLASS: Record<PlanCost, string> = {
  high: 'bg-[var(--danger-soft)] text-[var(--danger)]',
  medium: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  low: 'bg-[var(--bg-inset)] text-[var(--text-quaternary)]',
}

/**
 * SQLite's EXPLAIN QUERY PLAN reports no numeric cost, so the marker is a heuristic: a full table
 * scan or a correlated subquery is where rows multiply, an index search or a co-routine is not.
 */
function planCost(kind: NodeKind): PlanCost {
  if (kind === 'scan' || kind === 'subquery') return 'high'
  if (kind === 'temp') return 'medium'
  return 'low'
}

export function estimatePlanRows(detail: string): number | null {
  const match = detail.match(/~\s*([\d,]+)\s*rows?/i)
  if (!match?.[1]) return null
  const parsed = Number(match[1].replace(/,/g, ''))
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function PlanRowEstimate({ detail }: { detail: string }) {
  const rows = estimatePlanRows(detail)
  if (rows === null) return null
  const heavy = rows >= 10_000
  const moderate = rows >= 1_000
  return (
    <span
      className={cn(
        'shrink-0 rounded px-1 py-0.5 font-mono text-[length:var(--text-10)]',
        heavy
          ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
          : moderate
            ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
            : 'bg-[var(--bg-inset)] text-[var(--text-tertiary)]',
      )}
    >
      {t('development.database.explain.estimated_rows', { count: rows })}
    </span>
  )
}

export function isExplainPlanResult(columns: string[]): boolean {
  const lower = columns.map((column) => column.toLowerCase())
  return lower.includes('id') && lower.includes('parent') && lower.includes('notused') && lower.includes('detail')
}

export function toExplainPlanRows(rows: unknown[][]): ExplainPlanRow[] {
  return rows
    .map((row) => ({
      id: Number(row[0]),
      parent: Number(row[1]),
      notused: Number(row[2]),
      detail: String(row[3] ?? ''),
    }))
    .filter((row) => Number.isFinite(row.id))
}

export function ExplainPlanView({ rows, sql, className }: { rows: ExplainPlanRow[]; sql?: string; className?: string }) {
  const layout = useMemo(() => layoutExplainTree(rows), [rows])
  const insights = useMemo(() => buildPlanInsights(sql ?? '', rows), [rows, sql])
  const depthById = useMemo(() => new Map(layout.nodes.map((node) => [node.id, node.depth ?? 0])), [layout])
  const [view, setView] = useState<'graph' | 'tree'>('graph')
  const [nodes, setNodes] = useState(layout.nodes)
  useEffect(() => { setNodes(layout.nodes) }, [layout])
  const move = (id: string, x: number, y: number) => {
    setNodes((current) => current.map((node) => node.id === id ? { ...node, x, y } : node))
  }
  const exportNode = (id: string) => {
    const row = rows.find((entry) => String(entry.id) === id)
    if (!row) return null
    const kind = classify(row.detail)
    return { title: KIND_LABEL[kind], lines: [row.detail] }
  }
  return (
    <div className={cn('flex h-full w-full flex-col gap-2', className)}>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[length:var(--text-11)]">
        <span role="status" className="rounded bg-[var(--bg-inset)] px-2 py-1 text-[var(--text-tertiary)]">
          {t('development.database.explain.insights_summary', { scans: insights.scans.length, temp: insights.tempBtrees })}
        </span>
        <Segmented
          size="sm"
          value={view}
          onChange={setView}
          label={t('development.database.explain.view')}
          options={[
            { value: 'graph', label: t('development.database.explain.view_graph') },
            { value: 'tree', label: t('development.database.explain.view_tree') },
          ]}
        />
        {insights.suggestions.length > 0 && (
          <ul aria-label={t('development.database.explain.suggestions_label')} className="flex min-w-0 flex-wrap gap-1.5">
            {insights.suggestions.map((suggestion) => (
              <li key={`${suggestion.table}:${suggestion.columns.join(',')}`} className="rounded bg-[var(--warning-soft)] px-2 py-1 text-[var(--warning)]">
                {t('development.database.explain.index_suggestion', { table: suggestion.table, columns: suggestion.columns.join(', ') })}
              </li>
            ))}
          </ul>
        )}
      </div>
      {view === 'tree' ? (
        <ul aria-label={t('development.database.explain.view_tree')} className="min-h-0 flex-1 overflow-auto rounded-[var(--r-md)] border border-[var(--border-subtle)]">
          {rows.map((row) => {
            const kind = classify(row.detail)
            const cost = planCost(kind)
            const depth = depthById.get(String(row.id)) ?? 0
            return (
              <li
                key={row.id}
                data-plan-depth={depth}
                className="flex items-start gap-2 border-b border-[var(--border-subtle)] px-2 py-1 last:border-b-0"
                style={{ paddingLeft: 8 + depth * 18 }}
              >
                <span className={cn('mt-0.5 shrink-0 rounded px-1 py-0.5 font-mono text-[length:var(--text-10)] font-semibold', KIND_CLASS[kind])}>
                  {KIND_LABEL[kind]}
                </span>
                <span className="min-w-0 flex-1 font-mono text-[length:var(--text-11)] leading-relaxed break-words text-[var(--text-secondary)]">{row.detail}</span>
                <PlanRowEstimate detail={row.detail} />
                <span className={cn('mt-0.5 shrink-0 rounded px-1 py-0.5 text-[length:var(--text-10)]', COST_CLASS[cost])}>
                  {t(COST_LABEL[cost])}
                </span>
              </li>
            )
          })}
        </ul>
      ) : (
        <SvgFlow
          nodes={nodes}
          edges={layout.edges}
          onNodesChange={move}
          renderNode={(id) => {
            const row = rows.find((entry) => String(entry.id) === id)
            if (!row) return null
            const kind = classify(row.detail)
            const cost = planCost(kind)
            return (
              <div className={cn('min-w-full rounded-[var(--r-md)] border bg-[var(--bg-overlay)] px-2.5 py-1.5 shadow-[var(--shadow-pop)]', KIND_CLASS[kind])}>
                <span className="mb-1 inline-block rounded px-1 py-0.5 font-mono text-[length:var(--text-11)] font-semibold tracking-wide">
                  {KIND_LABEL[kind]}
                </span>
                <span className={cn('ml-1 inline-block rounded px-1 py-0.5 text-[length:var(--text-10)]', COST_CLASS[cost])}>
                  {t(COST_LABEL[cost])}
                </span>
                <div className="font-mono text-[length:var(--text-11)] leading-snug break-words">{row.detail}</div>
                <div className="mt-1"><PlanRowEstimate detail={row.detail} /></div>
              </div>
            )
          }}
          nodeLabel={(id) => t('development.database.explain.node_label', { id })}
          exportNode={exportNode}
          exportName="inkstone-explain-plan"
          onError={(message) => {
            console.warn('[inkstone] explain plan export failed:', message)
          }}
          className="h-full min-h-0 w-full flex-1"
        />
      )}
    </div>
  )
}
