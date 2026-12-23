import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { ParsedTable, SchemaModel } from '@shared/development/database/types'
import { cn } from '../../../lib/cn'
import { t } from '../../../lib/i18n'
import { confirm } from '../../../components/overlay'
import { Button } from '../../../components/primitives'
import {
  ERD_NODE_HEADER_HEIGHT,
  ERD_NODE_ROW_HEIGHT,
  buildErdLayout,
  erdNodeHeight,
} from './flow-layout'
import {
  clampPosition,
  createDiagramTable,
  diagramSignature,
  diagramTablesToParsedTables,
  duplicateTable,
  findTable,
  nextTablePosition,
  relationshipLabel,
  renameTableInDraft,
  schemaToDiagram,
  syncRelationships,
  type DiagramDraft,
  type DiagramPositions,
  type DiagramTable,
} from './diagram'
import { makeDiagramId } from './constraints'
import { useErdDraftHistory } from './use-erd-draft-history'
import { loadDiagramGroups, loadDiagramPositions, saveDiagramGroups, saveDiagramPositions, type DiagramGroup } from './diagram-layout'
import { downloadFlowPng, downloadFlowSvg } from './flow-export'
import { downloadTextFile } from './export-utils'
import { schemaToMarkdown, schemaToMermaid } from './export-doc'
import { documentLabels } from './export-doc-labels'
import { buildDiagramDdl, type DiagramDdlPlan } from './diagram-ddl'
import { validateDiagram, type DiagramIssue } from './diagram-issues'
import { type FlowExportNode, type Viewport } from './SvgFlow'
import { ErdToolbar, type ErdExportFormat } from './ErdToolbar'
import { focusNeighborhood } from './erd-enhancements'
import { ErdCanvas } from './ErdCanvas'
import { ErdDialogs } from './ErdDialogs'
import { renderErdNode } from './ErdNodeCard'
import { manualWarning, notify, tableSignature, uniqueTableName, withTables, type ErdMenuState, type RelationDrag } from './erd-view-support'
import { buildErdMenuItems } from './erd-view-menu'
import { type RelationshipInput } from './RelationshipDialog'
import { type CreateTableColumn } from './TableCreateDialog'

export interface ErdViewProps {
  tables: ParsedTable[]
  schema?: SchemaModel
  className?: string
  editable?: boolean
  connectionKey?: string
  ensureWritable?: () => Promise<boolean>
  onApplyDdl?: (statements: string[]) => Promise<void>
  onDirtyChange?: (dirty: boolean) => void
  remote?: boolean
  onOpenData?: (table: string) => void
  onOpenSchema?: (table: string) => void
}

export function ErdView({
  tables,
  schema,
  className,
  editable = false,
  connectionKey = 'default',
  ensureWritable,
  onApplyDdl,
  onDirtyChange,
  remote = false,
  onOpenData,
  onOpenSchema,
}: ErdViewProps) {
  const fullSchema = useMemo<SchemaModel>(() => schema ?? withTables(tables), [schema, tables])
  const canEdit = editable && Boolean(onApplyDdl)
  const [mode, setMode] = useState<'view' | 'edit'>('view')
  const [viewNodes, setViewNodes] = useState(() => buildErdLayout(fullSchema.tables).nodes)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  const [focusedTable, setFocusedTable] = useState<string | null>(null)
  const [groups, setGroups] = useState<DiagramGroup[]>(() => loadDiagramGroups(connectionKey))
  const [edgeRouting, setEdgeRouting] = useState<'curved' | 'orthogonal'>('curved')
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, zoom: 1 })
  const [menu, setMenu] = useState<ErdMenuState | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [rename, setRename] = useState<{ tableId: string; value: string } | null>(null)
  const [relationDialog, setRelationDialog] = useState<{ initial: Partial<RelationshipInput> } | null>(null)
  const [preview, setPreview] = useState<DiagramDdlPlan | null>(null)
  const [saving, setSaving] = useState(false)
  const [schemaChanged, setSchemaChanged] = useState(false)
  const [relationDrag, setRelationDrag] = useState<RelationDrag | null>(null)
  const relationDragRef = useRef<RelationDrag | null>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const lastSchemaKey = useRef(tableSignature(fullSchema))
  const {
    draft: historyDraft,
    dirty,
    canUndo,
    canRedo,
    getDraft,
    push: pushHistory,
    undo: undoHistory,
    redo: redoHistory,
    reset: resetHistory,
    markSaved,
  } = useErdDraftHistory(diagramSignature)
  const draft = mode === 'edit' ? historyDraft : null
  const issues = useMemo<DiagramIssue[]>(() => (draft ? validateDiagram(draft) : []), [draft, mode])
  const positions = useMemo<DiagramPositions>(() => {
    if (!draft) return {}
    return Object.fromEntries(draft.tables.map((table) => [table.name, { x: table.x, y: table.y }]))
  }, [draft])

  useEffect(() => {
    relationDragRef.current = relationDrag
  }, [relationDrag])

  useEffect(() => {
    setGroups(loadDiagramGroups(connectionKey))
  }, [connectionKey])

  const createGroup = () => {
    if (selectedIds.size === 0) return
    const next: DiagramGroup = {
      id: `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: t('development.database.diagram.group_default', { index: groups.length + 1 }),
      nodeIds: [...selectedIds],
    }
    const updated = [...groups, next].filter((group) => [...group.nodeIds].some((id) => (
      mode === 'edit' && draft ? draft.tables.some((table) => table.id === id) : fullSchema.tables.some((table) => table.name === id)
    )))
    setGroups(updated)
    saveDiagramGroups(connectionKey, updated)
  }

  const removeGroup = (id: string) => {
    const updated = groups.filter((group) => group.id !== id)
    setGroups(updated)
    saveDiagramGroups(connectionKey, updated)
  }

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  useEffect(() => {
    if (!draft) return
    const timer = window.setTimeout(() => saveDiagramPositions(connectionKey, positions), 300)
    return () => window.clearTimeout(timer)
  }, [connectionKey, positions, draft])

  useEffect(() => {
    if (!relationDrag) return
    const onMove = (event: PointerEvent) => {
      const current = relationDragRef.current
      const rect = wrapperRef.current?.getBoundingClientRect()
      if (!current || !rect) return
      const currentX = event.clientX - rect.left
      const currentY = event.clientY - rect.top
      setRelationDrag({
        ...current,
        currentX,
        currentY,
        moved: current.moved
          || Math.abs(event.clientX - current.startClientX) > 3
          || Math.abs(event.clientY - current.startClientY) > 3,
      })
    }
    const onUp = (event: PointerEvent) => {
      const current = relationDragRef.current
      setRelationDrag(null)
      if (!current) return
      if (!current.moved) {
        setRelationDialog({ initial: { startTableId: current.sourceTable, startColumns: [current.sourceColumn] } })
        return
      }
      if (typeof document.elementFromPoint !== 'function') return
      const target = document.elementFromPoint(event.clientX, event.clientY)
      const column = target instanceof Element ? target.closest('[data-erd-column]') : null
      if (!(column instanceof HTMLElement)) return
      const tableId = column.getAttribute('data-erd-table')
      const columnName = column.getAttribute('data-erd-column')
      if (!tableId || !columnName) return
      if (tableId === current.sourceTable && columnName === current.sourceColumn) return
      setRelationDialog({
        initial: {
          startTableId: current.sourceTable,
          startColumns: [current.sourceColumn],
          endTableId: tableId,
          endColumns: [columnName],
        },
      })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [relationDrag !== null])

  useEffect(() => {
    if (mode !== 'edit') return
    const nextKey = tableSignature(fullSchema)
    if (lastSchemaKey.current === nextKey) return
    lastSchemaKey.current = nextKey
    if (dirty) {
      setSchemaChanged(true)
      return
    }
    const next = schemaToDiagram(fullSchema, loadDiagramPositions(connectionKey))
    resetHistory(next)
    setSchemaChanged(false)
  }, [connectionKey, dirty, fullSchema, mode, resetHistory, schema])

  const pushDraft = useCallback((next: DiagramDraft, coalesceKey?: string) => {
    pushHistory(next, coalesceKey ? { coalesceKey } : undefined)
  }, [pushHistory])

  const enterEdit = () => {
    const next = schemaToDiagram(fullSchema, loadDiagramPositions(connectionKey))
    resetHistory(next)
    setMode('edit')
    setSchemaChanged(false)
    setSelectedIds(new Set())
    setSelectedEdgeId(null)
    lastSchemaKey.current = tableSignature(fullSchema)
  }

  const exitEdit = async () => {
    if (dirty) {
      const ok = await confirm({
        title: t('development.database.diagram.discard_title'),
        description: t('development.database.diagram.discard_description'),
        confirmLabel: t('development.database.diagram.exit'),
        tone: 'danger',
      })
      if (!ok) return
    }
    setMode('view')
    setSelectedIds(new Set())
    setSelectedEdgeId(null)
    setPreview(null)
    setRelationDialog(null)
    setRelationDrag(null)
    setRename(null)
    setSchemaChanged(false)
  }

  const reloadFromSchema = () => {
    const next = schemaToDiagram(fullSchema, loadDiagramPositions(connectionKey))
    resetHistory(next)
    setSchemaChanged(false)
    setSelectedIds(new Set())
    setSelectedEdgeId(null)
    lastSchemaKey.current = tableSignature(fullSchema)
  }

  const undo = () => {
    if (!undoHistory()) return
    setSelectedIds(new Set())
    setSelectedEdgeId(null)
  }

  const redo = () => {
    if (!redoHistory()) return
    setSelectedIds(new Set())
    setSelectedEdgeId(null)
  }

  const moveNode = useCallback((id: string, x: number, y: number) => {
    const present = getDraft()
    if (mode === 'edit' && present) {
      const next = {
        ...present,
        tables: present.tables.map((table) => (
          table.id === id ? { ...table, x: clampPosition(x), y: clampPosition(y) } : table
        )),
      }
      pushDraft(next, `drag:${id}`)
      return
    }
    setViewNodes((previous) => previous.map((node) => (
      node.id === id ? { ...node, x, y } : node
    )))
  }, [getDraft, mode, pushDraft])

  const startRelationDrag = (tableId: string, columnName: string, event: ReactPointerEvent) => {
    event.preventDefault()
    event.stopPropagation()
    const present = getDraft()
    const table = present ? findTable(present, tableId) : null
    if (!table) return
    const index = table.columns.findIndex((column) => column.name === columnName)
    if (index < 0) return
    const worldX = table.x + table.width
    const worldY = table.y + ERD_NODE_HEADER_HEIGHT + index * ERD_NODE_ROW_HEIGHT + ERD_NODE_ROW_HEIGHT / 2
    const screenX = worldX * viewport.zoom + viewport.x
    const screenY = worldY * viewport.zoom + viewport.y
    setRelationDrag({
      sourceTable: tableId,
      sourceColumn: columnName,
      startClientX: event.clientX,
      startClientY: event.clientY,
      screenX,
      screenY,
      currentX: screenX,
      currentY: screenY,
      moved: false,
    })
  }

  const deleteRelation = (constraintId?: string, startTableId?: string) => {
    const present = getDraft()
    if (!present) return
    let owner = startTableId
    let target = constraintId
    if (!target && selectedEdgeId) {
      const relationship = present.relationships.find((entry) => entry.id === selectedEdgeId)
      owner = relationship?.startTableId
      target = relationship?.constraintId
    }
    if (!owner || !target) return
    const tables = present.tables.map((table) => (
      table.id === owner
        ? { ...table, constraints: table.constraints.filter((constraint) => constraint.id !== target) }
        : table
    ))
    pushDraft(syncRelationships({ tables, renames: present.renames }))
    setSelectedEdgeId(null)
  }

  const deleteTables = async (ids: Set<string>) => {
    const present = getDraft()
    if (!present || ids.size === 0) return
    const names = [...ids]
      .map((id) => findTable(present, id)?.name ?? id)
      .join(', ')
    const ok = await confirm({
      title: t('development.database.diagram.delete_title', { table: names }),
      description: t('development.database.diagram.delete_description'),
      confirmLabel: t('development.database.diagram.delete_table'),
      tone: 'danger',
    })
    if (!ok) return
    const tables = present.tables
      .filter((table) => !ids.has(table.id))
      .map((table) => ({
        ...table,
        constraints: table.constraints.filter((constraint) => (
          !constraint.refTable || !ids.has(constraint.refTable)
        )),
      }))
    pushDraft(syncRelationships({ tables, renames: present.renames }))
    setSelectedIds(new Set())
    setSelectedEdgeId(null)
  }

  const deleteSelection = () => {
    if (selectedEdgeId) {
      deleteRelation()
      return
    }
    void deleteTables(selectedIds)
  }

  const applyRelationship = (input: RelationshipInput) => {
    const present = getDraft()
    if (!present) return
    const constraint = {
      id: input.constraintId ?? makeDiagramId('constraint'),
      kind: 'foreign-key' as const,
      ...(input.name ? { name: input.name } : {}),
      raw: '',
      columns: input.startColumns,
      refTable: input.endTableId,
      refColumns: input.endColumns,
      onUpdate: input.onUpdate,
      onDelete: input.onDelete,
    }
    const tables = present.tables.map((table) => {
      const remaining = table.constraints.filter((entry) => entry.id !== constraint.id)
      if (table.id === input.startTableId) {
        return { ...table, constraints: [...remaining, constraint] }
      }
      return { ...table, constraints: remaining }
    })
    const next = syncRelationships({ tables, renames: present.renames })
    pushDraft(next)
    const relationship = next.relationships.find((entry) => entry.constraintId === constraint.id)
    setSelectedEdgeId(relationship?.id ?? null)
    setRelationDialog(null)
  }

  const editRelation = (relationshipId: string | null = selectedEdgeId) => {
    const relationship = draft?.relationships.find((entry) => entry.id === relationshipId)
    if (!relationship) return
    setRelationDialog({
      initial: {
        startTableId: relationship.startTableId,
        startColumns: relationship.startColumns,
        endTableId: relationship.endTableId,
        endColumns: relationship.endColumns,
        onUpdate: relationship.onUpdate,
        onDelete: relationship.onDelete,
        constraintId: relationship.constraintId,
        ...(relationship.name ? { name: relationship.name } : {}),
      },
    })
  }

  const deleteEdge = (edgeId: string) => {
    const relationship = draft?.relationships.find((entry) => entry.id === edgeId)
    if (!relationship) return
    deleteRelation(relationship.constraintId, relationship.startTableId)
  }

  const createTable = async (name: string, columns: CreateTableColumn[]): Promise<boolean> => {
    const present = getDraft()
    if (!present) return false
    const trimmed = name.trim()
    if (!trimmed) {
      notify(t('development.database.diagram.name_required'), 'warning')
      return false
    }
    if (present.tables.some((table) => table.name.toLowerCase() === trimmed.toLowerCase())) {
      notify(t('development.database.diagram.name_exists'), 'warning')
      return false
    }
    const position = nextTablePosition(present)
    const table: DiagramTable = createDiagramTable(trimmed, columns.map((column) => ({
      name: column.name,
      type: column.type,
      pk: column.pk,
      notNull: column.notNull,
      unique: column.unique,
      default: column.default,
    })), position)
    pushDraft(syncRelationships({ tables: [...present.tables, table], renames: present.renames }))
    setSelectedIds(new Set([trimmed]))
    return true
  }

  const confirmRename = () => {
    const present = getDraft()
    if (!rename || !present) return
    const value = rename.value.trim()
    if (!value) {
      notify(t('development.database.diagram.name_required'), 'warning')
      return
    }
    if (present.tables.some((table) => table.id !== rename.tableId && table.name.toLowerCase() === value.toLowerCase())) {
      notify(t('development.database.diagram.name_exists'), 'warning')
      return
    }
    pushDraft(renameTableInDraft(present, rename.tableId, value))
    setSelectedIds(new Set([value]))
    setSelectedEdgeId(null)
    setRename(null)
  }

  const duplicate = (tableId: string) => {
    const present = getDraft()
    const table = present ? findTable(present, tableId) : null
    if (!present || !table) return
    const name = uniqueTableName(present, `${table.name}_copy`)
    const copy = duplicateTable(table, name, nextTablePosition(present))
    pushDraft(syncRelationships({ tables: [...present.tables, copy], renames: present.renames }))
    setSelectedIds(new Set([name]))
  }

  const autoLayout = () => {
    const present = getDraft()
    if (!present) return
    const layout = buildErdLayout(diagramTablesToParsedTables(present))
    const byId = new Map(layout.nodes.map((node) => [node.id, node]))
    const tables = present.tables.map((table) => {
      const node = byId.get(table.id)
      return node ? { ...table, x: node.x, y: node.y } : table
    })
    pushDraft({ ...present, tables })
  }

  const resetLayout = () => {
    saveDiagramPositions(connectionKey, {})
    autoLayout()
  }

  const save = () => {
    const present = getDraft()
    if (!present) return
    const plan = buildDiagramDdl(fullSchema, present, {
      views: fullSchema.views,
      triggers: fullSchema.triggers,
      indexes: fullSchema.indexes,
    }, { remote })
    if (plan.status === 'manual') {
      notify(manualWarning(plan), 'warning')
      return
    }
    if (plan.statements.length === 0) {
      notify(t('development.database.diagram.no_changes'), 'warning')
      return
    }
    setPreview(plan)
  }

  const execute = async () => {
    if (!preview || preview.status !== 'ready' || !onApplyDdl) return
    if (ensureWritable && !(await ensureWritable())) return
    setSaving(true)
    try {
      await onApplyDdl(preview.statements)
      markSaved()
      setPreview(null)
      notify(t('development.database.diagram.saved'), 'success')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'danger')
    } finally {
      setSaving(false)
    }
  }

  const exportSchema = (): SchemaModel => {
    if (!draft) return fullSchema
    const indexes = draft.tables.flatMap((table) => table.indexes.map((index) => ({
      name: index.name,
      unique: index.unique,
      columns: [...index.columns],
      origin: 'c',
      sql: index.raw,
      table: table.name,
    })))
    return {
      tables: diagramTablesToParsedTables(draft),
      views: fullSchema.views,
      triggers: fullSchema.triggers,
      indexes,
    }
  }

  const handleExport = async (format: ErdExportFormat) => {
    try {
      const theme = format.endsWith('-light') ? 'light' : format.endsWith('-dark') ? 'dark' : 'current'
      if (format === 'png' || format === 'png-light' || format === 'png-dark') {
        await downloadFlowPng(nodes, edges, exportNode, 'inkstone-erd', theme)
        return
      }
      if (format === 'svg' || format === 'svg-light' || format === 'svg-dark') {
        downloadFlowSvg(nodes, edges, exportNode, 'inkstone-erd', theme)
        return
      }
      if (format === 'mermaid') {
        downloadTextFile(
          'inkstone-erd.md',
          `\`\`\`mermaid
${schemaToMermaid(exportSchema())}
\`\`\`
`,
          'text/markdown',
        )
        return
      }
      downloadTextFile(
        'inkstone-erd.md',
        schemaToMarkdown(exportSchema(), documentLabels(), { title: 'inkstone-erd' }),
        'text/markdown',
      )
    } catch (error) {
      notify(error instanceof Error ? error.message : t('development.database.flow.export_failed'), 'danger')
    }
  }

  const selectIssue = (issue: DiagramIssue) => {
    if (issue.relationshipId) {
      setSelectedEdgeId(issue.relationshipId)
    }
    if (!issue.tableId || !draft) return
    setSelectedIds(new Set([issue.tableId]))
    const table = findTable(draft, issue.tableId)
    const rect = wrapperRef.current?.getBoundingClientRect()
    if (!table || !rect) return
    const zoom = Math.min(Math.max(viewport.zoom, 0.6), 1.2)
    setViewport({
      zoom,
      x: rect.width / 2 - (table.x + table.width / 2) * zoom,
      y: rect.height / 2 - (table.y + erdNodeHeight(table.columns.length) / 2) * zoom,
    })
  }

  const activeDraft = draft
  const tableById = useMemo(
    () => new Map((activeDraft?.tables ?? []).map((table) => [table.id, table])),
    [activeDraft],
  )
  const fkColumns = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const relationship of activeDraft?.relationships ?? []) {
      const set = map.get(relationship.startTableId) ?? new Set<string>()
      for (const column of relationship.startColumns) set.add(column)
      map.set(relationship.startTableId, set)
    }
    return map
  }, [activeDraft])

  const viewLayout = useMemo(() => buildErdLayout(fullSchema.tables), [fullSchema])
  useEffect(() => {
    setViewNodes(viewLayout.nodes)
  }, [viewLayout])

  const nodes = mode === 'edit' && draft
    ? draft.tables.map((table) => ({
        id: table.id,
        x: table.x,
        y: table.y,
        width: table.width,
        height: erdNodeHeight(table.columns.length),
      }))
    : viewNodes
  const edges = mode === 'edit' && draft
    ? draft.relationships.map((relationship) => ({
        id: relationship.id,
        source: relationship.startTableId,
        target: relationship.endTableId,
        label: relationshipLabel(draft, relationship),
      }))
    : viewLayout.edges

  const visibleGraph = focusedTable && mode === 'view'
    ? focusNeighborhood(nodes, edges, focusedTable, 1)
    : { nodes, edges }

  const exportNode = useCallback((id: string): FlowExportNode | null => {
    if (mode === 'edit' && draft) {
      const table = findTable(draft, id)
      if (!table) return null
      const foreign = fkColumns.get(id) ?? new Set<string>()
      const lines: string[] = []
      const highlightLines = new Set<number>()
      for (const column of table.columns) {
        lines.push(`${column.pk ? 'PK ' : ''}${column.name} ${column.type}`)
        if (foreign.has(column.name)) highlightLines.add(lines.length - 1)
      }
      if (lines.length === 0) lines.push(t('development.database.erd.no_columns'))
      return { title: table.name, lines, highlightLines }
    }
    const table = fullSchema.tables.find((entry) => entry.name === id)
    if (!table) return null
    const foreign = viewLayout.fkColumns.get(id) ?? new Set<string>()
    const lines: string[] = []
    const highlightLines = new Set<number>()
    for (const column of table.columns) {
      lines.push(`${column.pk ? 'PK ' : ''}${column.name} ${column.type}`)
      if (foreign.has(column.name)) highlightLines.add(lines.length - 1)
    }
    if (lines.length === 0) lines.push(t('development.database.erd.no_columns'))
    return { title: table.name, lines, highlightLines }
  }, [draft, fkColumns, fullSchema.tables, mode, viewLayout.fkColumns])

  const menuItems = buildErdMenuItems({
    table: menu?.table ?? null,
    mode,
    activeDraft,
    onOpenData,
    onOpenSchema,
    onClose: () => setMenu(null),
    onRename: setRename,
    onDuplicate: duplicate,
    onDelete: (ids) => void deleteTables(ids),
  })

  const openContextMenu = useCallback((id: string, point: { x: number; y: number }) => {
    setSelectedIds(new Set([id]))
    setMenu({ table: id, x: point.x, y: point.y })
  }, [])

  return (
    <div className={cn('relative flex h-full min-h-0 w-full flex-col', className)}>
      {mode === 'edit' && draft && (
        <ErdToolbar
          dirty={dirty}
          canUndo={canUndo}
          canRedo={canRedo}
          issues={issues}
          selectedEdge={selectedEdgeId !== null}
          saving={saving}
          onExit={() => void exitEdit()}
          onNewTable={() => setCreateOpen(true)}
          onAddRelation={() => setRelationDialog({ initial: {} })}
          onEditRelation={() => editRelation()}
          onDeleteRelation={() => deleteRelation()}
          onUndo={undo}
          onRedo={redo}
          onAutoLayout={autoLayout}
          onResetLayout={resetLayout}
          onSave={save}
          onSelectIssue={selectIssue}
          onExport={(format) => void handleExport(format)}
        />
      )}

      {schemaChanged && mode === 'edit' && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--warning)]/30 bg-[var(--warning-soft)] px-3 py-1.5 text-[length:var(--text-12)] text-[var(--warning)]">
          <span className="min-w-0 flex-1">{t('development.database.diagram.schema_changed')}</span>
          <Button variant="secondary" size="sm" onClick={reloadFromSchema}>
            {t('development.database.diagram.reload_schema')}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSchemaChanged(false)}>
            {t('development.database.diagram.keep_editing')}
          </Button>
        </div>
      )}

      <ErdCanvas
        wrapperRef={wrapperRef}
        mode={mode}
        canEdit={canEdit}
        onEnterEdit={enterEdit}
        nodes={visibleGraph.nodes}
        edges={visibleGraph.edges}
        selectedIds={selectedIds}
        onSelectionChange={setSelectedIds}
        onNodesChange={moveNode}
        onNodeContextMenu={openContextMenu}
        onDeleteSelection={mode === 'edit' ? deleteSelection : undefined}
        onNodeDoubleClick={onOpenSchema}
        selectedEdgeId={selectedEdgeId}
        onEdgeSelect={mode === 'edit' ? setSelectedEdgeId : undefined}
        tableById={tableById}
        onEdgeEdit={mode === 'edit' ? editRelation : undefined}
        onEdgeDelete={mode === 'edit' ? deleteEdge : undefined}
        viewport={viewport}
        onViewportChange={setViewport}
        exportNode={exportNode}
        relationDrag={relationDrag}
        renderNode={(id) => renderErdNode({ id, mode, draft, tableById, tables: fullSchema.tables, fkColumns, viewFkColumns: viewLayout.fkColumns, onStartRelationDrag: startRelationDrag, onRequestRelation: (tableId, column) => setRelationDialog({ initial: { startTableId: tableId, startColumns: [column] } }) })}
        tableCount={mode === 'edit' && draft ? draft.tables.length : fullSchema.tables.length}
        edgeCount={visibleGraph.edges.length}
        edgeRouting={edgeRouting}
        isEmpty={fullSchema.tables.length === 0}
        groups={groups}
        onRemoveGroup={removeGroup}
      />

      <div className="absolute top-3 right-3 z-10 flex gap-1">
        {selectedIds.size > 0 && (
          <Button variant="secondary" size="sm" onClick={createGroup}>
            {t('development.database.diagram.group_create')}
          </Button>
        )}
        {mode === 'view' && focusedTable && (
          <Button variant="secondary" size="sm" onClick={() => { setFocusedTable(null); setSelectedIds(new Set()) }}>
            {t('development.database.diagram.clear_focus')}
          </Button>
        )}
        {mode === 'view' && !focusedTable && selectedIds.size === 1 && (
          <Button variant="secondary" size="sm" onClick={() => setFocusedTable([...selectedIds][0] ?? null)}>
            {t('development.database.diagram.focus_neighborhood')}
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={() => setEdgeRouting((current) => current === 'curved' ? 'orthogonal' : 'curved')}>
          {edgeRouting === 'curved' ? t('development.database.diagram.orthogonal_routing') : t('development.database.diagram.curved_routing')}
        </Button>
      </div>

      <ErdDialogs
        menu={menu}
        menuItems={menuItems}
        onMenuClose={() => setMenu(null)}
        createOpen={createOpen}
        onCreateClose={() => setCreateOpen(false)}
        onCreateTable={createTable}
        rename={rename}
        setRename={setRename}
        onConfirmRename={confirmRename}
        relationDialog={relationDialog}
        onRelationClose={() => setRelationDialog(null)}
        activeDraft={activeDraft}
        onApplyRelationship={applyRelationship}
        onDeleteRelation={deleteRelation}
        preview={preview}
        remote={remote}
        saving={saving}
        onPreviewClose={() => setPreview(null)}
        onExecute={() => void execute()}
      />

    </div>
  )
}

