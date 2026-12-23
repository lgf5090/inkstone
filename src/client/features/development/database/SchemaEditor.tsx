import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Plus, Table2 } from 'lucide-react'
import type { SchemaModel } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { t } from '../../../lib/i18n'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { Button } from '../../../components/primitives'
import { Input, Textarea } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { SelectMenu } from '../../../components/select-menu'
import { createDiagramTable, parsedTableToDiagramTable, schemaToDiagram, syncRelationships, type DiagramColumn, type DiagramDraft, type DiagramIndex, type DiagramTable } from './diagram'
import { makeDiagramId, type DiagramConstraint } from './constraints'
import { buildDiagramDdl, type DiagramDdlPlan } from './diagram-ddl'
import { databaseCapabilityReason, databaseCapabilitySummary } from './capability-text'
import { TableCreateDialog, type CreateTableColumn, type CreateTableOptions } from './TableCreateDialog'
import { IndexDialog } from './IndexDialog'
import { ConstraintDialog } from './ConstraintDialog'
import { RelationshipDialog, type RelationshipInput } from './RelationshipDialog'
import { DdlPreviewDialog } from './DdlPreviewDialog'
import { extractSqlTableReferences, parseSchemaDefinition } from './schema-parse'
import { buildSqlObjectPlan, cloneSqlObjects, editorSignature, foreignKeyReferencingTables, indexesForSchema, manualWarning, notify, sqlObjectSignature } from './schema-editor-support'
import type { EditorTab, SchemaEditorProps, SqlObjectDraft } from './schema-editor-support'
import { SchemaEditorView } from './SchemaEditorView'
export type { SchemaEditorProps } from './schema-editor-support'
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
    const originalLower = sqlDialog.originalName?.toLowerCase() ?? null
    const isOtherEntry = (entry: { name: string }, name: string) => entry.name.toLowerCase() === name.toLowerCase()
      && (originalLower === null || entry.name.toLowerCase() !== originalLower)
    const duplicate = sqlDialog.kind === 'view'
      ? sqlDraft.views.some((entry) => isOtherEntry(entry, parsed.name))
      : sqlDraft.triggers.some((entry) => isOtherEntry(entry, parsed.name))
    if (duplicate) {
      notify(t('development.database.diagram.name_exists'), 'warning')
      return
    }
    const keepOriginal = (entry: { name: string }) => originalLower === null || entry.name.toLowerCase() !== originalLower
    const next: SqlObjectDraft = sqlDialog.kind === 'view'
      ? { ...sqlDraft, views: [...sqlDraft.views.filter(keepOriginal), { name: parsed.name, sql: sqlDialog.sql.trim() }] }
      : { ...sqlDraft, triggers: [...sqlDraft.triggers.filter(keepOriginal), { name: parsed.name, sql: sqlDialog.sql.trim(), table: 'table' in parsed ? parsed.table ?? sqlDialog.table : sqlDialog.table }] }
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
    const dependents = [...new Set([
      ...fullSchema.views.filter((view) => extractSqlTableReferences(view.sql, 'view').some((name) => name.toLowerCase() === table.name.toLowerCase())).map((view) => view.name),
      ...fullSchema.triggers.filter((trigger) => extractSqlTableReferences(trigger.sql, 'trigger').some((name) => name.toLowerCase() === table.name.toLowerCase())).map((trigger) => trigger.name),
      ...foreignKeyReferencingTables(fullSchema, table.name),
    ])]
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
    <SchemaEditorView
      tableDraft={tableDraft}
      setRenameValue={setRenameValue}
      setRenameOpen={setRenameOpen}
      dirty={dirty}
      sqlDirty={sqlDirty}
      tab={tab}
      addColumn={addColumn}
      setIndexDialog={setIndexDialog}
      setRelationDialog={setRelationDialog}
      setConstraintDialog={setConstraintDialog}
      openSqlObjectDialog={openSqlObjectDialog}
      setCreateOpen={setCreateOpen}
      resetDraft={resetDraft}
      save={save}
      saving={saving}
      schemaRebuildReason={schemaRebuildReason}
      schemaRebuildReasonId={schemaRebuildReasonId}
      dropTable={dropTable}
      capabilityNotice={capabilityNotice}
      setTab={setTab}
      setTableDraft={setTableDraft}
      moveColumn={moveColumn}
      removeColumn={removeColumn}
      updateColumn={updateColumn}
      removeIndex={removeIndex}
      foreignKeys={foreignKeys}
      removeConstraint={removeConstraint}
      uniques={uniques}
      checks={checks}
      unknown={unknown}
      sqlDraft={sqlDraft}
      deleteSqlObject={deleteSqlObject}
      dialogs={dialogs}
    />
  )
}
