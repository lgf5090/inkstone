import { useState } from 'react'
import { Modal } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { Field, Input, Segmented, Textarea } from '../../../../components/form'
import { t } from '../../../../lib/i18n'
import { useUiStore } from '../../../../lib/ui-store'
import { parseShortlinkImport } from '@shared/tools/shortlinks/import-parse'
import { useShortlinksStore } from '../store'
import { shortlinksApi } from '../api'

const MAX_IMPORT_BYTES = 1024 * 1024

interface ImportFailure {
  line: number
  slug?: string
  url: string
  reason: string
}

export function ImportModal() {
  const open = useShortlinksStore((s) => s.importModalOpen)
  const setOpen = useShortlinksStore((s) => s.setImportModalOpen)
  const fetchLinks = useShortlinksStore((s) => s.fetchLinks)
  const fetchDashboard = useShortlinksStore((s) => s.fetchDashboard)

  const [format, setFormat] = useState<'csv' | 'txt'>('csv')
  const [content, setContent] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [failures, setFailures] = useState<ImportFailure[]>([])

  const handleClose = () => {
    setContent('')
    setFailures([])
    setOpen(false)
  }

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > MAX_IMPORT_BYTES) {
      useUiStore.getState().toast(t('tools.shortlinks.modal.import_too_large'), 'error')
      return
    }
    const reader = new FileReader()
    reader.onload = (event) => {
      const res = event.target?.result
      if (typeof res === 'string') setContent(res)
    }
    reader.onerror = () => {
      useUiStore.getState().toast(t('tools.shortlinks.modal.import_read_failed'), 'error')
    }
    reader.readAsText(file)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = content.trim()
    if (!trimmed) return

    setSubmitting(true)
    try {
      const parsed = parseShortlinkImport(trimmed, format)
      if (parsed.items.length === 0) {
        throw new Error(t('tools.shortlinks.modal.import_no_urls'))
      }
      const res = await shortlinksApi.importData({ items: parsed.items })
      const allErrors: ImportFailure[] = [
        ...parsed.issues.map((issue) => ({
          line: issue.line,
          url: issue.raw,
          reason: t(
            issue.reason === 'invalid_url'
              ? 'tools.shortlinks.modal.import_error_invalid_url'
              : 'tools.shortlinks.modal.import_error_missing_url',
          ),
        })),
        ...res.errors,
      ]
      setFailures(allErrors)
      useUiStore.getState().toast(
        t('tools.shortlinks.modal.import_result', { count: res.imported }),
        'success',
      )
      void fetchLinks()
      void fetchDashboard()
      if (allErrors.length === 0) handleClose()
    } catch (err) {
      useUiStore.getState().toast((err as Error).message, 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      open={open}
      dismissible={!submitting}
      onClose={handleClose}
      title={t('tools.shortlinks.modal.import_title')}
      width={520}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button variant="ghost" onClick={handleClose} disabled={submitting}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={handleSubmit} disabled={submitting || !content.trim()}>
            {t('tools.shortlinks.modal.import_submit')}
          </Button>
        </div>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4 py-2">
        <div className="space-y-1.5">
          <div className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {t('tools.shortlinks.modal.import_type')}
          </div>
          <Segmented
            size="sm"
            value={format}
            label={t('tools.shortlinks.modal.import_type')}
            onChange={setFormat}
            options={[
              { value: 'csv', label: t('tools.shortlinks.modal.import_csv_label') },
              { value: 'txt', label: t('tools.shortlinks.modal.import_txt_label') },
            ]}
          />
        </div>

        <Field label={t('tools.shortlinks.modal.import_content')}>
          <div className="space-y-2">
            <Input
              type="file"
              accept={format === 'csv' ? '.csv,text/csv' : '.txt,text/plain'}
              onChange={handleFileUpload}
              className="h-auto py-1.5 text-[length:var(--text-12)]"
              aria-label={t('tools.shortlinks.modal.import_content')}
            />
            <Textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={8}
              placeholder={
                format === 'csv'
                  ? t('tools.shortlinks.modal.import_csv_placeholder')
                  : t('tools.shortlinks.modal.import_txt_placeholder')
              }
              className="font-mono text-[length:var(--text-12)] py-2"
            />
          </div>
        </Field>

        {failures.length > 0 && (
          <div
            role="alert"
            aria-live="polite"
            className="rounded-[var(--r-md)] border border-[var(--danger)] bg-[var(--danger-soft)] p-3 space-y-1.5"
          >
            <div className="text-[length:var(--text-12)] font-semibold text-[var(--danger)]">
              {t('tools.shortlinks.modal.import_failures', { count: failures.length })}
            </div>
            <ul className="max-h-40 overflow-y-auto space-y-1 text-[length:var(--text-11)] font-mono text-[var(--text-secondary)]">
              {failures.map((failure, index) => (
                <li key={`${failure.line}-${index}`}>
                  {t('tools.shortlinks.modal.import_failure_line', { line: failure.line })} ·{' '}
                  {failure.slug ? `/${failure.slug}` : failure.url} · {failure.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
      </form>
    </Modal>
  )
}