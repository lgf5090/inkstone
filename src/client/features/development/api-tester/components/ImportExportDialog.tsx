import { useId, useEffect, useMemo, useState } from 'react'
import { Download, RefreshCw, Trash2, Upload } from 'lucide-react'
import { stateDataOf } from '@shared/development/api-tester/state'
import type { ApiTesterFile } from '@shared/development/api-tester/types'
import { Modal, confirm } from '../../../../components/overlay'
import { Button, IconButton } from '../../../../components/primitives'
import { Textarea } from '../../../../components/form'
import { CopyButton } from '../../../../components/copy-button'
import { useUi } from '../../../../store/ui'
import { t } from '../../../../lib/i18n'
import { formatBytes } from '../../../../lib/time'
import { fetchFileText, fileUrl, listFiles, uploadText } from '../api'
import { deleteUploadedFile } from '../lib/uploads'
import { detectImportFormat, importStateWithReport, parseImportText, toPostmanCollection } from '../lib/importers'
import { datedJsonName, downloadBlob, downloadJson } from '../lib/download'
import { useApiTesterStore } from '../store'

const TEXT_FILE_KINDS = new Set(['json', 'txt', 'csv', 'xml', 'html'])

function isTextFile(file: ApiTesterFile): boolean {
  return TEXT_FILE_KINDS.has(file.kind)
}

export function ImportExportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const state = useApiTesterStore((s) => s.state)
  const workspaceId = useApiTesterStore((s) => s.activeWorkspaceId)
  const replaceState = useApiTesterStore((s) => s.replaceState)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [scriptCount, setScriptCount] = useState(0)
  const [warnings, setWarnings] = useState<string[]>([])
  const [reviewed, setReviewed] = useState(false)
  const [files, setFiles] = useState<ApiTesterFile[]>([])
  const [filesLoading, setFilesLoading] = useState(false)
  const errorId = useId()

  // The dialog stays mounted, so this used to serialise the whole workspace on every keystroke in the
  // request editor. It is only worth building while the dialog is open.
  const exportJson = useMemo(
    () => (open ? JSON.stringify(stateDataOf(state), null, 2) : ''),
    [open, state],
  )

  const loadFiles = async () => {
    setFilesLoading(true)
    try {
      setFiles(await listFiles())
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setFilesLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setText('')
    setError('')
    setScriptCount(0)
    setWarnings([])
    setReviewed(false)
    void loadFiles()
  }, [open])

  const download = () => {
    downloadBlob(datedJsonName('api-tester'), new Blob([exportJson], { type: 'application/json' }))
  }

  const downloadPostman = () => {
    downloadJson('api-tester.postman_collection.json', toPostmanCollection(useApiTesterStore.getState().state))
  }

  const importText = async (value: string) => {
    try {
      let parsed: unknown
      try {
        parsed = parseImportText(value)
      } catch {
        throw new Error(t('development.apitester.invalid_state'))
      }
      if (!detectImportFormat(parsed)) {
        throw new Error(t('development.apitester.invalid_state'))
      }
      const report = importStateWithReport(parsed, workspaceId)
      const normalized = report.state
      const scripts = normalized.nodes.filter((node) => node.preScript?.trim() || node.tests?.trim()).length
      if (!reviewed && (scripts > 0 || report.warnings.length > 0)) {
        setScriptCount(scripts)
        setWarnings(report.warnings)
        setReviewed(true)
        return
      }
      const ok = await confirm({
        title: t('development.apitester.import_confirm_title'),
        description: t('development.apitester.import_confirm_desc'),
        tone: 'danger',
        confirmLabel: t('development.apitester.import'),
        cancelLabel: t('common.cancel'),
      })
      if (!ok) return
      // The imported tree replaces every node id, so any open tab or stored result now points at a
      // request that does not exist. `replaceState` prunes those along with the swap.
      replaceState(normalized)
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }

  const saveToServer = async () => {
    try {
      await uploadText(exportJson, 'json', `api-tester-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`, 'application/json')
      useUi.getState().toast({ title: t('development.apitester.files.saved_at'), tone: 'success' })
      await loadFiles()
    } catch (failure) {
      useUi.getState().toast({ title: failure instanceof Error ? failure.message : String(failure), tone: 'danger' })
    }
  }

  const removeFile = async (file: ApiTesterFile) => {
    const ok = await confirm({
      title: t('development.apitester.files.delete'),
      description: t('development.apitester.files.delete_confirm'),
      tone: 'danger',
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
    })
    if (!ok) return
    try {
      // A file a request still points at stays: deleting it here would break that request's body.
      deleteUploadedFile(file.id)
      await loadFiles()
    } catch (failure) {
      useUi.getState().toast({ title: failure instanceof Error ? failure.message : String(failure), tone: 'danger' })
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t('development.apitester.io_title')} description={t('development.apitester.io_desc')} width={700}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" className="gap-1" onClick={download}><Download size={13} /> {t('development.apitester.download_json')}</Button>
          <Button size="sm" variant="ghost" className="gap-1" onClick={downloadPostman}><Download size={13} /> {t('development.apitester.download_postman')}</Button>
          <CopyButton text={exportJson} label={t('development.apitester.common.copy')} toastMessage={t('development.apitester.copied_to_clipboard')} className="px-2" />
          <Button size="sm" variant="ghost" className="gap-1" onClick={() => void saveToServer()}><Upload size={13} /> {t('development.apitester.io.save_to_server')}</Button>
        </div>
        <div className="space-y-1">
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.apitester.import_data')}</span>
          <p className="rounded-[var(--r-sm)] border border-[var(--warning)]/40 bg-[var(--warning-softer)] p-2 text-[length:var(--text-10-5)] text-[var(--warning)]">
            {t('development.apitester.export_secrets_warning')}
          </p>
          <Textarea
            value={text}
            onChange={(event) => { setText(event.target.value); setError(''); setScriptCount(0); setWarnings([]); setReviewed(false) }}
            placeholder={t('development.apitester.import_data_placeholder')}
            aria-label={t('development.apitester.import_data')}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className="min-h-[140px] resize-y font-mono text-[length:var(--text-11)]"
            spellCheck={false}
          />
          {warnings.length > 0 && <div role="status" className="rounded-[var(--r-sm)] border border-[var(--warning)]/40 bg-[var(--warning-softer)] p-2 text-[length:var(--text-10-5)] text-[var(--warning)]">{t('development.apitester.import_ignored_fields', { fields: warnings.join(', ') })}</div>}
          {scriptCount > 0 && <div role="status" className="rounded-[var(--r-sm)] border border-[var(--warning)]/40 bg-[var(--warning-softer)] p-2 text-[length:var(--text-10-5)] text-[var(--warning)]">{t('development.apitester.script_warning', { count: scriptCount })}</div>}
          {error && <p id={errorId} role="alert" className="text-[length:var(--text-10-5)] text-[var(--danger)]">{error}</p>}
          <Button size="sm" disabled={!text.trim()} onClick={() => void importText(text)}>{scriptCount > 0 ? t('development.apitester.import_with_scripts') : t('development.apitester.import')}</Button>
        </div>
        <div className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
          <div className="flex items-center gap-2">
            <span className="flex-1 text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">{t('development.apitester.files.title')}</span>
            <IconButton label={t('development.apitester.files.load')} size="sm" onClick={() => void loadFiles()}>
              <RefreshCw size={13} className={filesLoading ? 'animate-spin' : undefined} />
            </IconButton>
          </div>
          {files.length === 0 ? (
            <p className="py-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.apitester.files.empty')}</p>
          ) : (
            <div className="max-h-48 overflow-y-auto">
              {files.map((file) => (
                <div key={file.id} className="flex items-center gap-2 border-b border-[var(--border-subtle)] py-1 text-[length:var(--text-11)]">
                  <span className="shrink-0 rounded-[var(--r-xs)] bg-[var(--bg-inset)] px-1 font-mono text-[length:var(--text-9)] text-[var(--text-tertiary)]">{file.kind}</span>
                  <span className="min-w-0 flex-1 truncate font-mono">{file.name}</span>
                  <span className="shrink-0 text-[var(--text-tertiary)]">{formatBytes(file.size)}</span>
                  <span className="shrink-0 text-[var(--text-tertiary)]">{new Date(file.createdAt).toLocaleString()}</span>
                  {isTextFile(file) && (
                    <Button size="sm" variant="ghost" onClick={() => void fetchFileText(file.id).then((value) => { setText(value); setScriptCount(0); setWarnings([]); setReviewed(false); setError('') }).catch((failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)))}>
                      {t('development.apitester.files.load')}
                    </Button>
                  )}
                  <a href={fileUrl(file.id)} download={file.name} className="rounded-[var(--r-sm)] p-1 text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]" aria-label={t('development.apitester.files.download')}>
                    <Download size={13} />
                  </a>
                  <IconButton label={t('development.apitester.files.delete')} size="sm" onClick={() => void removeFile(file)} className="text-[var(--text-tertiary)] hover:text-[var(--danger)]">
                    <Trash2 size={13} />
                  </IconButton>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}
