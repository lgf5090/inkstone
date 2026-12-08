import { useEffect, useRef, useState } from 'react'
import { FileCode2, Loader2, Upload } from 'lucide-react'
import type {
  D1DatabaseInfo,
  D1DatabasePage,
  D1RestoreResult,
  D1SqlExportResult,
  D1SqlImportResult,
  D1TimeTravelInfo,
  DatabaseConnectionView,
  TursoPlatformAccessInput,
  TursoPlatformCreateResult,
  TursoPlatformDatabase,
  TursoPlatformOverview,
  TursoPlatformToken,
} from '@shared/development/database/types'
import {
  D1_NATIVE_IMPORT_MAX_BYTES,
  D1_PLATFORM_CAPABILITIES,
  TURSO_PLATFORM_CAPABILITIES,
} from '@shared/development/database/types'
import { Button } from '../../../components/primitives'
import { Field, Input, Segmented } from '../../../components/form'
import { confirm, Modal } from '../../../components/overlay'
import { SelectMenu } from '../../../components/select-menu'
import { t } from '../../../lib/i18n'
import {
  createConnection,
  createD1Database,
  createTursoDatabase,
  createTursoDatabaseToken,
  createTursoPlatformToken,
  deleteD1Database,
  deleteTursoDatabase,
  describeError,
  exportD1Sql,
  getD1TimeTravelInfo,
  importD1Sql,
  listD1DatabasePage,
  listD1Databases,
  listTursoPlatformTokens,
  restoreD1TimeTravel,
  revokeTursoPlatformToken,
  saveTursoPlatformCredentials,
  testConnection,
  updateConnection,
  updateTursoConnectionCredentials,
  getTursoPlatformOverview,
} from './api'
import {
  isLocalSqliteFileName,
  MAX_LOCAL_SQLITE_FILE_BYTES,
  validateLocalSqliteHeader,
  type LocalSqliteRecent,
} from './drivers'
import { databaseCapabilitySummary } from './capability-text'
import { recordConnectionHealth } from './connection-metadata'

type ConnectionType = 'd1' | 'turso' | 'sqlite'

interface ConnectionDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  editing: DatabaseConnectionView | null
  onSaved: (connection: DatabaseConnectionView) => void
  onLocalFile: (file: File, handle?: FileSystemFileHandle) => void
  onError: (message: string) => void
  recentLocalFiles?: LocalSqliteRecent[]
  onOpenRecentLocal?: (id: string) => void
}

export function ConnectionDialog({
  open,
  onOpenChange,
  editing,
  onSaved,
  onLocalFile,
  onError,
  recentLocalFiles = [],
  onOpenRecentLocal,
}: ConnectionDialogProps) {
  const [type, setType] = useState<ConnectionType>('d1')
  const [name, setName] = useState('')
  const [d1AccountId, setD1AccountId] = useState('')
  const [d1Token, setD1Token] = useState('')
  const [databases, setDatabases] = useState<D1DatabaseInfo[]>([])
  const [d1DatabaseId, setD1DatabaseId] = useState('')
  const [d1Loading, setD1Loading] = useState(false)
  const [d1PlatformOpen, setD1PlatformOpen] = useState(false)
  const [d1DatabasePage, setD1DatabasePage] = useState<D1DatabasePage | null>(null)
  const [d1PlatformLoading, setD1PlatformLoading] = useState(false)
  const [d1PlatformError, setD1PlatformError] = useState<string | null>(null)
  const [newD1DatabaseName, setNewD1DatabaseName] = useState('')
  const [timeTravelInfo, setTimeTravelInfo] = useState<D1TimeTravelInfo | null>(null)
  const [timeTravelTimestamp, setTimeTravelTimestamp] = useState('')
  const [d1Bookmark, setD1Bookmark] = useState('')
  const [restoreResult, setRestoreResult] = useState<D1RestoreResult | null>(null)
  const [nativeExport, setNativeExport] = useState<D1SqlExportResult | null>(null)
  const [nativeImportFile, setNativeImportFile] = useState<File | null>(null)
  const [nativeImportResult, setNativeImportResult] = useState<D1SqlImportResult | null>(null)
  const [d1TransferBusy, setD1TransferBusy] = useState<'export' | 'import' | null>(null)
  const platformAbort = useRef<AbortController | null>(null)
  const platformRequestId = useRef(0)
  const transferAbort = useRef<AbortController | null>(null)
  const importFileInput = useRef<HTMLInputElement>(null)
  const [tursoUrl, setTursoUrl] = useState('')
  const [tursoToken, setTursoToken] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [fileHandle, setFileHandle] = useState<FileSystemFileHandle | undefined>()
  const [validatingFile, setValidatingFile] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const fileValidationSeq = useRef(0)
  const [submitting, setSubmitting] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)
  const databaseRequestSeq = useRef(0)
  const testRequestSeq = useRef(0)
  const formRevision = useRef(0)
  const isEdit = Boolean(editing)
  const sameSavedD1Account = Boolean(editing && editing.type === 'd1' && d1AccountId.trim() === editing.d1AccountId.trim())
  const savedD1Connection = sameSavedD1Account && !d1Token.trim() ? editing : null
  const canManageD1 = type === 'd1' && Boolean(d1AccountId.trim() && (d1Token.trim() || savedD1Connection))

  useEffect(() => {
    formRevision.current += 1
    databaseRequestSeq.current += 1
    testRequestSeq.current += 1
    setD1Loading(false)
    setTesting(false)
    fileValidationSeq.current += 1
    setValidatingFile(false)
    if (!open) return
    setType((editing?.type as ConnectionType | undefined) ?? 'd1')
    setName(editing?.name ?? '')
    setD1AccountId(editing?.d1AccountId ?? '')
    setD1Token('')
    setDatabases([])
    setD1DatabaseId(editing?.d1DatabaseId ?? '')
    setTursoUrl(editing?.tursoUrl ?? '')
    setTursoToken('')
    setFile(null)
    setFileHandle(undefined)
    setTestResult(null)
    platformAbort.current?.abort()
    transferAbort.current?.abort()
    platformRequestId.current += 1
    setD1PlatformOpen(false)
    setD1DatabasePage(null)
    setD1PlatformError(null)
    setNewD1DatabaseName('')
    setTimeTravelInfo(null)
    setTimeTravelTimestamp('')
    setD1Bookmark('')
    setRestoreResult(null)
    setNativeExport(null)
    setNativeImportFile(null)
    setNativeImportResult(null)
    setD1TransferBusy(null)
  }, [open, editing])

  useEffect(() => {
    setTestResult(null)
  }, [d1AccountId, d1DatabaseId, d1Token, tursoUrl, tursoToken, type])

  useEffect(() => () => {
    formRevision.current += 1
    databaseRequestSeq.current += 1
    testRequestSeq.current += 1
    platformRequestId.current += 1
    platformAbort.current?.abort()
    transferAbort.current?.abort()
  }, [])

  const invalidateRequests = () => {
    formRevision.current += 1
    databaseRequestSeq.current += 1
    testRequestSeq.current += 1
    setD1Loading(false)
    setTesting(false)
    setTestResult(null)
    platformRequestId.current += 1
    platformAbort.current?.abort()
    transferAbort.current?.abort()
    setD1PlatformLoading(false)
    setD1TransferBusy(null)
    setD1DatabasePage(null)
    setTimeTravelInfo(null)
    setRestoreResult(null)
    setNativeExport(null)
    setNativeImportResult(null)
  }

  const loadDatabases = async () => {
    const sameSavedAccount = Boolean(editing) && d1AccountId.trim() === editing?.d1AccountId.trim()
    const useSavedSecret = sameSavedAccount && !d1Token.trim()
    if (!useSavedSecret && (!d1AccountId.trim() || !d1Token.trim())) {
      onError(t('development.database.conn.account_token_required'))
      return
    }
    const revision = formRevision.current
    const request = ++databaseRequestSeq.current
    setD1Loading(true)
    try {
      const list = await listD1Databases(
        editing && useSavedSecret
          ? { connectionId: editing.id }
          : { accountId: d1AccountId.trim(), apiToken: d1Token.trim() },
      )
      if (request !== databaseRequestSeq.current || revision !== formRevision.current) return
      setDatabases(list)
      if (list.length > 0 && !list.some((database) => database.uuid === d1DatabaseId)) {
        setD1DatabaseId(list[0]!.uuid)
      }
      if (list.length === 0) onError(t('development.database.conn.no_databases'))
    } catch (error) {
      if (request !== databaseRequestSeq.current || revision !== formRevision.current) return
      onError(describeError(error))
    } finally {
      if (request === databaseRequestSeq.current && revision === formRevision.current) setD1Loading(false)
    }
  }

  const loadD1Platform = async (page: number, includeTimeTravel = false) => {
    if (!canManageD1) {
      onError(t('development.database.conn.account_token_required'))
      return null
    }
    platformAbort.current?.abort()
    const controller = new AbortController()
    platformAbort.current = controller
    const request = ++platformRequestId.current
    setD1PlatformLoading(true)
    setD1PlatformError(null)
    try {
      const credentials = savedD1Connection
        ? { connectionId: savedD1Connection.id }
        : { accountId: d1AccountId.trim(), apiToken: d1Token.trim() }
      const result = await listD1DatabasePage({ ...credentials, page, perPage: 20 })
      if (request !== platformRequestId.current || controller.signal.aborted) return null
      setD1DatabasePage(result)
      setDatabases((current) => {
        const selected = current.find((database) => database.uuid === d1DatabaseId)
          ?? (editing?.d1DatabaseId === d1DatabaseId
            ? { uuid: editing.d1DatabaseId, name: editing.d1DatabaseName || editing.d1DatabaseId }
            : undefined)
        if (selected && !result.databases.some((database) => database.uuid === selected.uuid)) {
          return [selected, ...result.databases]
        }
        return result.databases
      })
      if (!d1DatabaseId && result.databases.length > 0) {
        setD1DatabaseId(result.databases[0]!.uuid)
      }
      if (includeTimeTravel && savedD1Connection) {
        const info = await getD1TimeTravelInfo(savedD1Connection.id, timeTravelTimestamp.trim() || undefined)
        if (request !== platformRequestId.current || controller.signal.aborted) return null
        setTimeTravelInfo(info)
        if (info.bookmark) setD1Bookmark(info.bookmark)
      }
      return result
    } catch (error) {
      if (request !== platformRequestId.current || controller.signal.aborted) return null
      const message = describeError(error)
      setD1PlatformError(message)
      onError(message)
      return null
    } finally {
      if (request === platformRequestId.current && !controller.signal.aborted) setD1PlatformLoading(false)
    }
  }

  const openD1Platform = () => {
    setD1PlatformOpen(true)
    void loadD1Platform(1, true)
  }

  const closeD1Platform = () => {
    platformRequestId.current += 1
    platformAbort.current?.abort()
    setD1PlatformLoading(false)
    setD1PlatformOpen(false)
  }

  const createD1 = async () => {
    const name = newD1DatabaseName.trim()
    if (!name) {
      onError(t('development.database.conn.name_required'))
      return
    }
    setD1PlatformLoading(true)
    setD1PlatformError(null)
    try {
      const created = savedD1Connection
        ? await createD1Database(savedD1Connection.id, name)
        : await createD1Database('', name, { accountId: d1AccountId.trim(), apiToken: d1Token.trim() })
      setNewD1DatabaseName('')
      setD1DatabaseId(created.uuid)
      setDatabases((current) => [created, ...current.filter((database) => database.uuid !== created.uuid)])
      await loadD1Platform(1)
    } catch (error) {
      const message = describeError(error)
      setD1PlatformError(message)
      onError(message)
    } finally {
      setD1PlatformLoading(false)
    }
  }

  const deleteD1 = async (database: D1DatabaseInfo) => {
    if (!savedD1Connection) {
      onError(t('development.database.platform.d1.delete_saved_only'))
      return
    }
    const approved = await confirm({
      title: t('development.database.platform.d1.delete_title', { name: database.name }),
      description: t('development.database.platform.d1.delete_description'),
      confirmLabel: t('common.delete'),
      tone: 'danger',
    })
    if (!approved) return
    setD1PlatformLoading(true)
    setD1PlatformError(null)
    try {
      await deleteD1Database(savedD1Connection.id, database.uuid)
      const deletedSelected = d1DatabaseId === database.uuid
      const page = await loadD1Platform(d1DatabasePage?.pagination.page ?? 1)
      if (deletedSelected) {
        setDatabases(page?.databases ?? [])
        setD1DatabaseId(page?.databases[0]?.uuid ?? '')
      }
    } catch (error) {
      const message = describeError(error)
      setD1PlatformError(message)
      onError(message)
    } finally {
      setD1PlatformLoading(false)
    }
  }

  const restoreD1 = async () => {
    if (!savedD1Connection) {
      onError(t('development.database.platform.d1.restore_saved_only'))
      return
    }
    const bookmark = d1Bookmark.trim()
    if (!bookmark) {
      onError(t('development.database.platform.d1.restore_bookmark_required'))
      return
    }
    const approved = await confirm({
      title: t('development.database.platform.d1.restore_title', { name: savedD1Connection.d1DatabaseName || savedD1Connection.name }),
      description: t('development.database.platform.d1.restore_description'),
      confirmLabel: t('development.database.platform.d1.restore_confirm'),
      tone: 'danger',
    })
    if (!approved) return
    setD1PlatformLoading(true)
    setD1PlatformError(null)
    try {
      const result = await restoreD1TimeTravel(savedD1Connection.id, bookmark)
      setRestoreResult(result)
      setTimeTravelInfo((current) => current ? { ...current, bookmark: result.bookmark } : current)
      setD1Bookmark(result.bookmark)
    } catch (error) {
      const message = describeError(error)
      setD1PlatformError(message)
      onError(message)
    } finally {
      setD1PlatformLoading(false)
    }
  }

  const exportNativeD1 = async () => {
    if (!savedD1Connection) {
      onError(t('development.database.platform.d1.export_saved_only'))
      return
    }
    const controller = new AbortController()
    transferAbort.current = controller
    setD1TransferBusy('export')
    setD1PlatformError(null)
    setNativeExport(null)
    try {
      const result = await exportD1Sql(savedD1Connection.id, controller.signal)
      if (!controller.signal.aborted) setNativeExport(result)
    } catch (error) {
      if (controller.signal.aborted) return
      const message = describeError(error)
      setD1PlatformError(message)
      onError(message)
    } finally {
      if (transferAbort.current === controller) {
        transferAbort.current = null
        setD1TransferBusy(null)
      }
    }
  }

  const chooseNativeImport = (next: File | null) => {
    if (!next) {
      setNativeImportFile(null)
      return
    }
    if (!next.name.toLowerCase().endsWith('.sql') && next.type !== 'text/plain') {
      onError(t('development.database.platform.d1.import_file_required'))
      return
    }
    if (next.size > D1_NATIVE_IMPORT_MAX_BYTES) {
      onError(t('development.database.platform.d1.import_too_large', { max: D1_NATIVE_IMPORT_MAX_BYTES }))
      return
    }
    setNativeImportFile(next)
    setNativeImportResult(null)
  }

  const importNativeD1 = async () => {
    if (!savedD1Connection) {
      onError(t('development.database.platform.d1.import_saved_only'))
      return
    }
    if (!nativeImportFile) {
      onError(t('development.database.platform.d1.import_file_required'))
      return
    }
    const approved = await confirm({
      title: t('development.database.platform.d1.import_title', {
        file: nativeImportFile.name,
        name: savedD1Connection.d1DatabaseName || savedD1Connection.name,
      }),
      description: t('development.database.platform.d1.import_description'),
      confirmLabel: t('development.database.platform.d1.import_confirm'),
      tone: 'danger',
    })
    if (!approved) return
    const controller = new AbortController()
    transferAbort.current = controller
    setD1TransferBusy('import')
    setD1PlatformError(null)
    try {
      const sql = await nativeImportFile.text()
      const result = await importD1Sql(savedD1Connection.id, sql, controller.signal)
      if (!controller.signal.aborted) setNativeImportResult(result)
    } catch (error) {
      if (controller.signal.aborted) return
      const message = describeError(error)
      setD1PlatformError(message)
      onError(message)
    } finally {
      if (transferAbort.current === controller) {
        transferAbort.current = null
        setD1TransferBusy(null)
      }
    }
  }

  const submit = async () => {
    if (type === 'sqlite') {
      if (!file) {
        onError(t('development.database.conn.file_required'))
        return
      }
      onLocalFile(file, fileHandle)
      onOpenChange(false)
      return
    }
    if (!name.trim()) {
      onError(t('development.database.conn.name_required'))
      return
    }
    setSubmitting(true)
    try {
      if (type === 'd1') {
        const database = databases.find((entry) => entry.uuid === d1DatabaseId)
        if (!isEdit && !d1Token.trim()) {
          onError(t('development.database.conn.token_required'))
          return
        }
        const payload = {
          name: name.trim(),
          d1AccountId: d1AccountId.trim(),
          d1DatabaseId,
          d1DatabaseName: database?.name ?? editing?.d1DatabaseName ?? '',
        }
        const saved = editing
          ? await updateConnection(editing.id, {
              ...payload,
              ...(d1Token.trim() ? { secret: d1Token.trim() } : {}),
            })
          : await createConnection({ ...payload, type: 'd1', secret: d1Token.trim() })
        onSaved(saved)
      } else {
        if (!tursoUrl.trim()) {
          onError(t('development.database.conn.url_required'))
          return
        }
        if ((!isEdit || urlChanged) && !tursoToken.trim()) {
          onError(t('development.database.conn.token_required'))
          return
        }
        const saved = editing
          ? tursoToken.trim()
            ? await updateTursoConnectionCredentials(editing.id, {
                name: name.trim(),
                tursoUrl: tursoUrl.trim(),
                databaseToken: tursoToken.trim(),
              })
            : await updateConnection(editing.id, {
                name: name.trim(),
                tursoUrl: tursoUrl.trim(),
              })
          : await createConnection({
              type: 'turso',
              name: name.trim(),
              tursoUrl: tursoUrl.trim(),
              secret: tursoToken.trim(),
            })
        onSaved(saved)
      }
      onOpenChange(false)
    } catch (error) {
      onError(describeError(error))
    } finally {
      setSubmitting(false)
    }
  }

  const runTest = async () => {
    const revision = formRevision.current
    const request = ++testRequestSeq.current
    setTesting(true)
    setTestResult(null)
    try {
      const result = type === 'd1'
        ? await testConnection({
            type: 'd1',
            ...(editing ? { connectionId: editing.id } : {}),
            d1AccountId: d1AccountId.trim(),
            d1DatabaseId,
            ...(d1Token.trim() ? { secret: d1Token.trim() } : {}),
          })
        : await testConnection({
            type: 'turso',
            ...(editing ? { connectionId: editing.id } : {}),
            tursoUrl: tursoUrl.trim(),
            ...(tursoToken.trim() ? { secret: tursoToken.trim() } : {}),
          })
      if (request !== testRequestSeq.current || revision !== formRevision.current) return
      if (editing) recordConnectionHealth(editing.id, { ok: true, latencyMs: result.latencyMs })
      setTestResult({ ok: true, text: t('development.database.conn.test_ok', { ms: result.latencyMs }) })
    } catch (error) {
      if (request !== testRequestSeq.current || revision !== formRevision.current) return
      if (editing) recordConnectionHealth(editing.id, { ok: false, latencyMs: null })
      setTestResult({ ok: false, text: t('development.database.conn.test_failed', { message: describeError(error) }) })
    } finally {
      if (request === testRequestSeq.current && revision === formRevision.current) setTesting(false)
    }
  }

  const chooseFile = async (next: File | null, handle?: FileSystemFileHandle) => {
    const request = ++fileValidationSeq.current
    setFile(null)
    setFileHandle(undefined)
    if (!next) return
    if (!isLocalSqliteFileName(next.name)) {
      onError(t('development.database.conn.file_type_invalid'))
      return
    }
    if (next.size > MAX_LOCAL_SQLITE_FILE_BYTES) {
      onError(t('development.database.conn.file_too_large'))
      return
    }
    setValidatingFile(true)
    try {
      await validateLocalSqliteHeader(next)
      if (request !== fileValidationSeq.current) return
      setFile(next)
      setFileHandle(handle)
    } catch (error) {
      if (request === fileValidationSeq.current) onError(error instanceof Error ? error.message : String(error))
    } finally {
      if (request === fileValidationSeq.current) setValidatingFile(false)
    }
  }

  const openFilePicker = async () => {
    const picker = (window as Window & {
      showOpenFilePicker?: (options: {
        multiple: false
        types: Array<{ description: string; accept: Record<string, string[]> }>
      }) => Promise<FileSystemFileHandle>
    }).showOpenFilePicker
    if (!picker) {
      fileInput.current?.click()
      return
    }
    try {
      const handle = await picker.call(window, {
        multiple: false,
        types: [{ description: t('development.database.conn.local_file_description'), accept: { 'application/x-sqlite3': ['.db', '.sqlite', '.sqlite3', '.db3'] } }],
      })
      await chooseFile(await handle.getFile(), handle)
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      onError(t('development.database.conn.picker_failed', { message: error instanceof Error ? error.message : String(error) }))
      fileInput.current?.click()
    }
  }

  const databaseOptions = databases.length > 0
    ? databases.map((database) => ({ value: database.uuid, label: database.name }))
    : editing?.d1DatabaseId && d1DatabaseId === editing.d1DatabaseId
      ? [{ value: editing.d1DatabaseId, label: editing.d1DatabaseName || editing.d1DatabaseId }]
      : []
  const accountChanged = Boolean(editing) && d1AccountId.trim() !== editing?.d1AccountId.trim()
  const urlChanged = Boolean(editing) && tursoUrl.trim() !== editing?.tursoUrl.trim()
  const canSubmit = (type === 'sqlite' || Boolean(name.trim())) && (type === 'sqlite'
    ? Boolean(file) && !validatingFile
    : type === 'd1'
      ? Boolean(d1AccountId.trim() && d1DatabaseId && (!isEdit || !accountChanged || d1Token.trim()))
      : Boolean(tursoUrl.trim() && ((isEdit && !urlChanged) || tursoToken.trim())))

  return (
    <Modal
      open={open}
      onClose={() => onOpenChange(false)}
      title={isEdit ? t('development.database.conn.edit_title') : t('development.database.conn.new_title')}
      description={t('development.database.conn.description')}
      width={d1PlatformOpen ? 720 : 520}
      footer={
        <>
          {type !== 'sqlite' && (
            <Button variant="secondary" size="sm" onClick={() => void runTest()} disabled={!canSubmit || submitting || testing}>
              {testing && <Loader2 size={14} className="animate-spin" />}
              {t('development.database.conn.test')}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {t('development.database.conn.cancel')}
          </Button>
          <Button size="sm" onClick={() => void submit()} disabled={!canSubmit || submitting}>
            {submitting && <Loader2 size={14} className="animate-spin" />}
            {isEdit ? t('development.database.conn.save') : t('development.database.conn.connect')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Segmented
          value={type}
          onChange={(next) => {
            if (isEdit) return
            invalidateRequests()
            setType(next)
          }}
          label={t('development.database.conn.type')}
          options={[
            { value: 'd1', label: t('development.database.conn.type_d1') },
            { value: 'turso', label: t('development.database.conn.type_turso') },
            { value: 'sqlite', label: t('development.database.conn.type_sqlite') },
          ]}
          disabled={isEdit}
        />
        <p
          data-capability-summary={type}
          className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2 py-1.5 text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]"
        >
          {databaseCapabilitySummary(type)}
        </p>

        {type !== 'sqlite' && (
          <Field label={t('development.database.conn.name')} required>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('development.database.conn.name_placeholder')}
              autoFocus
            />
          </Field>
        )}

        {type === 'd1' && (
          <>
            <Field label={t('development.database.conn.account_id')} hint={t('development.database.conn.account_hint')} required>
              <Input
                value={d1AccountId}
                onChange={(event) => {
                  const next = event.target.value
                  invalidateRequests()
                  setD1AccountId(next)
                  if (editing && next.trim() !== editing.d1AccountId.trim()) {
                    setDatabases([])
                    setD1DatabaseId('')
                  }
                }}
                placeholder={t('development.database.conn.account_placeholder')}
                spellCheck={false}
              />
            </Field>
            <Field
              label={t('development.database.conn.api_token')}
              hint={accountChanged
                ? t('development.database.conn.token_account_changed')
                : isEdit ? t('development.database.conn.token_keep') : t('development.database.conn.token_hint')}
              required={!isEdit}
            >
              <Input
                type="password"
                value={d1Token}
                onChange={(event) => {
                  invalidateRequests()
                  setD1Token(event.target.value)
                }}
                placeholder={isEdit ? t('development.database.conn.token_keep_placeholder') : ''}
                spellCheck={false}
              />
            </Field>
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <Field label={t('development.database.conn.d1_database')}>
                  <SelectMenu
                    label={t('development.database.conn.d1_database')}
                    value={d1DatabaseId}
                    options={databaseOptions}
                    onChange={(value) => {
                      invalidateRequests()
                      setD1DatabaseId(value)
                    }}
                    placeholder={t('development.database.conn.select_database')}
                    disabled={d1Loading || databaseOptions.length === 0}
                  />
                </Field>
              </div>
              <Button variant="secondary" size="sm" onClick={() => void loadDatabases()} disabled={d1Loading}>
                {d1Loading ? <Loader2 size={14} className="animate-spin" /> : null}
                {t('development.database.conn.load_databases')}
              </Button>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start"
              onClick={openD1Platform}
              disabled={!canManageD1 || d1PlatformLoading}
            >
              {t('development.database.platform.d1.title')}
            </Button>
            {d1PlatformOpen && (
              <section
                aria-label={t('development.database.platform.d1.title')}
                className="space-y-3 rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-inset)] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('development.database.platform.d1.title')}</h3>
                  <Button variant="ghost" size="sm" onClick={closeD1Platform}>{t('common.close')}</Button>
                </div>
                <ul aria-label={t('development.database.platform.d1.capabilities_label')} className="space-y-1 text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
                  {D1_PLATFORM_CAPABILITIES.listDatabases && <li>{t('development.database.platform.d1.list_capability')}</li>}
                  {D1_PLATFORM_CAPABILITIES.createDatabase && <li>{t('development.database.platform.d1.create_capability')}</li>}
                  {D1_PLATFORM_CAPABILITIES.deleteDatabase && <li>{t('development.database.platform.d1.delete_capability')}</li>}
                  {!D1_PLATFORM_CAPABILITIES.renameDatabase && (
                    <li className="text-[var(--warning)]">
                      {t('development.database.platform.d1.rename_unavailable', { reason: t('development.database.platform.d1.rename_reason') })}
                    </li>
                  )}
                  {D1_PLATFORM_CAPABILITIES.nativeSqlExport && D1_PLATFORM_CAPABILITIES.nativeSqlImport && (
                    <li>{t('development.database.platform.d1.native_transfer')}</li>
                  )}
                </ul>
                {d1PlatformError && (
                  <p role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] text-[var(--danger)]">
                    {d1PlatformError}
                  </p>
                )}
                {D1_PLATFORM_CAPABILITIES.listDatabases && (
                  <div className="space-y-2">
                    <div className="flex items-end gap-2">
                      <div className="min-w-0 flex-1">
                        <Field label={t('development.database.platform.d1.new_name')}>
                          <Input
                            aria-label={t('development.database.platform.d1.new_name')}
                            value={newD1DatabaseName}
                            onChange={(event) => setNewD1DatabaseName(event.target.value)}
                            placeholder={t('development.database.platform.d1.new_name_placeholder')}
                            spellCheck={false}
                          />
                        </Field>
                      </div>
                      {D1_PLATFORM_CAPABILITIES.createDatabase && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void createD1()}
                          disabled={d1PlatformLoading || !newD1DatabaseName.trim()}
                        >
                          {t('development.database.platform.d1.create_action')}
                        </Button>
                      )}
                    </div>
                    {d1PlatformLoading && !d1DatabasePage ? (
                      <p role="status" className="flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                        <Loader2 size={13} className="animate-spin" />{t('common.loading')}
                      </p>
                    ) : d1DatabasePage && d1DatabasePage.databases.length > 0 ? (
                      <ul aria-label={t('development.database.platform.d1.databases_label')} className="space-y-1">
                        {d1DatabasePage.databases.map((database) => (
                          <li key={database.uuid} className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2 py-1.5">
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{database.name}</span>
                              <span className="block truncate font-mono text-[length:var(--text-10)] text-[var(--text-tertiary)]">{database.uuid}</span>
                            </span>
                            {D1_PLATFORM_CAPABILITIES.deleteDatabase && savedD1Connection && (
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={t('development.database.platform.d1.delete_named', { name: database.name })}
                                className="text-[var(--danger)]"
                                onClick={() => void deleteD1(database)}
                                disabled={d1PlatformLoading}
                              >
                                {t('common.delete')}
                              </Button>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.conn.no_databases')}</p>
                    )}
                    {d1DatabasePage && (
                      <div className="flex items-center justify-between gap-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t('development.database.platform.d1.previous_page')}
                          onClick={() => void loadD1Platform(d1DatabasePage.pagination.page - 1)}
                          disabled={d1PlatformLoading || d1DatabasePage.pagination.page <= 1}
                        >
                          ‹
                        </Button>
                        <span>
                          {d1DatabasePage.pagination.page}
                          {d1DatabasePage.pagination.totalPages ? ` / ${d1DatabasePage.pagination.totalPages}` : ''}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t('development.database.platform.d1.next_page')}
                          onClick={() => void loadD1Platform(d1DatabasePage.pagination.page + 1)}
                          disabled={d1PlatformLoading || Boolean(
                            d1DatabasePage.pagination.totalPages
                            && d1DatabasePage.pagination.page >= d1DatabasePage.pagination.totalPages
                          )}
                        >
                          ›
                        </Button>
                      </div>
                    )}
                    {!savedD1Connection && (
                      <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.d1.save_to_manage')}</p>
                    )}
                  </div>
                )}
                {D1_PLATFORM_CAPABILITIES.timeTravel && (
                  <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                    <h4 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('development.database.platform.d1.time_travel')}</h4>
                    {!savedD1Connection ? (
                      <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.d1.save_to_time_travel')}</p>
                    ) : (
                      <>
                        <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
                          {t('development.database.platform.d1.retention')}
                        </p>
                        <Field label={t('development.database.platform.d1.timestamp')}>
                          <Input
                            aria-label={t('development.database.platform.d1.timestamp')}
                            value={timeTravelTimestamp}
                            onChange={(event) => setTimeTravelTimestamp(event.target.value)}
                            placeholder={t('development.database.platform.d1.timestamp_placeholder')}
                            spellCheck={false}
                          />
                        </Field>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void loadD1Platform(d1DatabasePage?.pagination.page ?? 1, true)}
                          disabled={d1PlatformLoading}
                        >
                          {t('development.database.platform.d1.refresh_bookmark')}
                        </Button>
                        {timeTravelInfo && !timeTravelInfo.supported && (
                          <p role="status" className="rounded-[var(--r-md)] border border-[var(--warning)]/30 bg-[var(--warning-soft)] p-2 text-[length:var(--text-11)] text-[var(--warning)]">
                            {timeTravelInfo.reason}
                          </p>
                        )}
                        {timeTravelInfo?.supported && (
                          <>
                            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.d1.storage_backend', { backend: timeTravelInfo.databaseVersion || 'production-compatible' })}</p>
                            <Field label={t('development.database.platform.d1.bookmark')}>
                              <Input
                                aria-label={t('development.database.platform.d1.bookmark')}
                                value={d1Bookmark}
                                onChange={(event) => setD1Bookmark(event.target.value)}
                                spellCheck={false}
                              />
                            </Field>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void restoreD1()}
                              disabled={d1PlatformLoading || !d1Bookmark.trim()}
                            >
                              {t('development.database.platform.d1.restore_bookmark')}
                            </Button>
                          </>
                        )}
                        {restoreResult && (
                          <p role="status" className="rounded-[var(--r-md)] border border-[var(--success)]/30 bg-[var(--success-soft)] p-2 text-[length:var(--text-11)] text-[var(--success)]">
                            {t('development.database.platform.d1.restored', {
                              bookmark: restoreResult.bookmark,
                              previous: restoreResult.previousBookmark || t('development.database.platform.d1.not_returned'),
                            })}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                )}
                {(D1_PLATFORM_CAPABILITIES.nativeSqlExport || D1_PLATFORM_CAPABILITIES.nativeSqlImport) && (
                  <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                    <h4 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('development.database.platform.d1.native_title')}</h4>
                    <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
                      {t('development.database.platform.d1.native_description', { max: D1_NATIVE_IMPORT_MAX_BYTES })}
                    </p>
                    {!savedD1Connection ? (
                      <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.d1.save_to_transfer')}</p>
                    ) : (
                      <>
                        {D1_PLATFORM_CAPABILITIES.nativeSqlExport && (
                          <div className="space-y-2">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void exportNativeD1()}
                              disabled={d1TransferBusy !== null}
                            >
                              {d1TransferBusy === 'export' && <Loader2 size={13} className="animate-spin" />}
                              {t('development.database.platform.d1.export_native')}
                            </Button>
                            {nativeExport && (
                              <a
                                href={nativeExport.signedUrl}
                                download={nativeExport.filename}
                                className="inline-flex min-h-9 items-center rounded-[var(--r-md)] border border-[var(--border-default)] px-3 text-[length:var(--text-12)] text-[var(--accent)] underline"
                              >
                                {t('development.database.platform.d1.download_named', { name: nativeExport.filename })}
                              </a>
                            )}
                          </div>
                        )}
                        {D1_PLATFORM_CAPABILITIES.nativeSqlImport && (
                          <div className="space-y-2">
                            <input
                              ref={importFileInput}
                              type="file"
                              className="hidden"
                              accept=".sql,text/plain"
                              onChange={(event) => {
                                chooseNativeImport(event.target.files?.[0] ?? null)
                                event.target.value = ''
                              }}
                            />
                            <Button variant="ghost" size="sm" onClick={() => importFileInput.current?.click()} disabled={d1TransferBusy !== null}>
                              {nativeImportFile?.name || t('development.database.import.choose_file')}
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void importNativeD1()}
                              disabled={d1TransferBusy !== null || !nativeImportFile}
                            >
                              {d1TransferBusy === 'import' && <Loader2 size={13} className="animate-spin" />}
                              {t('development.database.platform.d1.import_native')}
                            </Button>
                            {nativeImportResult && (
                              <p role="status" className="text-[length:var(--text-11)] text-[var(--success)]">
                                {t('development.database.platform.d1.imported', {
                                  count: nativeImportResult.numQueries ?? 0,
                                  bookmark: nativeImportResult.finalBookmark || t('development.database.platform.d1.not_returned'),
                                })}
                              </p>
                            )}
                          </div>
                        )}
                        {d1TransferBusy && (
                          <div className="space-y-1">
                            <Button variant="ghost" size="sm" onClick={() => transferAbort.current?.abort()}>
                              {t('common.cancel')}
                            </Button>
                            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                              {t('development.database.platform.d1.cancel_polling')}
                            </p>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {type === 'turso' && (
          <>
            <Field label={t('development.database.conn.turso_url')} required>
              <Input
                value={tursoUrl}
                onChange={(event) => {
                  invalidateRequests()
                  setTursoUrl(event.target.value)
                }}
                placeholder={t('development.database.conn.turso_url_placeholder')}
                spellCheck={false}
              />
            </Field>
            <Field
              label={t('development.database.conn.api_token')}
              hint={urlChanged
                ? t('development.database.conn.token_url_changed')
                : isEdit ? t('development.database.conn.token_keep') : t('development.database.conn.token_hint')}
              required={urlChanged || !isEdit}
            >
              <Input
                type="password"
                value={tursoToken}
                onChange={(event) => {
                  invalidateRequests()
                  setTursoToken(event.target.value)
                }}
                placeholder={isEdit && !urlChanged ? t('development.database.conn.token_keep_placeholder') : ''}
                spellCheck={false}
              />
            </Field>
            {TURSO_PLATFORM_CAPABILITIES.databaseManagement && (
              <TursoPlatformPanel
                key={editing?.id ?? 'new-turso'}
                editing={editing}
                onConnected={(saved) => {
                  onSaved(saved)
                  onOpenChange(false)
                }}
              />
            )}
          </>
        )}

        {type === 'sqlite' && (
          <div className="space-y-3">
            <Field label={t('development.database.conn.sqlite_file')}>
              <button
                type="button"
                onClick={() => void openFilePicker()}
                disabled={validatingFile}
                className="flex min-h-20 w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-[var(--r-md)] border border-dashed border-[var(--border-default)] px-3 py-3 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:cursor-wait"
              >
                {validatingFile ? <Loader2 size={18} className="animate-spin" /> : <Upload size={18} />}
                {file ? file.name : t('development.database.conn.choose_file')}
              </button>
              <input
                ref={fileInput}
                type="file"
                className="hidden"
                accept=".db,.sqlite,.sqlite3,.db3"
                onChange={(event) => {
                  void chooseFile(event.target.files?.[0] ?? null)
                  event.target.value = ''
                }}
              />
            </Field>
            {recentLocalFiles.length > 0 && onOpenRecentLocal && (
              <div>
                <p className="mb-1 px-1 text-[length:var(--text-11)] font-medium text-[var(--text-tertiary)]">
                  {t('development.database.app.local_file')}
                </p>
                <ul className="space-y-0.5">
                  {recentLocalFiles.map((recent) => (
                    <li key={recent.id}>
                      <button
                        type="button"
                        onClick={() => onOpenRecentLocal(recent.id)}
                        className="flex min-h-9 w-full items-center gap-2 rounded-[var(--r-md)] px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
                      >
                        <FileCode2 size={14} className="shrink-0 text-[var(--text-tertiary)]" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{recent.name}</span>
                          <span className="block truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                            {new Date(recent.updatedAt).toLocaleString()} · {recent.storage === 'opfs' ? 'OPFS' : 'File System Access'}
                          </span>
                        </span>
                        <span className="shrink-0 text-[length:var(--text-11)] text-[var(--accent)]">{t('common.open')}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        {type !== 'sqlite' && testResult && (
          <p
            role={testResult.ok ? 'status' : 'alert'}
            className={`rounded-[var(--r-md)] border p-2 text-[length:var(--text-11)] leading-relaxed ${
              testResult.ok
                ? 'border-[var(--success)]/30 bg-[var(--success-soft)] text-[var(--success)]'
                : 'border-[var(--danger)]/30 bg-[var(--danger-soft)] text-[var(--danger)]'
            }`}
          >
            {testResult.text}
          </p>
        )}
      </div>
    </Modal>
  )
}

type TursoOperation = 'create' | 'branch' | 'pitr'

function TursoPlatformPanel({
  editing,
  onConnected,
}: {
  editing: DatabaseConnectionView | null
  onConnected: (connection: DatabaseConnectionView) => void
}) {
  const [organization, setOrganization] = useState('')
  const [platformToken, setPlatformToken] = useState('')
  const [overview, setOverview] = useState<TursoPlatformOverview | null>(null)
  const [tokens, setTokens] = useState<TursoPlatformToken[]>([])
  const [operation, setOperation] = useState<TursoOperation>('create')
  const [sourceDatabaseName, setSourceDatabaseName] = useState('')
  const [databaseName, setDatabaseName] = useState('')
  const [group, setGroup] = useState('default')
  const [timestamp, setTimestamp] = useState('')
  const [tokenName, setTokenName] = useState('')
  const [tokenGroup, setTokenGroup] = useState('')
  const [tokenScopes, setTokenScopes] = useState('')
  const [created, setCreated] = useState<TursoPlatformCreateResult | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const requestSeq = useRef(0)
  const mounted = useRef(true)
  const capabilities = overview?.capabilities ?? TURSO_PLATFORM_CAPABILITIES
  const resolvedOrganization = organization.trim() || overview?.organization || ''

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      requestSeq.current += 1
    }
  }, [])

  const invalidate = () => {
    requestSeq.current += 1
    setBusy(null)
    setError(null)
    setOverview(null)
    setTokens([])
    setCreated(null)
    setStatus(null)
  }

  const access = (): TursoPlatformAccessInput => editing
    ? {
        connectionId: editing.id,
        ...(organization.trim() ? { organization: organization.trim() } : {}),
        ...(platformToken.trim() ? { platformToken: platformToken.trim() } : {}),
      }
    : { organization: organization.trim(), platformToken: platformToken.trim() }

  const run = async <T,>(
    key: string,
    action: (input: TursoPlatformAccessInput) => Promise<T>,
    apply: (value: T) => void,
  ) => {
    if (!editing && (!organization.trim() || !platformToken.trim())) {
      setError(t('development.database.platform.turso.org_token_required'))
      return
    }
    const request = ++requestSeq.current
    setBusy(key)
    setError(null)
    try {
      const value = await action(access())
      if (!mounted.current || request !== requestSeq.current) return
      apply(value)
    } catch (cause) {
      if (!mounted.current || request !== requestSeq.current) return
      setError(describeError(cause))
    } finally {
      if (mounted.current && request === requestSeq.current) setBusy(null)
    }
  }

  const loadOverview = () => {
    void run('overview', getTursoPlatformOverview, (value) => {
      setOverview(value)
      setCreated(null)
    })
  }

  const chooseOperation = (next: TursoOperation, source?: TursoPlatformDatabase) => {
    setOperation(next)
    setSourceDatabaseName(source?.name ?? '')
    setDatabaseName(source ? `${source.name}-${next === 'pitr' ? 'restored' : 'branch'}` : '')
    setGroup(source?.group || 'default')
    setTimestamp('')
    setCreated(null)
    setError(null)
    setStatus(null)
  }

  const createDatabase = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!databaseName.trim() || !group.trim()) {
      setError(t('development.database.platform.turso.create_fields_required'))
      return
    }
    if (operation !== 'create' && !sourceDatabaseName) {
      setError(t('development.database.platform.turso.source_required'))
      return
    }
    let isoTimestamp: string | undefined
    if (operation === 'pitr') {
      if (!timestamp || !Number.isFinite(Date.parse(timestamp)) || Date.parse(timestamp) > Date.now()) {
        setError(t('development.database.platform.turso.recovery_time_invalid'))
        return
      }
      isoTimestamp = new Date(timestamp).toISOString()
    }
    void run('create', (input) => createTursoDatabase({
      ...input,
      name: databaseName.trim(),
      group: group.trim(),
      ...(operation === 'create' ? {} : { sourceDatabaseName }),
      ...(isoTimestamp ? { timestamp: isoTimestamp } : {}),
    }), (value) => {
      setCreated(value)
      setOverview((current) => current ? {
        ...current,
        databases: [...current.databases.filter((entry) => entry.name !== value.database.name), value.database],
        quota: { ...current.quota, used: current.quota.used + 1 },
      } : current)
      setStatus(t('development.database.platform.turso.created', { name: value.database.name }))
    })
  }

  const removeDatabase = (database: TursoPlatformDatabase) => {
    void (async () => {
      const confirmed = await confirm({
        title: t('development.database.platform.turso.delete_title', { name: database.name }),
        description: t('development.database.platform.turso.delete_description'),
        confirmLabel: t('common.delete'),
        tone: 'danger',
      })
      if (!confirmed) return
      await run(`delete:${database.name}`, (input) => deleteTursoDatabase({
        ...input, name: database.name, confirmation: database.name, confirmProduction: true,
      }), () => {
        setOverview((current) => current ? {
          ...current,
          databases: current.databases.filter((entry) => entry.name !== database.name),
          quota: { ...current.quota, used: Math.max(0, current.quota.used - 1) },
        } : current)
        setCreated((current) => current?.database.name === database.name ? null : current)
        setStatus(t('development.database.platform.turso.deleted', { name: database.name }))
      })
    })()
  }

  const saveCredentials = () => {
    if (!editing || !organization.trim() || !platformToken.trim()) {
      setError(t('development.database.platform.turso.save_token_required'))
      return
    }
    void run('credentials', () => saveTursoPlatformCredentials(
      editing.id, organization.trim(), platformToken.trim(),
    ), () => {
      setPlatformToken('')
      setStatus(t('development.database.platform.turso.token_saved'))
    })
  }

  const loadTokens = () => {
    void run('tokens', listTursoPlatformTokens, setTokens)
  }

  const createPlatformToken = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!editing || !resolvedOrganization || !tokenName.trim()) {
      setError(t('development.database.platform.turso.token_name_required'))
      return
    }
    const scopes = tokenScopes.split(/[\s,]+/).map((scope) => scope.trim()).filter(Boolean)
    if (tokenGroup.trim() && scopes.length === 0) {
      setError(t('development.database.platform.turso.token_scope_required'))
      return
    }
    const request = ++requestSeq.current
    setBusy('token-create')
    setError(null)
    let minted = false
    void (async () => {
      try {
        const result = await createTursoPlatformToken({
          ...access(),
          organization: resolvedOrganization,
          name: tokenName.trim(),
          ...(tokenGroup.trim() ? { group: tokenGroup.trim() } : {}),
          scopes,
        })
        minted = true
        if (!mounted.current || request !== requestSeq.current) return
        await saveTursoPlatformCredentials(editing.id, resolvedOrganization, result.token)
        if (!mounted.current || request !== requestSeq.current) return
        setTokens((current) => [result.tokenInfo, ...current.filter((entry) => entry.id !== result.tokenInfo.id)])
        setTokenName('')
        setStatus(t('development.database.platform.turso.token_created'))
      } catch (cause) {
        if (!mounted.current || request !== requestSeq.current) return
        const detail = describeError(cause)
        setError(minted
          ? `${detail} — ${t('development.database.platform.turso.token_save_failed')}`
          : detail)
      } finally {
        if (mounted.current && request === requestSeq.current) setBusy(null)
      }
    })()
  }

  const revokeToken = (token: TursoPlatformToken) => {
    void (async () => {
      const confirmed = await confirm({
        title: t('development.database.platform.turso.revoke_title', { name: token.name }),
        description: t('development.database.platform.turso.revoke_description'),
        confirmLabel: t('development.database.platform.turso.revoke_confirm'),
        tone: 'danger',
      })
      if (!confirmed) return
      await run(`revoke:${token.id}`, (input) => revokeTursoPlatformToken({ ...input, tokenId: token.id, confirmProduction: true }), () => {
        setTokens((current) => current.filter((entry) => entry.id !== token.id))
        setStatus(t('development.database.platform.turso.revoked', { name: token.name }))
      })
    })()
  }

  const connectCreated = () => {
    if (!created) return
    void run('connect', async (input) => {
      const minted = await createTursoDatabaseToken({
        ...input,
        databaseName: created.database.name,
        authorization: 'full-access',
      })
      return await createConnection({
        type: 'turso',
        name: created.database.name,
        tursoUrl: `libsql://${created.database.hostname}`,
        secret: minted.token,
      })
    }, onConnected)
  }

  return (
    <section aria-label={t('development.database.platform.turso.title')} className="space-y-3 rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-inset)] p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('development.database.platform.turso.title')}</h3>
        {busy && <Loader2 size={14} className="animate-spin text-[var(--text-tertiary)]" />}
      </div>
      <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)]">
        {t('development.database.platform.turso.description')}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('development.database.platform.turso.organization')} required>
          <Input
            aria-label={t('development.database.platform.turso.organization_aria')}
            value={organization}
            onChange={(event) => {
              invalidate()
              setOrganization(event.target.value)
            }}
            placeholder={editing ? t('development.database.platform.turso.organization_saved') : 'acme'}
            spellCheck={false}
          />
        </Field>
        <Field
          label={t('development.database.platform.turso.platform_token')}
          required
          hint={editing ? t('development.database.platform.turso.token_hint_keep') : t('development.database.platform.turso.token_hint_new')}
        >
          <Input
            aria-label={t('development.database.platform.turso.platform_token_aria')}
            type="password"
            value={platformToken}
            onChange={(event) => {
              invalidate()
              setPlatformToken(event.target.value)
            }}
            placeholder={editing ? t('development.database.platform.turso.token_placeholder_keep') : ''}
            spellCheck={false}
          />
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={loadOverview} disabled={Boolean(busy)}>
          {t('development.database.conn.load_databases')}
        </Button>
        {editing && (
          <Button size="sm" onClick={saveCredentials} disabled={Boolean(busy) || !organization.trim() || !platformToken.trim()}>
            {t('development.database.platform.turso.save_token')}
          </Button>
        )}
      </div>
      {error && <p role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] text-[var(--danger)]">{error}</p>}
      {status && <p role="status" className="rounded-[var(--r-md)] border border-[var(--success)]/30 bg-[var(--success-soft)] p-2 text-[length:var(--text-11)] text-[var(--success)]">{status}</p>}

      {overview ? (
        <div className="space-y-3">
          <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-[length:var(--text-11)] text-[var(--text-secondary)]">
            <p className="font-medium text-[var(--text-primary)]">
              {t('development.database.platform.turso.quota', {
                plan: overview.quota.plan ?? t('development.database.platform.turso.plan_unavailable'),
                used: overview.quota.used,
                limit: overview.quota.limitKnown
                  ? overview.quota.limit === null ? t('development.database.platform.turso.unlimited') : overview.quota.limit
                  : t('development.database.platform.turso.unavailable'),
              })}
            </p>
            <p>{t('development.database.platform.turso.pitr_retention', { value: overview.retention.pitr })}</p>
            <p>{t('development.database.platform.turso.deleted_recovery', { value: overview.retention.deletedDatabase })}</p>
          </div>
          {overview.quotaWarning && <p role="status" className="text-[length:var(--text-11)] text-[var(--warning)]">{overview.quotaWarning}</p>}

          {capabilities.databaseManagement && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('development.database.platform.turso.databases')}</h4>
                <Button size="sm" variant="ghost" onClick={() => chooseOperation('create')} disabled={Boolean(busy)}>{t('development.database.platform.turso.new_database')}</Button>
              </div>
              {overview.databases.length === 0 ? (
                <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.no_databases')}</p>
              ) : (
                <ul aria-label={t('development.database.platform.turso.databases_label')} className="space-y-2">
                  {overview.databases.map((database) => (
                    <li key={database.id} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                      <div className="min-w-0">
                        <p className="truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]" title={database.hostname}>{database.name}</p>
                        <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">{database.group} · {database.primaryRegion || t('development.database.platform.turso.region_unavailable')}</p>
                        {database.parent && <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.from', { name: database.parent.name })}</p>}
                        {database.deleteProtection && <p className="text-[length:var(--text-11)] text-[var(--warning)]">{t('development.database.platform.turso.delete_protection')}</p>}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {capabilities.branching && <Button size="sm" variant="ghost" onClick={() => chooseOperation('branch', database)} disabled={Boolean(busy)}>{t('development.database.platform.turso.branch')}</Button>}
                        {capabilities.pointInTimeRecovery && <Button size="sm" variant="ghost" onClick={() => chooseOperation('pitr', database)} disabled={Boolean(busy)}>{t('development.database.platform.turso.pitr')}</Button>}
                        <Button size="sm" variant="ghost" onClick={() => removeDatabase(database)} disabled={Boolean(busy) || database.deleteProtection}>{t('common.delete')}</Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              <form className="space-y-3 border-t border-[var(--border-subtle)] pt-3" onSubmit={createDatabase}>
                <h4 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
                  {operation === 'create'
                    ? t('development.database.platform.turso.create_database')
                    : operation === 'branch'
                      ? t('development.database.platform.turso.create_branch')
                      : t('development.database.platform.turso.create_pitr')}
                </h4>
                {operation !== 'create' && <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.source_not_overwritten', { name: sourceDatabaseName })}</p>}
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t('development.database.platform.turso.new_name')} required>
                    <Input aria-label={t('development.database.platform.turso.new_name')} value={databaseName} onChange={(event) => setDatabaseName(event.target.value)} pattern="[a-z0-9][a-z0-9-]*" maxLength={64} required spellCheck={false} />
                  </Field>
                  <Field label={t('development.database.platform.turso.group')} required>
                    <Input aria-label={t('development.database.platform.turso.group')} value={group} onChange={(event) => setGroup(event.target.value)} maxLength={64} required spellCheck={false} />
                  </Field>
                </div>
                {operation === 'pitr' && (
                  <Field label={t('development.database.platform.turso.recovery_timestamp')} required>
                    <Input aria-label={t('development.database.platform.turso.recovery_timestamp')} type="datetime-local" value={timestamp} onChange={(event) => setTimestamp(event.target.value)} required />
                  </Field>
                )}
                <Button type="submit" size="sm" loading={busy === 'create'} disabled={Boolean(busy)}>
                  {operation === 'create'
                    ? t('development.database.schema.create')
                    : operation === 'branch'
                      ? t('development.database.platform.turso.branch')
                      : t('development.database.platform.turso.pitr')}
                </Button>
              </form>

              {created && capabilities.databaseTokenCreation && (
                <div className="space-y-2 rounded-[var(--r-md)] border border-[var(--success)]/30 bg-[var(--success-soft)] p-2">
                  <p className="text-[length:var(--text-11)] text-[var(--success)]">{t('development.database.platform.turso.created_needs_token', { name: created.database.name })}</p>
                  <Button size="sm" onClick={connectCreated} loading={busy === 'connect'} disabled={Boolean(busy)}>{t('development.database.platform.turso.connect')}</Button>
                </div>
              )}
            </>
          )}

          {editing && capabilities.apiTokenManagement ? (
            <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">{t('development.database.platform.turso.api_tokens')}</h4>
                <Button size="sm" variant="ghost" onClick={loadTokens} disabled={Boolean(busy)}>{t('development.database.platform.turso.load_tokens')}</Button>
              </div>
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.token_metadata_hint')}</p>
              {tokens.length === 0 ? (
                <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.no_tokens')}</p>
              ) : (
                <ul className="space-y-2">
                  {tokens.map((token) => (
                    <li key={token.id} className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{token.name}</p>
                        <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">{[token.group, token.scopes.join(', '), token.owner?.username].filter(Boolean).join(' · ') || t('development.database.platform.turso.organization_scoped')}</p>
                      </div>
                      <Button size="sm" variant="ghost" onClick={() => revokeToken(token)} disabled={Boolean(busy)}>{t('development.database.platform.turso.revoke')}</Button>
                    </li>
                  ))}
                </ul>
              )}
              <form className="space-y-3" onSubmit={createPlatformToken}>
                <Field label={t('development.database.platform.turso.token_name')} required>
                  <Input aria-label={t('development.database.platform.turso.token_name')} value={tokenName} onChange={(event) => setTokenName(event.target.value)} maxLength={100} required spellCheck={false} />
                </Field>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t('development.database.platform.turso.token_group')} hint={t('development.database.platform.turso.token_group_hint')}>
                    <Input aria-label={t('development.database.platform.turso.token_group')} value={tokenGroup} onChange={(event) => setTokenGroup(event.target.value)} maxLength={64} spellCheck={false} />
                  </Field>
                  <Field label={t('development.database.platform.turso.token_scopes')} hint={t('development.database.platform.turso.token_scopes_hint')}>
                    <Input aria-label={t('development.database.platform.turso.token_scopes')} value={tokenScopes} onChange={(event) => setTokenScopes(event.target.value)} placeholder={t('development.database.platform.turso.token_scopes_placeholder')} spellCheck={false} />
                  </Field>
                </div>
                <Button type="submit" size="sm" loading={busy === 'token-create'} disabled={Boolean(busy) || !resolvedOrganization || !tokenName.trim()}>{t('development.database.platform.turso.create_token')}</Button>
              </form>
            </div>
          ) : (
            <p className="border-t border-[var(--border-subtle)] pt-3 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.save_before_tokens')}</p>
          )}
        </div>
      ) : (
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.platform.turso.load_to_manage')}</p>
      )}
    </section>
  )
}
