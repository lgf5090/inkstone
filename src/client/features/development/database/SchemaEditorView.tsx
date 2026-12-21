
import { ArrowDown, ArrowUp, Loader2, Pencil, Plus, Save, Trash2, Undo2 } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { Button, IconButton } from '../../../components/primitives'
import { Checkbox, Input } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { type DiagramColumn, type DiagramIndex, type DiagramTable } from './diagram'
import { type DiagramConstraint } from './constraints'
import { COMMON_COLUMN_TYPES } from './TableCreateDialog'
import { type RelationshipInput } from './RelationshipDialog'
import { TABS, describeActions } from './schema-editor-support'
import type { EditorTab, SqlObjectDraft } from './schema-editor-support'

import type { Dispatch, SetStateAction, JSX } from 'react'
export interface SchemaEditorViewProps {
  tableDraft: DiagramTable;
  setRenameValue: Dispatch<SetStateAction<string>>;
  setRenameOpen: Dispatch<SetStateAction<boolean>>;
  dirty: boolean;
  sqlDirty: boolean;
  tab: EditorTab;
  addColumn: () => void;
  setIndexDialog: Dispatch<SetStateAction<{ initial: DiagramIndex | null; } | null>>;
  setRelationDialog: Dispatch<SetStateAction<{ initial: Partial<RelationshipInput>; } | null>>;
  setConstraintDialog: Dispatch<SetStateAction<{ kind: "unique" | "check"; initial: DiagramConstraint | null; } | null>>;
  openSqlObjectDialog: (kind: "view" | "trigger", name?: string | null) => void;
  setCreateOpen: Dispatch<SetStateAction<boolean>>;
  resetDraft: () => void;
  save: () => void;
  saving: boolean;
  Boolean: BooleanConstructor;
  schemaRebuildReason: string | undefined;
  schemaRebuildReasonId: string;
  dropTable: () => void;
  capabilityNotice: string;
  setTab: Dispatch<SetStateAction<EditorTab>>;
  setTableDraft: Dispatch<SetStateAction<DiagramTable | null>>;
  String: StringConstructor;
  moveColumn: (index: number, direction: -1 | 1) => void;
  removeColumn: (id: string) => void;
  updateColumn: (id: string, patch: Partial<DiagramColumn>) => void;
  removeIndex: (id: string) => void;
  foreignKeys: DiagramConstraint[];
  removeConstraint: (id: string) => void;
  uniques: DiagramConstraint[];
  checks: DiagramConstraint[];
  unknown: DiagramConstraint[];
  sqlDraft: SqlObjectDraft;
  deleteSqlObject: (kind: "view" | "trigger", name: string) => void;
  dialogs: JSX.Element;
}

export function SchemaEditorView({
  tableDraft,
  setRenameValue,
  setRenameOpen,
  dirty,
  sqlDirty,
  tab,
  addColumn,
  setIndexDialog,
  setRelationDialog,
  setConstraintDialog,
  openSqlObjectDialog,
  setCreateOpen,
  resetDraft,
  save,
  saving,
  Boolean,
  schemaRebuildReason,
  schemaRebuildReasonId,
  dropTable,
  capabilityNotice,
  setTab,
  setTableDraft,
  String,
  moveColumn,
  removeColumn,
  updateColumn,
  removeIndex,
  foreignKeys,
  removeConstraint,
  uniques,
  checks,
  unknown,
  sqlDraft,
  deleteSqlObject,
  dialogs,
}: SchemaEditorViewProps) {
  return (<div className="flex h-full min-h-0 flex-col">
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
    </div>);
}
