import { useId, useState } from 'react'
import { X } from 'lucide-react'

import { TODO_SAVED_FILTER_MAX, TODO_SAVED_FILTER_NAME_MAX, TODO_SAVED_FILTER_QUERY_MAX } from '@shared/constants'

import type { SavedTodoFilter, TodoTemplate } from '@shared/types'
import { t } from '../../lib/i18n'

import { todoSettingsService } from './todo-settings-service'
import { randomLocalId } from '../../lib/random-id'
import { Button, IconButton } from '../../components/primitives'
import { commitOnEnter, Input, Select, SettingRow } from '../../components/form'

import { useSession } from '../../store/session'

import { describeError } from './todo-settings-support'

/**
 * A whole count the reader may leave out: an empty field or zero means off, and the stored setting
 * keeps that as null.
 *
 * The field keeps what is being typed while it has focus. Writing every keystroke straight back into
 * the stored setting would let the merge rewrite a half-typed number under the caret — a leading zero
 * vanishing, or a fraction snapping — so the draft is dropped on blur, when the stored count is the
 * one the reader should see. `min` and `max` are the same edges the settings merge applies, so a
 * spinner can never show a count the account would not keep.
 */
export function OptionalCountField({ label, value, min, max, onChange }: {
  label: string
  value: number | null
  min: number
  max: number
  onChange: (value: number | null) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? (value === null ? '' : String(value))
  return (
    <Input
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      aria-label={label}
      value={shown}
      onChange={(event) => {
        const text = event.target.value
        setDraft(text)
        if (text === '') {
          onChange(null)
          return
        }
        const parsed = Number(text)
        if (!Number.isFinite(parsed)) return
        const rounded = Math.round(parsed)
        onChange(rounded <= 0 ? null : Math.min(max, rounded))
      }}
      onBlur={() => setDraft(null)}
      className="w-24 tabular-nums"
    />
  )
}

/**
 * A count the setting always has to hold: a focus length, a break ratio.
 *
 * There is no off state here, so an emptied field writes nothing and, once the caret leaves it, shows
 * the stored count again rather than the blank the merge would refuse. While it has focus the draft is
 * kept for the same reason {@link OptionalCountField} gives.
 */
export function CountField({ label, value, min, max, onChange }: {
  label: string
  value: number
  min: number
  max: number
  onChange: (value: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? String(value)
  return (
    <Input
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      aria-label={label}
      value={shown}
      onChange={(event) => {
        const text = event.target.value
        setDraft(text)
        const parsed = Number(text)
        if (text === '' || !Number.isFinite(parsed)) return
        onChange(Math.round(Math.min(max, Math.max(min, parsed))))
      }}
      onBlur={() => setDraft(null)}
      className="w-24 tabular-nums"
    />
  )
}

/** The empty list a settings object without the field reads as; one instance, so the selector is stable. */
export const NO_SAVED_FILTERS: SavedTodoFilter[] = []

/** The same for the kept task shapes, for the same reason. */
export const NO_TEMPLATES: TodoTemplate[] = []

/**
 * The saved filter lines: a name, the line itself, and what is already kept.
 *
 * A saved filter is a screen the to-do sidebar can reopen, so the row keeps the line exactly as it was
 * typed — the grammar is read when the sidebar opens it, not when it is saved. Both halves are
 * required: a line with no name is a row nobody can pick out, and a name with no line opens an
 * unfiltered screen. The list is the same one the sidebar draws, with the same delete action, because
 * a shortcut removed in one place must not linger in the other.
 */
export function SavedFiltersRow() {
  const saved = useSession((state) => state.settings.todo.savedFilters) ?? NO_SAVED_FILTERS
  const updateSettings = useSession((state) => state.updateSettings)
  const [name, setName] = useState('')
  const [query, setQuery] = useState('')
  const nameId = useId()
  const queryId = useId()
  const canSave = name.trim() !== '' && query.trim() !== '' && saved.length < TODO_SAVED_FILTER_MAX

  /** Writes the whole list, because the settings merge stores a list rather than a row. */
  const add = (): void => {
    if (!canSave) return
    updateSettings({
      todo: {
        savedFilters: [...saved, { id: randomLocalId('filter'), name: name.trim(), query: query.trim() }],
      },
    })
    setName('')
    setQuery('')
  }

  const remove = (id: string): void => {
    updateSettings({ todo: { savedFilters: saved.filter((entry) => entry.id !== id) } })
  }

  return (
    <SettingRow
      title={t('settings.todo_saved_filters')}
      description={(
        <div className="flex flex-col gap-1">
          <span>{t('settings.todo_saved_filters_hint')}</span>
          <code className="break-words text-[length:var(--text-11)] text-[var(--text-quaternary)]">
            {t('settings.todo_saved_filters_syntax')}
          </code>
        </div>
      )}
    >
      <div className="flex w-full max-w-[460px] flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={nameId}
            aria-label={t('settings.todo_saved_filter_name')}
            maxLength={TODO_SAVED_FILTER_NAME_MAX}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="min-w-0 flex-1"
          />
          <Input
            id={queryId}
            aria-label={t('settings.todo_saved_filter_query')}
            placeholder={t('settings.todo_saved_filters_syntax')}
            maxLength={TODO_SAVED_FILTER_QUERY_MAX}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { commitOnEnter(event, add) }}
            className="min-w-0 flex-[2]"
          />
          <Button size="sm" disabled={!canSave} onClick={add}>{t('settings.todo_saved_filter_add')}</Button>
        </div>
        {saved.length === 0 ? (
          <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('settings.todo_saved_filter_empty')}</p>
        ) : (
          <ul aria-label={t('settings.todo_saved_filters')} className="flex flex-col gap-1">
            {saved.map((entry) => (
              <li key={entry.id} className="flex min-h-8 items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2">
                <span className="min-w-0 shrink-0 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{entry.name}</span>
                <code className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--text-quaternary)]">{entry.query}</code>
                <IconButton
                  label={t('todo.saved_filter.delete', { name: entry.name })}
                  size="xs"
                  onClick={() => remove(entry.id)}
                >
                  <X size={12} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </div>
    </SettingRow>
  )
}

/**
 * The task shapes the account has kept.
 *
 * Saving one happens where the task is — the editor's footer — because that is where the shape is on
 * screen. This row is the other half: a template nobody can delete is a menu that only grows, so the
 * list is shown here with the one action that keeps it honest. There is no "add" field: a template is a
 * task, and typing one here would be a second way to describe a task that the editor already describes.
 */
export function TodoTemplatesRow() {
  const templates = useSession((state) => state.settings.todo.templates) ?? NO_TEMPLATES
  const updateSettings = useSession((state) => state.updateSettings)
  const remove = (id: string): void => {
    updateSettings({ todo: { templates: templates.filter((entry) => entry.id !== id) } })
  }
  return (
    <SettingRow
      title={t('settings.todo_templates')}
      description={t('settings.todo_templates_hint')}
    >
      {templates.length === 0 ? (
        <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('settings.todo_templates_empty')}</p>
      ) : (
        <ul aria-label={t('settings.todo_templates')} className="flex w-full max-w-[460px] flex-col gap-1">
          {templates.map((entry) => (
            <li key={entry.id} className="flex min-h-8 items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2">
              <span className="min-w-0 shrink-0 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{entry.name}</span>
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--text-quaternary)]">{entry.title}</span>
              <IconButton
                label={t('todo.template.delete', { name: entry.name })}
                size="xs"
                onClick={() => remove(entry.id)}
              >
                <X size={12} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </SettingRow>
  )
}

/**
 * The CSV import row.
 *
 * The worker already answers with what happened row by row; this row only chooses the document and the one
 * rule a CSV cannot carry — what "already imported" should mean. A refused row is a line number the reader
 * can fix, so the answer is printed rather than swallowed into a toast.
 */
export function TodoImportRow() {
  const fileId = useId()
  const [file, setFile] = useState<File | null>(null)
  const [conflict, setConflict] = useState<'skip' | 'newer' | 'duplicate'>('skip')
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ processed: number, total: number } | null>(null)

  const run = async (): Promise<void> => {
    if (!file) {
      setProblem(t('settings.todo_import_choose'))
      return
    }
    setBusy(true)
    setProblem(null)
    setAnswer(null)
    setProgress(null)
    try {
      const result = await todoSettingsService.importCsv(file, conflict, (processed, total) => setProgress({ processed, total }))
      setAnswer(t('settings.todo_import_result', { created: result.created, updated: result.updated, skipped: result.skipped }))
      setFile(null)
    } catch (cause) {
      setProblem(describeError(cause))
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  // While a slice is running the row counts rows rather than claiming an answer it does not have yet.
  const status = problem ?? (busy && progress ? `${progress.processed} / ${progress.total}` : answer)

  return (
    <SettingRow
      title={t('settings.todo_import')}
      description={(
        <div className="flex flex-col gap-1">
          <span id={fileId}>{t('settings.todo_import_hint')}</span>
          {status && (
            <span role="status" className={problem ? 'text-[var(--danger)]' : 'text-[var(--text-secondary)]'}>{status}</span>
          )}
        </div>
      )}
      controlId={fileId}
    >
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={fileId}
          type="file"
          accept=".csv,text/csv"
          disabled={busy}
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null)
            setAnswer(null)
            setProblem(null)
          }}
          className="min-h-9 max-w-[240px] text-[length:var(--text-11-5)] text-[var(--text-secondary)] file:mr-2 file:rounded-[var(--r-sm)] file:border-0 file:bg-[var(--bg-hover)] file:px-2 file:py-1 file:text-[var(--text-secondary)]"
        />
        <Select
          aria-label={t('settings.todo_import_conflict')}
          value={conflict}
          disabled={busy}
          onChange={(event) => setConflict(event.target.value as 'skip' | 'newer' | 'duplicate')}
          className="max-w-[170px]"
        >
          <option value="skip">{t('settings.todo_import_conflict_skip')}</option>
          <option value="newer">{t('settings.todo_import_conflict_newer')}</option>
          <option value="duplicate">{t('settings.todo_import_conflict_duplicate')}</option>
        </Select>
        <Button size="sm" disabled={busy} onClick={() => void run()}>{t('settings.todo_import_action')}</Button>
      </div>
    </SettingRow>
  )
}

export function TodoShareTargetRow() {
  const address = `${window.location.origin}/share-target?target=todo`
  return (
    <SettingRow title={t('settings.todo_share_target')} description={t('settings.todo_share_target_hint')}>
      <Input readOnly value={address} aria-label={t('settings.todo_share_target')} className="max-w-[360px]" />
    </SettingRow>
  )
}

export function TodoJsonImportRow() {
  const fileId = useId()
  const [file, setFile] = useState<File | null>(null)
  const [operationKey, setOperationKey] = useState('')
  const [conflict, setConflict] = useState<'skip' | 'duplicate'>('skip')
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<Awaited<ReturnType<typeof todoSettingsService.importJson>> | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ processed: number, total: number } | null>(null)

  const run = async (): Promise<void> => {
    if (!file) {
      setProblem(t('settings.todo_import_json_choose'))
      return
    }
    setBusy(true)
    setProblem(null)
    setAnswer(null)
    setProgress(null)
    try {
      // The document is walked in slices, so the row prints how far the walk has come while it runs.
      const result = await todoSettingsService.importJson(
        file,
        conflict,
        operationKey,
        (processed, total) => setProgress({ processed, total }),
      )
      setAnswer(result)
      setFile(null)
      setOperationKey('')
    } catch (cause) {
      setProblem(describeError(cause))
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  return (
    <SettingRow
      title={t('settings.todo_import_json')}
      description={(
        <div className="flex flex-col gap-1">
          <span id={fileId}>{t('settings.todo_import_json_hint')}</span>
          {busy && progress && (
            <span role="status" className="text-[var(--text-secondary)]">{`${progress.processed} / ${progress.total}`}</span>
          )}
          {problem && <span role="alert" className="text-[var(--danger)]">{problem}</span>}
          {answer && (
            <>
              <span role="status" className="text-[var(--text-secondary)]">
                {t('settings.todo_import_json_result', { created: answer.created, skipped: answer.skipped, failed: answer.failed })}
              </span>
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                {[...answer.errors, ...answer.warnings].map((entry) => (
                  <li key={`${entry.row}-${entry.reason}`} className="break-words text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {t('settings.todo_import_json_row', { row: entry.row, reason: entry.reason })}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      controlId={fileId}
    >
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={fileId}
          type="file"
          accept=".json,application/json"
          disabled={busy}
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null)
            setOperationKey(`todo-json-${randomLocalId()}`)
            setAnswer(null)
            setProblem(null)
          }}
          className="min-h-9 max-w-[240px] text-[length:var(--text-11-5)] text-[var(--text-secondary)] file:mr-2 file:rounded-[var(--r-sm)] file:border-0 file:bg-[var(--bg-hover)] file:px-2 file:py-1 file:text-[var(--text-secondary)]"
        />
        <Select
          aria-label={t('settings.todo_import_conflict')}
          value={conflict}
          disabled={busy}
          onChange={(event) => setConflict(event.target.value as 'skip' | 'duplicate')}
          className="max-w-[170px]"
        >
          <option value="skip">{t('settings.todo_import_conflict_skip')}</option>
          <option value="duplicate">{t('settings.todo_import_conflict_duplicate')}</option>
        </Select>
        <Button size="sm" loading={busy} disabled={busy} onClick={() => void run()}>{t('settings.todo_import_action')}</Button>
      </div>
    </SettingRow>
  )
}

