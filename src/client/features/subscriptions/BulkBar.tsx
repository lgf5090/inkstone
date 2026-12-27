/**
 * The row of things to do with a selection, and the two file operations that need no selection.
 *
 * Export and import live here rather than in the settings dialog because they act on the list the reader
 * is looking at, and because a settings screen is where a preference goes, not where a file goes.
 *
 * Import deliberately does not create anything until the reader has seen how many rows the file held:
 * a spreadsheet is the one input where a person can hand over four hundred lines without counting them,
 * and the number is the difference between reviewing an import and discovering one.
 */
import { useRef, useState, type ReactElement } from 'react'
import { Download, FileUp, Tag, Trash2, XCircle } from 'lucide-react'
import { t } from '../../lib/i18n'
import { isImeComposing } from '../../lib/ime'
import { Button, IconButton } from '../../components/primitives'
import { Input } from '../../components/form'
import { confirm } from '../../components/overlay'
import { useUi } from '../../store/ui'
import type { SubscriptionItem } from '@shared/subscriptions/model'
import { DEFAULT_TIMEZONE, IMPORT_LIMIT, IMPORT_MAX_BYTES } from '@shared/subscriptions/model'
import { CSV_BOM, csvFilename, parseCsv, rowToInput, toCsv, type RowInputError } from './csv'
import { downloadTextFile } from '../../lib/export-note'
import { useSubscriptions } from './store'

function rowErrorMessage(error: RowInputError): string {
  switch (error) {
    case 'invalid_amount': return t('subscriptions.import.bad_amount')
    case 'invalid_intro_price': return t('subscriptions.import.bad_intro_price')
    case 'invalid_period_value': return t('subscriptions.import.bad_period_value')
    case 'invalid_reminder_rules': return t('subscriptions.import.bad_reminder_rules')
  }
}

export function BulkBar({ items }: { items: readonly SubscriptionItem[] }): ReactElement | null {
  const selection = useSubscriptions((state) => state.selection)
  const clearSelection = useSubscriptions((state) => state.clearSelection)
  const bulk = useSubscriptions((state) => state.bulk)
  const importRows = useSubscriptions((state) => state.importRows)
  const timezone = useSubscriptions((state) => state.settings?.timezone ?? DEFAULT_TIMEZONE)
  const fileRef = useRef<HTMLInputElement>(null)
  const [categoryDraft, setCategoryDraft] = useState<string | null>(null)
  const [pending, setPending] = useState<{ rows: ReturnType<typeof parseCsv>; filename: string } | null>(null)
  const [skipped, setSkipped] = useState<{ total: number; rows: Array<{ row: number; reason: string }> } | null>(null)
  const [working, setWorking] = useState(false)
  const workingRef = useRef(false)

  const run = async (action: () => Promise<void>): Promise<void> => {
    if (workingRef.current) return
    workingRef.current = true
    setWorking(true)
    try {
      await action()
    } catch (error) {
      useUi.getState().toast({
        title: t('subscriptions.action_failed'),
        description: error instanceof Error ? error.message : undefined,
        tone: 'danger',
      })
    } finally {
      workingRef.current = false
      setWorking(false)
    }
  }

  const report = (count: number, action: string): void => {
    useUi.getState().toast({
      title: t('subscriptions.bulk.done'),
      description: t('subscriptions.bulk.done_detail', { count, action }),
      tone: count > 0 ? 'success' : 'warning',
    })
  }

  const apply = async (action: 'activate' | 'deactivate', label: string): Promise<void> => {
    await run(async () => { report(await bulk(action), label) })
  }

  const applyCategory = async (): Promise<void> => {
    const category = (categoryDraft ?? '').trim()
    if (!category) return
    await run(async () => {
      report(await bulk('set_category', category), t('subscriptions.bulk.category'))
      setCategoryDraft(null)
    })
  }

  const trashSelected = async (): Promise<void> => {
    const ok = await confirm({
      title: t('subscriptions.bulk.trash'),
      description: t('subscriptions.bulk.trash_confirm', { count: selection.length }),
      confirmLabel: t('subscriptions.bulk.trash'),
    })
    if (ok) await run(async () => { report(await bulk('trash'), t('subscriptions.bulk.trash')) })
  }

  const exportCsv = (): void => {
    // Excel reads a UTF-8 file in the local codepage unless the document opens with a byte-order mark,
    // which is how a plan named in Chinese comes back as mojibake; the importer strips the same mark.
    downloadTextFile(csvFilename(new Date(), timezone), `${CSV_BOM}${toCsv(items, timezone)}`, 'text/csv;charset=utf-8')
  }

  const pickFile = async (file: File | undefined): Promise<void> => {
    if (!file) return
    if (file.size > IMPORT_MAX_BYTES) {
      useUi.getState().toast({ title: t('subscriptions.import.too_large'), tone: 'danger' })
      return
    }
    try {
      const text = await file.text()
      const rows = parseCsv(text)
      if (rows.length > IMPORT_LIMIT) {
        useUi.getState().toast({ title: t('subscriptions.import.too_many_rows', { limit: IMPORT_LIMIT }), tone: 'danger' })
        return
      }
      setSkipped(null)
      setPending({ rows, filename: file.name })
    } catch (error) {
      // A file the browser would not hand over is not an empty spreadsheet. Saying "0 rows" here would
      // send the reader back to check the file rather than the disk, the selection or the permission.
      useUi.getState().toast({
        title: t('subscriptions.import.read_failed'),
        description: error instanceof Error ? error.message : undefined,
        tone: 'danger',
      })
    }
  }

  const confirmImport = async (): Promise<void> => {
    if (!pending) return
    await run(async () => {
      const parsed = pending.rows.map(rowToInput)
      const badIndex = parsed.findIndex((entry) => 'error' in entry)
      if (badIndex >= 0) {
        const bad = parsed[badIndex]
        const reason = 'error' in bad! ? rowErrorMessage(bad.error) : ''
        useUi.getState().toast({
          title: t('subscriptions.action_failed'),
          description: t('subscriptions.import.bad_row', { row: badIndex + 1, reason }),
          tone: 'danger',
        })
        return
      }
      const inputs = parsed.map((entry) => ('input' in entry ? entry.input : {}))
      const result = await importRows(inputs)
      setPending(null)
      if (!result) return
      setSkipped(result.skipped.length ? { total: result.skipped.length, rows: result.skipped.slice(0, 50) } : null)
      useUi.getState().toast({
        title: t('subscriptions.import.done'),
        description: t('subscriptions.import.done_detail', { created: result.created, skipped: result.skipped.length }),
        tone: result.skipped.length ? 'warning' : 'success',
      })
    })
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
      {selection.length > 0 && (
        <>
          <span className="text-[length:var(--text-11-5)] tabular-nums text-[var(--text-secondary)]">
            {t('subscriptions.bulk.selected', { count: selection.length })}
          </span>
          <Button size="sm" variant="secondary" disabled={working} onClick={() => void apply('activate', t('subscriptions.bulk.activate'))}>
            {t('subscriptions.bulk.activate')}
          </Button>
          <Button size="sm" variant="secondary" disabled={working} onClick={() => void apply('deactivate', t('subscriptions.bulk.deactivate'))}>
            {t('subscriptions.bulk.deactivate')}
          </Button>
          <Button size="sm" variant="secondary" icon={<Tag size={12} />} disabled={working} onClick={() => setCategoryDraft('')}>
            {t('subscriptions.bulk.category')}
          </Button>
          <Button size="sm" variant="ghost" icon={<Trash2 size={12} />} disabled={working} onClick={() => void trashSelected()}>
            {t('subscriptions.bulk.trash')}
          </Button>
          <IconButton label={t('subscriptions.bulk.clear')} size="sm" disabled={working} onClick={clearSelection}>
            <XCircle size={13} />
          </IconButton>
          {categoryDraft !== null && (
            <form
              className="flex w-full items-center gap-1.5"
              onSubmit={(event) => { event.preventDefault(); void applyCategory() }}
            >
              <Input
                className="min-w-0 flex-1"
                autoFocus
                disabled={working}
                value={categoryDraft}
                aria-label={t('subscriptions.bulk.category')}
                placeholder={t('subscriptions.bulk.category_placeholder')}
                onChange={(event) => setCategoryDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (isImeComposing(event)) return
                  if (event.key === 'Escape') setCategoryDraft(null)
                }}
              />
              <Button type="submit" size="sm" variant="primary" disabled={!categoryDraft.trim() || working}>
                {t('subscriptions.bulk.apply')}
              </Button>
              <Button size="sm" variant="ghost" disabled={working} onClick={() => setCategoryDraft(null)}>{t('subscriptions.cancel')}</Button>
            </form>
          )}
        </>
      )}
      <input
        ref={fileRef}
        type="file"
        accept=".csv,text/csv"
        disabled={working}
        className="hidden"
        aria-label={t('subscriptions.import.pick')}
        onChange={(event) => void pickFile(event.target.files?.[0])}
      />
      <Button size="sm" variant="ghost" icon={<Download size={13} />} onClick={exportCsv}>
        {t('subscriptions.export')}
      </Button>
      <Button size="sm" variant="ghost" icon={<FileUp size={13} />} disabled={working} onClick={() => fileRef.current?.click()}>
        {t('subscriptions.import')}
      </Button>
      {pending && (
        <form
          className="flex w-full items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2 py-1.5"
          onSubmit={(event) => { event.preventDefault(); void confirmImport() }}
        >
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
            {t('subscriptions.import.confirm', { filename: pending.filename, count: pending.rows.length })}
          </span>
          <Button size="sm" variant="ghost" disabled={working} onClick={() => setPending(null)}>{t('subscriptions.cancel')}</Button>
          <Button type="submit" size="sm" variant="primary" loading={working}>{t('subscriptions.import.go')}</Button>
        </form>
      )}
      {skipped && (
        <details className="w-full rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2 py-1.5 text-[length:var(--text-11-5)]">
          <summary className="cursor-pointer text-[var(--text-secondary)]">
            {t('subscriptions.import.skipped_heading', { count: skipped.total })}
          </summary>
          <ul className="mt-1 max-h-36 space-y-0.5 overflow-y-auto text-[var(--text-tertiary)]">
            {skipped.rows.map((entry, index) => (
              <li key={`${entry.row}-${index}`} className="break-words">
                {t('subscriptions.import.bad_row', { row: entry.row, reason: entry.reason })}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
