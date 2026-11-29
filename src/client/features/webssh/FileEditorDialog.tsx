import { useEffect, useMemo, useRef, useState } from 'react'
import type { WebsshSftpEntry } from '@shared/webssh/types'
import { Button, Spinner } from '../../components/primitives'
import { Modal, confirm } from '../../components/overlay'
import { ApiError, request } from '../../lib/api'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { SftpCodeEditor, fileEditorLanguage } from './SftpCodeEditor'
import { putSftpChunk, readSftpText, SFTP_TEXT_READ_LIMIT as EDIT_LIMIT } from './sftp-text'

interface EditorError {
  kind: 'read' | 'write'
  message: string
}

function errorText(caught: unknown): string {
  if (caught instanceof ApiError) return caught.message
  if (caught instanceof Error && caught.message) return caught.message
  return t('webssh.error.generic')
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError')
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`
}

export function FileEditorDialog({ open, entry, sessionId, onClose, onSaved }: {
  open: boolean
  entry: WebsshSftpEntry | null
  sessionId: string
  onClose: () => void
  onSaved: () => void
}) {
  const [text, setText] = useState('')
  const [original, setOriginal] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<EditorError | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [baseMtime, setBaseMtime] = useState<number | null>(null)
  const loadControllerRef = useRef<AbortController | null>(null)
  const saveControllerRef = useRef<AbortController | null>(null)
  const entryRef = useRef(entry)
  const contextKeyRef = useRef('')
  entryRef.current = entry
  const entryPath = entry?.path ?? ''
  const contextKey = `${open ? sessionId : ''}:${entryPath}`
  contextKeyRef.current = contextKey

  useEffect(() => {
    loadControllerRef.current?.abort()
    saveControllerRef.current?.abort()
    setSaving(false)
    if (!open || !entryPath) return
    const controller = new AbortController()
    loadControllerRef.current = controller
    const target = entryRef.current
    if (!target) return
    setLoading(true)
    setError(null)
    setText('')
    setOriginal('')
    setBaseMtime(target.mtime)
    void (async () => {
      const decoded = await readSftpText(sessionId, target, EDIT_LIMIT, controller.signal)
      throwIfAborted(controller.signal)
      setText(decoded)
      setOriginal(decoded)
    })().catch((caught: unknown) => {
      if (!controller.signal.aborted) setError({ kind: 'read', message: errorText(caught) })
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [open, sessionId, entryPath, reloadToken])

  const dirty = text !== original
  const lines = useMemo(() => (text ? text.split('\n').length : 0), [text])
  const bytes = useMemo(() => new TextEncoder().encode(text).byteLength, [text])
  const language = useMemo(() => fileEditorLanguage(entry?.name ?? ''), [entry?.name])

  const close = async () => {
    if (saving) return
    if (dirty) {
      const approved = await confirm({
        title: t('webssh.editor.discard_title'),
        description: t('webssh.editor.discard_description'),
        tone: 'danger',
        confirmLabel: t('webssh.actions.close'),
      })
      if (!approved) return
    }
    onClose()
  }

  const save = async () => {
    const target = entryRef.current
    if (!target || !dirty || saving) return
    const buffer = new TextEncoder().encode(text)
    if (buffer.byteLength > EDIT_LIMIT) {
      setError({ kind: 'write', message: t('webssh.editor.too_large', { name: target.name }) })
      return
    }
    const controller = new AbortController()
    saveControllerRef.current = controller
    const savedText = text
    setSaving(true)
    setError(null)
    let transferId = ''
    let committed = false
    try {
      const latest = await request<{ entry: WebsshSftpEntry }>(`/api/webssh/sessions/${sessionId}/sftp/stat`, {
        method: 'POST',
        body: { path: target.path },
        signal: controller.signal,
      })
      throwIfAborted(controller.signal)
      const changed = baseMtime !== null && latest.entry.mtime !== null && latest.entry.mtime !== baseMtime
      const approved = await confirm({
        title: changed ? t('webssh.editor.conflict_title') : t('webssh.editor.overwrite_title'),
        description: changed
          ? t('webssh.editor.conflict_description', { name: target.name })
          : t('webssh.editor.overwrite_description', { name: target.name }),
        tone: 'danger',
        confirmLabel: changed ? t('webssh.editor.confirm_conflict') : t('webssh.editor.confirm_overwrite'),
      })
      throwIfAborted(controller.signal)
      if (!approved) return
      const created = await request<{ transferId: string; chunkSize: number }>(`/api/webssh/sessions/${sessionId}/sftp/uploads`, {
        method: 'POST',
        body: { path: target.path, size: buffer.byteLength },
        signal: controller.signal,
      })
      transferId = created.transferId
      throwIfAborted(controller.signal)
      let offset = 0
      while (offset < buffer.byteLength) {
        throwIfAborted(controller.signal)
        const chunk = buffer.slice(offset, Math.min(offset + created.chunkSize, buffer.byteLength))
        await putSftpChunk(sessionId, transferId, offset, new Blob([chunk]), controller.signal)
        offset += chunk.byteLength
      }
      throwIfAborted(controller.signal)
      await request(`/api/webssh/sessions/${sessionId}/sftp/uploads/${transferId}/complete`, {
        method: 'POST',
        signal: controller.signal,
      })
      committed = true
      if (controller.signal.aborted || contextKeyRef.current !== contextKey) return
      const after = await request<{ entry: WebsshSftpEntry }>(`/api/webssh/sessions/${sessionId}/sftp/stat`, {
        method: 'POST',
        body: { path: target.path },
        signal: controller.signal,
      }).catch(() => null)
      if (controller.signal.aborted || contextKeyRef.current !== contextKey) return
      setBaseMtime(after?.entry.mtime ?? latest.entry.mtime)
      setOriginal(savedText)
      useUi.getState().toast({ title: t('webssh.editor.saved', { name: target.name }), tone: 'success' })
      onSaved()
      onClose()
    } catch (caught) {
      if (!committed && transferId) {
        await request(`/api/webssh/sessions/${sessionId}/sftp/uploads/${transferId}`, { method: 'DELETE' }).catch((cleanupError: unknown) => {
          console.warn('[inkstone] Could not cancel staged editor upload:', cleanupError)
        })
      }
      if (controller.signal.aborted || contextKeyRef.current !== contextKey) return
      setError({ kind: 'write', message: errorText(caught) })
    } finally {
      if (saveControllerRef.current === controller) saveControllerRef.current = null
      if (contextKeyRef.current === contextKey) setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => void close()}
      title={t('webssh.editor.title')}
      description={t('webssh.editor.description')}
      width={760}
      dismissible={!saving}
      footer={
        <>
          <Button onClick={() => void close()}>{t('webssh.actions.close')}</Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={!dirty || loading || saving}
            onClick={() => void save()}
          >
            {t('webssh.editor.save')}
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          <span className="min-w-0 truncate font-mono text-[var(--text-primary)]">{entry?.path}</span>
          <span>{t('webssh.editor.encoding')}</span>
          {text && <span>{t('webssh.editor.lines', { count: lines })}</span>}
          {text && <span>{t('webssh.editor.bytes', { size: formatBytes(bytes) })}</span>}
          {dirty && <span className="text-[var(--warning)]">{t('webssh.editor.modified')}</span>}
        </div>

        {error && (
          <div className="space-y-2">
            <p role="alert" className="text-[length:var(--text-12-5)] text-[var(--danger)]">{error.message}</p>
            {error.kind === 'read' && (
              <Button size="sm" onClick={() => setReloadToken((value) => value + 1)}>{t('webssh.actions.retry')}</Button>
            )}
          </div>
        )}
        {loading ? (
          <div className="flex items-center gap-2 py-6 text-[length:var(--text-12-5)] text-[var(--text-tertiary)]">
            <Spinner size={14} />
            {t('webssh.editor.loading', { name: entry?.name ?? '' })}
          </div>
        ) : error?.kind !== 'read' ? (
          <SftpCodeEditor
            value={text}
            onChange={setText}
            language={language}
            ariaLabel={t('webssh.editor.title')}
          />
        ) : null}
      </div>
    </Modal>
  )
}
