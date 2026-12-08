import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Loader2, Pencil, Plus, Save, Table2, Trash2, Undo2 } from 'lucide-react'
import type { ParsedTable, SchemaModel } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { t } from '../../../lib/i18n'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { cn } from '../../../lib/cn'
import { useUi } from '../../../store/ui'
import { Button, IconButton } from '../../../components/primitives'
import { Checkbox, Input, Textarea } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { SelectMenu } from '../../../components/select-menu'
import {
  createDiagramTable,
  parsedTableToDiagramTable,
  schemaToDiagram,
  syncRelationships,
  tableContentSignature,
  type DiagramColumn,
  type DiagramDraft,
  type DiagramIndex,
  type DiagramTable,
} from './diagram'
import { makeDiagramId, type DiagramConstraint, type RefAction } from './constraints'
import { buildDiagramDdl, type DiagramDdlPlan } from './diagram-ddl'
import type { StudioDriver } from './drivers'
import { databaseCapabilityReason, databaseCapabilitySummary } from './capability-text'
import { TableCreateDialog, COMMON_COLUMN_TYPES, type CreateTableColumn, type CreateTableOptions } from './TableCreateDialog'
import { IndexDialog } from './IndexDialog'
import { ConstraintDialog } from './ConstraintDialog'
import { RelationshipDialog, type RelationshipInput } from './RelationshipDialog'
import { DdlPreviewDialog } from './DdlPreviewDialog'
import { extractSqlTableReferences, parseCreateIndex, parseSchemaDefinition } from './schema-parse'

type EditorTab = 'fields' | 'indexes' | 'foreignKeys' | 'constraints' | 'sql'

const TABS: EditorTab[] = ['fields', 'indexes', 'foreignKeys', 'constraints', 'sql']

export interface SchemaEditorProps {
  ensureWritable?: () => Promise<boolean>
  driver: StudioDriver
  table: ParsedTable | null
  schemaModel?: SchemaModel
  onSchemaChanged?: () => void
  onDirtyChange?: (dirty: boolean) => void
  onError: (message: string) => void
  onTableCreated?: (name: string) => void
}

function editorSignature(table: DiagramTable): string {
  return JSON.stringify([table.name, tableContentSignature(table)])
}

function indexesForSchema(schema: SchemaModel, tableName: string): DiagramIndex[] {
  return schema.indexes
    .filter((index) => index.table === tableName)
    .map((index) => ({
      id: makeDiagramId('index'),
      name: index.name,
      unique: index.unique,
      columns: [...index.columns],
      raw: index.sql,
      ...(index.sql && parseCreateIndex(index.sql)?.preserveRaw ? { preserveRaw: true, readOnly: true } : {}),
    }))
}

function notify(message: string, tone: 'success' | 'danger' | 'warning'): void {
  useUi.getState().toast({ title: message, tone })
}

function manualWarning(plan: DiagramDdlPlan): string {
  const reason = plan.manualReasons[0]
  if (!reason) return t('development.database.diagram.no_changes')
  if (reason.code === 'incomplete_schema') return t('development.database.app.schema_truncated')
  if (reason.code === 'remote_inbound_foreign_keys' || reason.code === 'foreign_keys_required') {
    return `${t('development.database.diagram.remote_warning')} ${reason.target}`
  }
  if (reason.code === 'unsupported_dependency') {
    return t('development.database.ddl.warning_dependents', {
      target: reason.target,
      columns: (reason.columns ?? []).join(', '),
    })
  }
  return t('development.database.ddl.warning_unknown_constraint', { target: reason.target })
}

interface SqlObjectDraft {
  views: SchemaModel['views']
  triggers: SchemaModel['triggers']
}

function cloneSqlObjects(schema: Pick<SchemaModel, 'views' | 'triggers'>): SqlObjectDraft {
  return {
    views: schema.views.map((view) => ({ ...view })),
    triggers: schema.triggers.map((trigger) => ({ ...trigger })),
  }
}

function sqlObjectSignature(draft: SqlObjectDraft): string {
  return JSON.stringify([draft.views, draft.triggers])
}

function withSemicolon(sql: string): string {
  return `${sql.trim().replace(/;+$/, '')};`
}

function buildSqlObjectPlan(baseline: SqlObjectDraft, draft: SqlObjectDraft): DiagramDdlPlan {
  const statements: string[] = []
  const manualReasons: DiagramDdlPlan['manualReasons'] = []
  const baselineViews = new Map(baseline.views.map((view) => [view.name.toLowerCase(), view]))
  const baselineTriggers = new Map(baseline.triggers.map((trigger) => [trigger.name.toLowerCase(), trigger]))
  const draftViews = new Map(draft.views.map((view) => [view.name.toLowerCase(), view]))
  const draftTriggers = new Map(draft.triggers.map((trigger) => [trigger.name.toLowerCase(), trigger]))

  for (const view of baseline.views) {
    if (draftViews.has(view.name.toLowerCase())) continue
    const dependents = draft.views.filter((entry) => (
      entry.name.toLowerCase() !== view.name.toLowerCase()
      && extractSqlTableReferences(entry.sql, 'view').some((name) => name.toLowerCase() === view.name.toLowerCase())
    ))
    if (dependents.length > 0) {
      manualReasons.push({ code: 'unsupported_dependency', target: view.name, columns: dependents.map((entry) => entry.name) })
    } else {
      statements.push(`DROP VIEW ${quoteIdent(view.name)};`)
    }
  }
  for (const trigger of baseline.triggers) {
    if (!draftTriggers.has(trigger.name.toLowerCase())) statements.push(`DROP TRIGGER ${quoteIdent(trigger.name)};`)
  }
  for (const view of draft.views) {
    const parsed = parseSchemaDefinition(view.sql)
    const existing = baselineViews.get(view.name.toLowerCase())
    if (!parsed || parsed.kind !== 'view' || parsed.name.toLowerCase() !== view.name.toLowerCase()) {
      manualReasons.push({ code: 'unsupported_definition', target: view.name })
      continue
    }
    if (!existing || existing.sql.trim() !== view.sql.trim()) {
      if (existing) statements.push(`DROP VIEW ${quoteIdent(existing.name)};`)
      statements.push(withSemicolon(view.sql))
    }
  }
  for (const trigger of draft.triggers) {
    const parsed = parseSchemaDefinition(trigger.sql)
    const existing = baselineTriggers.get(trigger.name.toLowerCase())
    if (!parsed || parsed.kind !== 'trigger' || parsed.name.toLowerCase() !== trigger.name.toLowerCase()) {
      manualReasons.push({ code: 'unsupported_definition', target: trigger.name })
      continue
    }
    if (!existing || existing.sql.trim() !== trigger.sql.trim()) {
      if (existing) statements.push(`DROP TRIGGER ${quoteIdent(existing.name)};`)
      statements.push(withSemicolon(trigger.sql))
    }
  }
  return {
    statements,
    warnings: [],
    summary: { createdTables: 0, rebuiltTables: 0, droppedTables: 0, createdIndexes: 0, droppedIndexes: 0 },
    status: manualReasons.length > 0 ? 'manual' : 'ready',
    manualReasons,
  }
}

export function SchemaEditor({
  driver,
  table,
  schemaModel,
  onSchemaChanged,
  onDirtyChange,
  ensureWritable,
  onError,
  onTableCreated,
}: SchemaEditorProps) {
  const [tableDraft, setTableDraft] = useState<DiagramTable | null>(null)
  const [baseline, setBaseline] = useState('')
  const [tab, setTab] = useState<EditorTab>('fields')
  const [createOpen, setCreateOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [indexDialog, setIndexDialog] = useState<{ initial: DiagramIndex | null } | null>(null)
  const [constraintDialog, setConstraintDialog] = useState<{ kind: 'unique' | 'check'; initial: DiagramConstraint | null } | null>(null)
  const [relationDialog, setRelationDialog] = useState<{ initial: Partial<RelationshipInput> } | null>(null)
  const [preview, setPreview] = useState<DiagramDdlPlan | null>(null)
  const [previewSource, setPreviewSource] = useState<'table' | 'sql' | 'drop' | 'create'>('table')
  const [pendingCreate, setPendingCreate] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [observedSignature, setObservedSignature] = useState('')
  const [externalChange, setExternalChange] = useState<{ signature: string; draft: DiagramTable | null } | null>(null)
  const onDirtyChangeRef = useRef(onDirtyChange)
  onDirtyChangeRef.current = onDirtyChange
  const schemaRebuildReasonId = useId()

  const fullSchema = useMemo<SchemaModel>(
    () => schemaModel ?? { tables: table ? [table] : [], views: [], triggers: [], indexes: [] },
    [schemaModel, table],
  )
  const [sqlDraft, setSqlDraft] = useState<SqlObjectDraft>(() => cloneSqlObjects(fullSchema))
  const [sqlBaseline, setSqlBaseline] = useState<SqlObjectDraft>(() => cloneSqlObjects(fullSchema))
  const [sqlDialog, setSqlDialog] = useState<{ kind: 'view' | 'trigger'; originalName: string | null; name: string; sql: string; table: string } | null>(null)
  const [sqlExternalChange, setSqlExternalChange] = useState(false)
  const observedSqlSignature = useRef(sqlObjectSignature(sqlBaseline))
  const sqlDirty = sqlObjectSignature(sqlDraft) !== sqlObjectSignature(sqlBaseline)

  useEffect(() => {
    const incoming = cloneSqlObjects(fullSchema)
    const signature = sqlObjectSignature(incoming)
    if (signature === observedSqlSignature.current) return
    observedSqlSignature.current = signature
    if (sqlDirty) {
      setSqlExternalChange(true)
      return
    }
    setSqlDraft(incoming)
    setSqlBaseline(incoming)
    setSqlExternalChange(false)
  }, [fullSchema, sqlDirty])

  const incomingDraft = useMemo(
    () => table ? parsedTableToDiagramTable(table, indexesForSchema(fullSchema, table.name)) : null,
    [fullSchema, table],
  )
  const incomingSignature = incomingDraft ? editorSignature(incomingDraft) : ''

  useEffect(() => {
    if (incomingSignature === observedSignature) return
    setObservedSignature(incomingSignature)
    if (tableDraft && baseline && editorSignature(tableDraft) !== baseline) {
      setExternalChange({ signature: incomingSignature, draft: incomingDraft })
      return
    }
    setTableDraft(incomingDraft)
    setBaseline(incomingSignature)
    setTab('fields')
    setExternalChange(null)
  }, [baseline, incomingDraft, incomingSignature, observedSignature, tableDraft])

  const dirty = Boolean(tableDraft && baseline && editorSignature(tableDraft) !== baseline)

  useEffect(() => {
    onDirtyChange?.(dirty || sqlDirty)
  }, [dirty, onDirtyChange, sqlDirty])

  useEffect(() => () => {
    onDirtyChangeRef.current?.(false)
  }, [])

  const remote = driver.type !== 'sqlite'
  const schemaRebuildReason = databaseCapabilityReason(driver.type, 'supportsSchemaRebuild')
  const foreignKeyToggleReason = databaseCapabilityReason(driver.type, 'supportsForeignKeyToggle')
  const capabilityNotice = [databaseCapabilitySummary(driver.type), schemaRebuildReason, foreignKeyToggleReason]
    .filter((reason): reason is string => Boolean(reason))
    .join(' ')

  const updateColumn = (id: string, patch: Partial<DiagramColumn>) => {
    setTableDraft((current) => (current ? {
      ...current,
      columns: current.columns.map((column) => (column.id === id ? { ...column, ...patch } : column)),
    } : current))
  }

  const addColumn = () => {
    setTableDraft((current) => (current ? {
      ...current,
      columns: [...current.columns, {
        id: makeDiagramId('column'),
        name: '',
        type: 'TEXT',
        notNull: false,
        pk: false,
        pkPosition: 0,
        default: null,
        unique: false,
        check: null,
        collate: null,
        generated: null,
        autoIncrement: false,
      }],
    } : current))
  }

  const removeColumn = (id: string) => {
    setTableDraft((current) => (current ? {
      ...current,
      columns: current.columns.filter((column) => column.id !== id),
    } : current))
  }

  const moveColumn = (index: number, direction: -1 | 1) => {
    setTableDraft((current) => {
      if (!current) return current
      const target = index + direction
      if (target < 0 || target >= current.columns.length) return current
      const columns = [...current.columns]
      const [column] = columns.splice(index, 1)
      columns.splice(target, 0, column!)
      return { ...current, columns }
    })
  }

  const replaceIndex = (index: DiagramIndex) => {
    setTableDraft((current) => (current ? {
      ...current,
      indexes: current.indexes.some((entry) => entry.id === index.id)
        ? current.indexes.map((entry) => (entry.id === index.id ? index : entry))
        : [...current.indexes, index],
    } : current))
    setIndexDialog(null)
  }

  const removeIndex = (id: string) => {
    setTableDraft((current) => (current ? { ...current, indexes: current.indexes.filter((entry) => entry.id !== id) } : current))
  }

  const replaceConstraint = (constraint: DiagramConstraint) => {
    setTableDraft((current) => (current ? {
      ...current,
      constraints: current.constraints.some((entry) => entry.id === constraint.id)
        ? current.constraints.map((entry) => (entry.id === constraint.id ? constraint : entry))
        : [...current.constraints, constraint],
    } : current))
    setConstraintDialog(null)
  }

  const removeConstraint = (id: string) => {
    setTableDraft((current) => (current ? {
      ...current,
      constraints: current.constraints.filter((entry) => entry.id !== id),
    } : current))
  }

  const applyRelationship = (input: RelationshipInput) => {
    if (!tableDraft) return
    const constraint: DiagramConstraint = {
      id: input.constraintId ?? makeDiagramId('constraint'),
      kind: 'foreign-key',
      ...(input.name ? { name: input.name } : {}),
      raw: '',
      columns: input.startColumns,
      refTable: input.endTableId,
      refColumns: input.endColumns,
      onUpdate: input.onUpdate,
      onDelete: input.onDelete,
    }
    replaceConstraint(constraint)
    setRelationDialog(null)
  }

  const fullDraftFor = (current: DiagramTable): DiagramDraft => {
    const originalName = table?.name ?? current.name
    const renamed = current.name !== originalName
    const base = schemaToDiagram(fullSchema)
    const tables = base.tables.map((entry) => {
      if (entry.id === originalName) return { ...current, x: entry.x, y: entry.y }
      if (!renamed) return entry
      return {
        ...entry,
        constraints: entry.constraints.map((constraint) => (
          constraint.refTable === originalName ? { ...constraint, refTable: current.name } : constraint
        )),
      }
    })
    return syncRelationships({
      tables,
      ...(renamed ? { renames: [{ from: originalName, to: current.name }] } : {}),
    })
  }

  const planFor = (current: DiagramTable): DiagramDdlPlan => buildDiagramDdl(
    fullSchema,
    fullDraftFor(current),
    { views: fullSchema.views, triggers: fullSchema.triggers, indexes: fullSchema.indexes },
    { remote },
  )

  const previewSqlObjects = (next: SqlObjectDraft) => {
    const plan = buildSqlObjectPlan(sqlBaseline, next)
    if (plan.status === 'manual') {
      notify(manualWarning(plan), 'warning')
      return
    }
    if (plan.statements.length === 0) {
      notify(t('development.database.diagram.no_changes'), 'warning')
      return
    }
    setPendingCreate(null)
    setPreviewSource('sql')
    setPreview(plan)
  }

  const openSqlObjectDialog = (kind: 'view' | 'trigger', name: string | null = null) => {
    const existing = kind === 'view'
      ? sqlDraft.views.find((entry) => entry.name === name)
      : sqlDraft.triggers.find((entry) => entry.name === name)
    setSqlDialog({
      kind,
      originalName: name,
      name: existing?.name ?? '',
      sql: existing?.sql ?? '',
      table: (kind === 'trigger' ? existing?.table : undefined) ?? tableDraft?.name ?? fullSchema.tables[0]?.name ?? '',
    })
  }

  const saveSqlObject = () => {
    if (!sqlDialog) return
    const parsed = parseSchemaDefinition(sqlDialog.sql)
    if (!parsed || parsed.kind !== sqlDialog.kind) {
      notify(t('development.database.editor.sql_definition_invalid'), 'warning')
      return
    }
    const duplicate = sqlDialog.kind === 'view'
      ? sqlDraft.views.some((entry) => entry.name.toLowerCase() === parsed.name.toLowerCase() && entry.name !== sqlDialog.originalName)
      : sqlDraft.triggers.some((entry) => entry.name.toLowerCase() === parsed.name.toLowerCase() && entry.name !== sqlDialog.originalName)
    if (duplicate) {
      notify(t('development.database.diagram.name_exists'), 'warning')
      return
    }
    const next: SqlObjectDraft = sqlDialog.kind === 'view'
      ? { ...sqlDraft, views: [...sqlDraft.views.filter((entry) => entry.name !== sqlDialog.originalName), { name: parsed.name, sql: sqlDialog.sql.trim() }] }
      : { ...sqlDraft, triggers: [...sqlDraft.triggers.filter((entry) => entry.name !== sqlDialog.originalName), { name: parsed.name, sql: sqlDialog.sql.trim(), table: 'table' in parsed ? parsed.table ?? sqlDialog.table : sqlDialog.table }] }
    setSqlDraft(next)
    setSqlDialog(null)
    previewSqlObjects(next)
  }

  const deleteSqlObject = (kind: 'view' | 'trigger', name: string) => {
    const next = kind === 'view'
      ? { ...sqlDraft, views: sqlDraft.views.filter((entry) => entry.name !== name) }
      : { ...sqlDraft, triggers: sqlDraft.triggers.filter((entry) => entry.name !== name) }
    setSqlDraft(next)
    previewSqlObjects(next)
  }

  const reloadExternalSql = () => {
    const incoming = cloneSqlObjects(fullSchema)
    setSqlDraft(incoming)
    setSqlBaseline(incoming)
    setSqlExternalChange(false)
  }

  const save = () => {
    if (tab === 'sql') {
      previewSqlObjects(sqlDraft)
      return
    }
    if (!tableDraft) return
    const plan = planFor(tableDraft)
    if (plan.status === 'manual') {
      notify(manualWarning(plan), 'warning')
      return
    }
    if (plan.statements.length === 0) {
      notify(t('development.database.diagram.no_changes'), 'warning')
      return
    }
    setPendingCreate(null)
    setPreviewSource('table')
    setPreview(plan)
  }

  const execute = async () => {
    if (!preview || preview.status !== 'ready') return
    if (ensureWritable && !(await ensureWritable())) return
    setSaving(true)
    try {
      const runnable = preview.statements.filter((statement) => (
        !/^(?:begin|commit|rollback|pragma\s+foreign_keys)\b/i.test(statement.trim())
      ))
      await driver.transaction(
        runnable.map((sql) => ({ sql })),
        { confirmProduction: true, foreignKeysOff: !remote },
      )
      setPreview(null)
      if (previewSource === 'sql') {
        const saved = cloneSqlObjects({ ...fullSchema, views: sqlDraft.views, triggers: sqlDraft.triggers })
        setSqlBaseline(saved)
        observedSqlSignature.current = sqlObjectSignature(saved)
        setSqlExternalChange(false)
      } else if (previewSource === 'table' && tableDraft) {
        setBaseline(editorSignature(tableDraft))
      }
      onSchemaChanged?.()
      if (pendingCreate) {
        onTableCreated?.(pendingCreate)
        setPendingCreate(null)
      }
      notify(t('development.database.diagram.saved'), 'success')
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const createTable = async (name: string, columns: CreateTableColumn[], options: CreateTableOptions = { strict: false, withoutRowid: false }): Promise<boolean> => {
    const trimmed = name.trim()
    if (!trimmed) {
      notify(t('development.database.diagram.name_required'), 'warning')
      return false
    }
    if (fullSchema.tables.some((entry) => entry.name.toLowerCase() === trimmed.toLowerCase())) {
      notify(t('development.database.diagram.name_exists'), 'warning')
      return false
    }
    const base = tableDraft ? fullDraftFor(tableDraft) : schemaToDiagram(fullSchema)
    const nextTable = createDiagramTable(trimmed, columns.map((column) => ({
      name: column.name,
      type: column.type,
      pk: column.pk,
      notNull: column.notNull,
      unique: column.unique,
      default: column.default,
      generated: column.generated,
      autoIncrement: column.autoIncrement,
    })), { x: 0, y: 0 }, options)
    const draft = syncRelationships({ tables: [...base.tables, nextTable] })
    const plan = buildDiagramDdl(fullSchema, draft, {
      views: fullSchema.views,
      triggers: fullSchema.triggers,
      indexes: fullSchema.indexes,
    }, { remote })
    if (plan.status === 'manual') {
      notify(manualWarning(plan), 'warning')
      return false
    }
    setPendingCreate(trimmed)
    setPreviewSource('create')
    setPreview(plan)
    return true
  }

  const resetDraft = () => {
    if (tab === 'sql') {
      setSqlDraft(cloneSqlObjects(sqlBaseline))
      setSqlExternalChange(false)
      return
    }
    if (!table) return
    const next = parsedTableToDiagramTable(table, indexesForSchema(fullSchema, table.name))
    setTableDraft(next)
    setBaseline(editorSignature(next))
  }

  const confirmRename = () => {
    if (!tableDraft) return
    const value = renameValue.trim()
    if (!value) {
      notify(t('development.database.diagram.name_required'), 'warning')
      return
    }
    if (fullSchema.tables.some((entry) => entry.name !== tableDraft.name && entry.name.toLowerCase() === value.toLowerCase())) {
      notify(t('development.database.diagram.name_exists'), 'warning')
      return
    }
    setTableDraft({ ...tableDraft, id: value, name: value })
    setRenameOpen(false)
  }

  const dropTable = () => {
    if (!table) return
    const dependents = [
      ...fullSchema.views.filter((view) => extractSqlTableReferences(view.sql, 'view').some((name) => name.toLowerCase() === table.name.toLowerCase())).map((view) => view.name),
      ...fullSchema.triggers.filter((trigger) => extractSqlTableReferences(trigger.sql, 'trigger').some((name) => name.toLowerCase() === table.name.toLowerCase())).map((trigger) => trigger.name),
    ]
    if (dependents.length > 0) {
      notify(manualWarning({
        statements: [],
        warnings: [],
        summary: { createdTables: 0, rebuiltTables: 0, droppedTables: 0, createdIndexes: 0, droppedIndexes: 0 },
        status: 'manual',
        manualReasons: [{ code: 'unsupported_dependency', target: table.name, columns: dependents }],
      }), 'warning')
      return
    }
    setPendingCreate(null)
    setPreviewSource('drop')
    setPreview({
      statements: [`DROP TABLE ${quoteIdent(table.name)};`],
      warnings: [],
      summary: { createdTables: 0, rebuiltTables: 0, droppedTables: 0, createdIndexes: 0, droppedIndexes: 0 },
      status: 'ready',
      manualReasons: [],
    })
  }

  const reloadExternalDraft = () => {
    if (externalChange) {
      setTableDraft(externalChange.draft)
      setBaseline(externalChange.signature)
    }
    reloadExternalSql()
    setTab('fields')
    setExternalChange(null)
  }

  const dialogs = (
    <>
      <Modal
        open={externalChange !== null || sqlExternalChange}
        onClose={() => {
          setExternalChange(null)
          setSqlExternalChange(false)
        }}
        title={t('development.database.diagram.reload_schema')}
        description={t('development.database.diagram.discard_description')}
        width={440}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setExternalChange(null)}>
              {t('development.database.diagram.keep_editing')}
            </Button>
            <Button variant="danger" size="sm" onClick={reloadExternalDraft}>
              {t('development.database.diagram.reload_schema')}
            </Button>
          </>
        }
      >
        <div />
      </Modal>
      <TableCreateDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onConfirm={createTable}
        advanced
      />
      <Modal
        open={sqlDialog !== null}
        onClose={() => setSqlDialog(null)}
        title={sqlDialog?.kind === 'view'
          ? t('development.database.editor.create_view')
          : t('development.database.editor.create_trigger')}
        width={680}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setSqlDialog(null)}>{t('development.database.common.cancel')}</Button>
            <Button size="sm" onClick={saveSqlObject}>{t('development.database.common.save')}</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Textarea
            value={sqlDialog?.sql ?? ''}
            onChange={(event) => setSqlDialog((current) => current ? { ...current, sql: event.target.value } : current)}
            rows={12}
            spellCheck={false}
            aria-label={t('development.database.app.sql_definition')}
            className="font-mono text-[length:var(--text-12)]"
          />
          {sqlDialog?.kind === 'trigger' && (
            <SelectMenu
              label={t('development.database.diagram.target_table')}
              value={sqlDialog.table}
              options={fullSchema.tables.map((entry) => ({ value: entry.name, label: entry.name }))}
              onChange={(table) => setSqlDialog((current) => current ? { ...current, table } : current)}
            />
          )}
        </div>
      </Modal>
      <Modal
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        title={t('development.database.diagram.rename_title', { table: table?.name ?? '' })}
        width={420}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setRenameOpen(false)}>
              {t('development.database.common.cancel')}
            </Button>
            <Button size="sm" onClick={confirmRename}>{t('development.database.diagram.rename')}</Button>
          </>
        }
      >
        <Input
          value={renameValue}
          onChange={(event) => setRenameValue(event.target.value)}
          onKeyDown={(event) => {
            if (isImeComposing(event)) return
            if (isEnterKey(event)) {
              event.preventDefault()
              confirmRename()
            }
          }}
          aria-label={t('development.database.schema.table_name')}
        />
      </Modal>
      {indexDialog && tableDraft && (
        <IndexDialog
          table={tableDraft}
          initial={indexDialog.initial}
          onClose={() => setIndexDialog(null)}
          onSubmit={replaceIndex}
        />
      )}
      {constraintDialog && tableDraft && (
        <ConstraintDialog
          kind={constraintDialog.kind}
          table={tableDraft}
          initial={constraintDialog.initial}
          onClose={() => setConstraintDialog(null)}
          onSubmit={replaceConstraint}
        />
      )}
      {relationDialog && tableDraft && (
        <RelationshipDialog
          draft={fullDraftFor(tableDraft)}
          initial={relationDialog.initial}
          lockSource
          onClose={() => setRelationDialog(null)}
          onSubmit={applyRelationship}
        />
      )}
      <DdlPreviewDialog
        plan={preview}
        remote={remote}
        executing={saving}
        onClose={() => {
          setPreview(null)
          setPendingCreate(null)
        }}
        onExecute={() => void execute()}
      />
    </>
  )

  if (!tableDraft) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-[var(--text-tertiary)]">
        <Table2 size={30} className="opacity-40" aria-hidden="true" />
        <p className="text-[length:var(--text-13)]">{t('development.database.schema.select_table')}</p>
        <Button size="sm" onClick={() => setCreateOpen(true)}>
          <Plus size={14} />
          {t('development.database.schema.create_table')}
        </Button>
        {dialogs}
      </div>
    )
  }

  if (table?.unparsed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <Table2 size={30} className="opacity-40" aria-hidden="true" />
        <p className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{t('development.database.schema.unparsed_title')}</p>
        <p className="max-w-md text-[length:var(--text-12)] leading-relaxed text-[var(--text-tertiary)]">
          {t('development.database.schema.unparsed_hint')}
        </p>
        <p className="font-mono text-[length:var(--text-11)] text-[var(--text-quaternary)]">{table.name}</p>
      </div>
    )
  }

  const foreignKeys = tableDraft.constraints.filter((constraint) => constraint.kind === 'foreign-key')
  const uniques = tableDraft.constraints.filter((constraint) => constraint.kind === 'unique')
  const checks = tableDraft.constraints.filter((constraint) => constraint.kind === 'check')
  const unknown = tableDraft.constraints.filter((constraint) => constraint.kind === 'unknown')

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
        <span className="truncate text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{tableDraft.name}</span>
        <IconButton
          label={t('development.database.editor.rename_table')}
          size="xs"
          onClick={() => {
            setRenameValue(tableDraft.name)
            setRenameOpen(true)
          }}
        >
          <Pencil size={12} />
        </IconButton>
        {(dirty || sqlDirty) && (
          <span className="flex items-center gap-1 text-[length:var(--text-11)] text-[var(--warning)]" role="status">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-[var(--warning)]" />
            {t('development.database.diagram.dirty')}
          </span>
        )}
        <div className="flex-1" />
        {tab === 'fields' && (
          <Button variant="secondary" size="sm" onClick={addColumn}>
            <Plus size={14} />
            {t('development.database.schema.add_column')}
          </Button>
        )}
        {tab === 'indexes' && (
          <Button variant="secondary" size="sm" onClick={() => setIndexDialog({ initial: null })}>
            <Plus size={14} />
            {t('development.database.editor.add_index')}
          </Button>
        )}
        {tab === 'foreignKeys' && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setRelationDialog({ initial: { startTableId: tableDraft.name } })}
          >
            <Plus size={14} />
            {t('development.database.editor.add_foreign_key')}
          </Button>
        )}
        {tab === 'constraints' && (
          <>
            <Button variant="secondary" size="sm" onClick={() => setConstraintDialog({ kind: 'unique', initial: null })}>
              <Plus size={14} />
              {t('development.database.editor.add_unique')}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setConstraintDialog({ kind: 'check', initial: null })}>
              <Plus size={14} />
              {t('development.database.editor.add_check')}
            </Button>
          </>
        )}
        {tab === 'sql' && (
          <>
            <Button variant="secondary" size="sm" onClick={() => openSqlObjectDialog('view')}>
              <Plus size={14} />
              {t('development.database.editor.create_view')}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => openSqlObjectDialog('trigger')}>
              <Plus size={14} />
              {t('development.database.editor.create_trigger')}
            </Button>
          </>
        )}
        <Button variant="secondary" size="sm" onClick={() => setCreateOpen(true)}>
          <Plus size={14} />
          {t('development.database.schema.create_table')}
        </Button>
        <Button variant="ghost" size="sm" onClick={resetDraft} disabled={!(dirty || sqlDirty)}>
          <Undo2 size={14} />
          {t('development.database.schema.reset')}
        </Button>
        <Button
          size="sm"
          onClick={save}
          disabled={saving || !(dirty || sqlDirty) || (tab !== 'sql' && Boolean(schemaRebuildReason))}
          aria-describedby={tab !== 'sql' && schemaRebuildReason ? schemaRebuildReasonId : undefined}
          title={tab !== 'sql' ? schemaRebuildReason : undefined}
        >
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          {t('development.database.schema.save_changes')}
        </Button>
        {tab !== 'sql' && (
          <Button variant="secondary" size="sm" className="text-[var(--danger)]" onClick={dropTable}>
            <Trash2 size={14} />
            {t('development.database.schema.drop_table')}
          </Button>
        )}
      </div>
      <p
        id={schemaRebuildReason ? schemaRebuildReasonId : undefined}
        role="status"
        className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2 py-1.5 text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]"
      >
        {capabilityNotice}
      </p>

      <div role="tablist" aria-label={t('development.database.editor.tabs')} className="flex shrink-0 items-center gap-0.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2">
        {TABS.map((entry) => (
          <button
            key={entry}
            type="button"
            role="tab"
            aria-selected={tab === entry}
            onClick={() => setTab(entry)}
            className={cn(
              'relative px-2 py-1.5 text-[length:var(--text-12)]',
              tab === entry
                ? 'font-medium text-[var(--accent)]'
                : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]',
            )}
          >
            {entry === 'fields'
              ? t('development.database.editor.tab_fields')
              : entry === 'indexes'
                ? t('development.database.editor.tab_indexes')
                : entry === 'foreignKeys'
                  ? t('development.database.editor.tab_foreign_keys')
                  : entry === 'constraints'
                    ? t('development.database.editor.tab_constraints')
                    : t('development.database.app.sql_definition')}
            {tab === entry && <span aria-hidden="true" className="absolute inset-x-1 bottom-0 h-0.5 rounded bg-[var(--accent)]" />}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {tab === 'fields' && (
          <>
            <div className="flex flex-wrap items-center gap-3 border-b border-[var(--border-subtle)] px-2 py-1.5">
              <Checkbox
                checked={tableDraft.strict}
                label={t('development.database.schema.strict')}
                ariaLabel={t('development.database.schema.strict')}
                onChange={(strict) => setTableDraft((current) => current ? { ...current, strict } : current)}
              />
              <Checkbox
                checked={tableDraft.withoutRowid}
                label={t('development.database.schema.without_rowid')}
                ariaLabel={t('development.database.schema.without_rowid')}
                disabled={tableDraft.strict && tableDraft.columns.some((column) => column.autoIncrement)}
                onChange={(withoutRowid) => setTableDraft((current) => current ? { ...current, withoutRowid } : current)}
              />
            </div>
            <table className="w-full border-collapse text-[length:var(--text-12)]">
            <thead className="sticky top-0 z-10 bg-[var(--bg-sunken)]">
              <tr className="text-left text-[var(--text-tertiary)]">
                <th className="w-16 border-b border-[var(--border-subtle)] px-2 py-1.5 font-medium">{t('development.database.editor.order')}</th>
                <th className="w-10 border-b border-[var(--border-subtle)] px-2 py-1.5 font-medium" aria-label={t('development.database.editor.delete')} />
                <th className="border-b border-[var(--border-subtle)] px-2 py-1.5 font-medium">{t('development.database.schema.name')}</th>
                <th className="border-b border-[var(--border-subtle)] px-2 py-1.5 font-medium">{t('development.database.schema.type')}</th>
                <th className="w-14 border-b border-[var(--border-subtle)] px-2 py-1.5 text-center font-medium">{t('development.database.schema.pk')}</th>
                <th className="w-20 border-b border-[var(--border-subtle)] px-2 py-1.5 text-center font-medium">{t('development.database.schema.not_null')}</th>
                <th className="w-16 border-b border-[var(--border-subtle)] px-2 py-1.5 text-center font-medium">{t('development.database.schema.unique')}</th>
                <th className="border-b border-[var(--border-subtle)] px-2 py-1.5 font-medium">{t('development.database.schema.default')}</th>
                <th className="border-b border-[var(--border-subtle)] px-2 py-1.5 font-medium">{t('development.database.schema.generated')}</th>
                <th className="w-24 border-b border-[var(--border-subtle)] px-2 py-1.5 text-center font-medium">{t('development.database.schema.autoincrement')}</th>
              </tr>
            </thead>
            <tbody>
              {tableDraft.columns.map((column, index) => {
                const label = column.name.trim() || String(index + 1)
                const customType = !(COMMON_COLUMN_TYPES as readonly string[]).includes(column.type.toUpperCase())
                return (
                  <tr key={column.id}>
                    <td className="border-b border-[var(--border-subtle)] px-1 py-1">
                      <div className="flex items-center gap-0.5">
                        <IconButton
                          label={`${t('development.database.editor.move_up')} ${label}`}
                          size="xs"
                          disabled={index === 0}
                          onClick={() => moveColumn(index, -1)}
                        >
                          <ArrowUp size={11} />
                        </IconButton>
                        <IconButton
                          label={`${t('development.database.editor.move_down')} ${label}`}
                          size="xs"
                          disabled={index === tableDraft.columns.length - 1}
                          onClick={() => moveColumn(index, 1)}
                        >
                          <ArrowDown size={11} />
                        </IconButton>
                      </div>
                    </td>
                    <td className="border-b border-[var(--border-subtle)] px-1 py-1">
                      <IconButton
                        label={`${t('development.database.schema.delete_column')} ${label}`}
                        size="xs"
                        onClick={() => removeColumn(column.id)}
                      >
                        <Trash2 size={12} />
                      </IconButton>
                    </td>
                    <td className="border-b border-[var(--border-subtle)] px-2 py-1">
                      <Input
                        value={column.name}
                        onChange={(event) => updateColumn(column.id, { name: event.target.value })}
                        placeholder={t('development.database.schema.name')}
                        aria-label={`${t('development.database.schema.name')} ${label}`}
                        className="h-7"
                      />
                    </td>
                    <td className="border-b border-[var(--border-subtle)] px-2 py-1">
                      <SelectMenu
                        label={`${t('development.database.schema.type')} ${label}`}
                        value={customType ? 'CUSTOM' : column.type.toUpperCase()}
                        options={[
                          ...COMMON_COLUMN_TYPES.map((type) => ({ value: type, label: type })),
                          { value: 'CUSTOM', label: column.type || t('development.database.schema.custom') },
                        ]}
                        onChange={(value) => updateColumn(column.id, { type: value === 'CUSTOM' ? column.type : value })}
                        size="sm"
                      />
                    </td>
                    <td className="border-b border-[var(--border-subtle)] px-2 py-1 text-center">
                      <Checkbox
                        checked={column.pk}
                        ariaLabel={`${t('development.database.schema.pk')} ${label}`}
                        onChange={(next) => updateColumn(column.id, { pk: next, ...(next ? {} : { autoIncrement: false }) })}
                      />
                    </td>
                    <td className="border-b border-[var(--border-subtle)] px-2 py-1 text-center">
                      <Checkbox
                        checked={column.notNull}
                        ariaLabel={`${t('development.database.schema.not_null')} ${label}`}
                        onChange={(next) => updateColumn(column.id, { notNull: next })}
                      />
                    </td>
                    <td className="border-b border-[var(--border-subtle)] px-2 py-1 text-center">
                      <Checkbox
                        checked={column.unique}
                        ariaLabel={`${t('development.database.schema.unique')} ${label}`}
                        onChange={(next) => updateColumn(column.id, { unique: next })}
                      />
                    </td>
                    <td className="border-b border-[var(--border-subtle)] px-2 py-1">
                      <Input
                        value={column.default ?? ''}
                        onChange={(event) => updateColumn(column.id, { default: event.target.value === '' ? null : event.target.value })}
                        placeholder="NULL"
                        aria-label={`${t('development.database.schema.default')} ${label}`}
                        className="h-7"
                      />
                    </td>
                    <td className="border-b border-[var(--border-subtle)] px-2 py-1">
                      <Input
                        value={column.generated ?? ''}
                        onChange={(event) => updateColumn(column.id, { generated: event.target.value.trim() === '' ? null : event.target.value })}
                        placeholder={t('development.database.schema.generated_placeholder')}
                        aria-label={`${t('development.database.schema.generated')} ${label}`}
                        className="h-7 font-mono"
                      />
                    </td>
                    <td className="border-b border-[var(--border-subtle)] px-2 py-1 text-center">
                      <Checkbox
                        checked={column.autoIncrement}
                        ariaLabel={`${t('development.database.schema.autoincrement')} ${label}`}
                        disabled={!column.pk || column.type.toUpperCase() !== 'INTEGER' || Boolean(column.generated) || tableDraft.withoutRowid}
                        onChange={(autoIncrement) => updateColumn(column.id, { autoIncrement })}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          </>
        )}

        {tab === 'fields' && tableDraft.columns.length === 0 && (
          <div className="py-8 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {t('development.database.schema.no_columns')}
          </div>
        )}

        {tab === 'indexes' && (
          <div className="space-y-1 p-2">
            {tableDraft.indexes.length === 0 && (
              <p className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {t('development.database.editor.no_indexes')}
              </p>
            )}
            {tableDraft.indexes.map((index) => (
              <div key={index.id} className="space-y-1">
                <div className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2 py-1.5">
                  <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-12)]">{index.name}</span>
                  {index.unique && <span className="rounded bg-[var(--accent-soft)] px-1 text-[length:var(--text-10)] text-[var(--accent-on-soft)]">{t('development.database.index.unique')}</span>}
                  {!index.readOnly && (
                    <span className="min-w-0 max-w-[50%] truncate font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                      {index.columns.length > 0 ? index.columns.join(', ') : t('development.database.editor.expression_index')}
                    </span>
                  )}
                  <IconButton
                    label={t('development.database.editor.edit')}
                    size="xs"
                    disabled={index.columns.length === 0 && !index.readOnly}
                    onClick={() => setIndexDialog({ initial: index })}
                  >
                    <Pencil size={11} />
                  </IconButton>
                  <IconButton label={t('development.database.editor.delete')} size="xs" onClick={() => removeIndex(index.id)}>
                    <Trash2 size={11} />
                  </IconButton>
                </div>
                {index.readOnly && index.raw && (
                  <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-[var(--r-md)] bg-[var(--bg-inset)] p-2 font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">{index.raw}</pre>
                )}
              </div>
            ))}
          </div>
        )}

        {tab === 'foreignKeys' && (
          <div className="space-y-1 p-2">
            {foreignKeys.length === 0 && (
              <p className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {t('development.database.editor.no_foreign_keys')}
              </p>
            )}
            {foreignKeys.map((constraint) => (
              <div key={constraint.id} className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2 py-1.5">
                <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-12)]">
                  ({constraint.columns?.join(', ')}) → {constraint.refTable} ({constraint.refColumns?.join(', ')})
                </span>
                <span className="shrink-0 text-[length:var(--text-10)] text-[var(--text-tertiary)]">
                  {describeActions(constraint.onUpdate, constraint.onDelete)}
                </span>
                <IconButton
                  label={t('development.database.editor.edit')}
                  size="xs"
                  onClick={() => setRelationDialog({
                    initial: {
                      startTableId: tableDraft.name,
                      startColumns: constraint.columns ?? [],
                      endTableId: constraint.refTable ?? '',
                      endColumns: constraint.refColumns ?? [],
                      onUpdate: constraint.onUpdate ?? 'NO ACTION',
                      onDelete: constraint.onDelete ?? 'NO ACTION',
                      constraintId: constraint.id,
                      ...(constraint.name ? { name: constraint.name } : {}),
                    },
                  })}
                >
                  <Pencil size={11} />
                </IconButton>
                <IconButton
                  label={t('development.database.editor.delete')}
                  size="xs"
                  onClick={() => removeConstraint(constraint.id)}
                >
                  <Trash2 size={11} />
                </IconButton>
              </div>
            ))}
          </div>
        )}

        {tab === 'constraints' && (
          <div className="space-y-1 p-2">
            {uniques.length + checks.length + unknown.length === 0 && (
              <p className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {t('development.database.editor.no_constraints')}
              </p>
            )}
            {uniques.map((constraint) => (
              <div key={constraint.id} className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2 py-1.5">
                <span className="rounded bg-[var(--bg-hover)] px-1 text-[length:var(--text-10)] text-[var(--text-secondary)]">{t('development.database.constraint.unique_badge')}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-12)]">
                  {constraint.name ? `${constraint.name} ` : ''}({constraint.uniqueColumns?.join(', ')})
                </span>
                <IconButton
                  label={t('development.database.editor.edit')}
                  size="xs"
                  onClick={() => setConstraintDialog({ kind: 'unique', initial: constraint })}
                >
                  <Pencil size={11} />
                </IconButton>
                <IconButton label={t('development.database.editor.delete')} size="xs" onClick={() => removeConstraint(constraint.id)}>
                  <Trash2 size={11} />
                </IconButton>
              </div>
            ))}
            {checks.map((constraint) => (
              <div key={constraint.id} className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2 py-1.5">
                <span className="rounded bg-[var(--bg-hover)] px-1 text-[length:var(--text-10)] text-[var(--text-secondary)]">{t('development.database.constraint.check_badge')}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-12)]">
                  {constraint.name ? `${constraint.name} ` : ''}{constraint.expression}
                </span>
                <IconButton
                  label={t('development.database.editor.edit')}
                  size="xs"
                  onClick={() => setConstraintDialog({ kind: 'check', initial: constraint })}
                >
                  <Pencil size={11} />
                </IconButton>
                <IconButton label={t('development.database.editor.delete')} size="xs" onClick={() => removeConstraint(constraint.id)}>
                  <Trash2 size={11} />
                </IconButton>
              </div>
            ))}
            {unknown.map((constraint) => (
              <div key={constraint.id} className="flex items-center gap-2 rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] px-2 py-1.5">
                <span className="rounded bg-[var(--bg-hover)] px-1 text-[length:var(--text-10)] text-[var(--text-tertiary)]">
                  {t('development.database.editor.unknown_constraint')}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {constraint.raw}
                </span>
              </div>
            ))}
          </div>
        )}

        {tab === 'sql' && (
          <div className="space-y-2 p-2">
            {sqlDraft.views.map((view) => (
              <div key={`view-${view.name}`} className="space-y-1 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-12)]">{view.name}</span>
                  <Button variant="ghost" size="sm" onClick={() => openSqlObjectDialog('view', view.name)}>
                    {t('development.database.editor.edit_named', { name: view.name })}
                  </Button>
                  <Button variant="ghost" size="sm" className="text-[var(--danger)]" onClick={() => deleteSqlObject('view', view.name)}>
                    {t('development.database.editor.delete_named', { name: view.name })}
                  </Button>
                </div>
                <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-[var(--r-md)] bg-[var(--bg-inset)] p-2 font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">{view.sql}</pre>
              </div>
            ))}
            {sqlDraft.triggers.map((trigger) => (
              <div key={`trigger-${trigger.name}`} className="space-y-1 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-12)]">{trigger.name}</span>
                  <Button variant="ghost" size="sm" onClick={() => openSqlObjectDialog('trigger', trigger.name)}>
                    {t('development.database.editor.edit_named', { name: trigger.name })}
                  </Button>
                  <Button variant="ghost" size="sm" className="text-[var(--danger)]" onClick={() => deleteSqlObject('trigger', trigger.name)}>
                    {t('development.database.editor.delete_named', { name: trigger.name })}
                  </Button>
                </div>
                <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-[var(--r-md)] bg-[var(--bg-inset)] p-2 font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">{trigger.sql}</pre>
              </div>
            ))}
          </div>
        )}
      </div>

      {dialogs}
    </div>
  )
}

function describeActions(onUpdate: RefAction | undefined, onDelete: RefAction | undefined): string {
  const parts = [
    onUpdate && onUpdate !== 'NO ACTION' ? `ON UPDATE ${onUpdate}` : '',
    onDelete && onDelete !== 'NO ACTION' ? `ON DELETE ${onDelete}` : '',
  ].filter(Boolean)
  return parts.join(' · ')
}