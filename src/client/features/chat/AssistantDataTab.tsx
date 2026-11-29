/**
 * The data tab: importing and exporting the assistant's own records.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, FileText, Image, Trash2, Upload } from 'lucide-react'
import type { ChatAttachment } from '@shared/assistant'
import { MAX_BACKUP_BYTES } from '@shared/assistant'
import { formatBytes } from '@shared/byte-format'
import { t } from '../../lib/i18n'
import { api, ApiError, type SessionImportSummary } from '../../lib/api'
import { downloadTextFile } from '../../lib/export-note'
import { Button, IconButton, Spinner } from '../../components/primitives'
import { Select, SettingRow, Switch } from '../../components/form'
import { confirm } from '../../components/overlay'
import { useUi } from '../../store/ui'
import { useAssistant } from './assistant-store'
import { Group, LoadFailure } from './assistant-settings-shared'
import { PushDevicesSection } from './PushDevicesSection'
import { formatInZone } from './time-format'
import { UsagePanel } from './AssistantUsagePanel'

const IMPORT_KEYS: Record<string, 'assistant.settings.import_conversations' | 'assistant.settings.import_messages' | 'assistant.settings.import_memories' | 'assistant.settings.import_tasks' | 'assistant.settings.import_projects' | 'assistant.settings.import_automations' | 'assistant.settings.import_notifications'> = {
  conversations: 'assistant.settings.import_conversations',
  messages: 'assistant.settings.import_messages',
  memories: 'assistant.settings.import_memories',
  tasks: 'assistant.settings.import_tasks',
  projects: 'assistant.settings.import_projects',
  automations: 'assistant.settings.import_automations',
  notifications: 'assistant.settings.import_notifications',
}

/**
 * How many files the list hands back.
 *
 * `GET /api/assistant/files` calls `store.listChatAttachments()` with its own default limit, so a reader
 * who has uploaded more than this is shown the newest files and nothing else — and the answer carries no
 * total to say how many were left out. The screen therefore states its own ceiling rather than letting a
 * list that stops read as a list that is empty.
 */
const FILE_LIST_LIMIT = 60

/**
 * The files a reader has uploaded into their chats.
 *
 * Every one of them is a stored object the reader pays for, and until now nothing in the interface could
 * name them: the uploads were only ever reachable from the turn that sent them, so a thread that was
 * deleted left its files behind with no trace. This is the list and the way out, on the tab the reader
 * already comes to for storage.
 *
 * A row carries no word about which conversation used it, so nothing here claims a file is unused — but the
 * route answers a delete with the number of turns it had to take the reference out of, and the toast says
 * that many rather than letting a quoted file read as a standalone one.
 */
export function ChatFileSpace() {
  const timezone = useAssistant((state) => state.settings?.timezone)
  const toast = useUi((state) => state.toast)
  const [files, setFiles] = useState<ChatAttachment[] | null>(null)
  // Kept apart from the list rather than derived from it: a refused read and an account with nothing in it
  // are two different facts, and the route's own reason travels with the first one only when it has one.
  const [failure, setFailure] = useState<{ detail: string | null } | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)

  const load = useCallback(async () => {
    setFailure(null)
    try {
      setFiles((await api.assistant.chatFiles()).files)
    } catch (error) {
      // A refused list is not an empty one — the files are still stored, and saying so is the whole point.
      setFiles(null)
      setFailure({ detail: error instanceof ApiError ? error.serverMessage ?? null : null })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const remove = async (file: ChatAttachment) => {
    const label = t('assistant.settings.files_delete', { name: file.filename })
    if (!(await confirm({
      title: label,
      description: t('assistant.settings.files_delete_hint'),
      confirmLabel: t('common.delete'),
      tone: 'danger',
    }))) return
    setRemoving(file.id)
    try {
      // The route answers with how many turns stopped naming this file when it was taken out of the
      // message rows. `api.assistant.deleteChatFile` still types only `{ deleted }`, so the answer is read
      // through the shape the route actually returns — a file that was quoted by four turns must not be
      // reported as one that belonged to nothing.
      const result: { deleted: boolean, referenced_by_turns?: number } = await api.assistant.deleteChatFile(file.id)
      const unlinked = Number.isFinite(result.referenced_by_turns) ? result.referenced_by_turns ?? 0 : 0
      setFiles((current) => (current ?? []).filter((entry) => entry.id !== file.id))
      toast({
        title: unlinked > 0
          ? t('assistant.settings.files_deleted_turns', { name: file.filename, count: unlinked })
          : t('assistant.settings.files_deleted', { name: file.filename }),
        tone: 'success',
      })
    } catch (error) {
      toast({
        title: t('assistant.toast.failed'),
        description: error instanceof ApiError ? error.serverMessage : undefined,
        tone: 'danger',
      })
    } finally {
      setRemoving(null)
    }
  }

  const total = (files ?? []).reduce((sum, file) => sum + file.size, 0)

  return (
    <Group title={t('assistant.settings.files')}>
      <div className="flex flex-col gap-1.5 py-2.5">
        <p className="text-[length:var(--text-11)] leading-snug text-[var(--text-quaternary)]">
          {t('assistant.settings.files_hint')}
        </p>

        {files === null && !failure && (
          <div role="status" aria-label={t('common.loading')} className="flex justify-center py-2">
            <Spinner />
          </div>
        )}

        {failure !== null && (
          <LoadFailure messageKey="assistant.settings.files_failed" detail={failure.detail} onRetry={() => void load()} />
        )}

        {files?.length === 0 && (
          <p className="py-1 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
            {t('assistant.settings.files_empty')}
          </p>
        )}

        {files !== null && files.length > 0 && (
          <>
            <p className="text-[length:var(--text-11-5)] tabular-nums text-[var(--text-tertiary)]">
              {t('assistant.settings.files_summary', { count: files.length, size: formatBytes(total) })}
            </p>
            <ul aria-label={t('assistant.settings.files')} className="flex flex-col gap-1">
              {files.map((file) => {
                const label = t('assistant.settings.files_delete', { name: file.filename })
                return (
                  <li
                    key={file.id}
                    className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2 py-1.5"
                  >
                    {file.kind === 'image'
                      ? <Image size={13} className="shrink-0 text-[var(--text-quaternary)]" aria-hidden="true" />
                      : <FileText size={13} className="shrink-0 text-[var(--text-quaternary)]" aria-hidden="true" />}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[length:var(--text-11-5)] text-[var(--text-secondary)]">{file.filename}</p>
                      <p className="truncate text-[length:var(--text-10-5)] tabular-nums text-[var(--text-quaternary)]">
                        {formatBytes(file.size)}
                        {' · '}
                        {formatInZone(file.createdAt, timezone)}
                      </p>
                    </div>
                    <IconButton
                      label={label}
                      size="xs"
                      aria-busy={removing === file.id}
                      disabled={removing !== null}
                      onClick={() => void remove(file)}
                    >
                      <Trash2 size={12} />
                    </IconButton>
                  </li>
                )
              })}
            </ul>
            {files.length >= FILE_LIST_LIMIT && (
              <p className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                {t('assistant.settings.files_capped', { limit: FILE_LIST_LIMIT })}
              </p>
            )}
          </>
        )}
      </div>
    </Group>
  )
}

/**
 * A chat log exported somewhere else, read in as threads of this account.
 *
 * Three states, because the reader is handing over a file this app did not write: nothing picked yet, the
 * import running, and then either what landed — with every turn the file could not contribute named under
 * it — or the reason it was refused. The counts are the route's rather than added up here, for the same
 * reason the backup import reads its summary back: a screen that counts on its own can claim an import
 * that did not happen. The reason lines are the server's own English, so they travel as the detail under a
 * localized headline rather than as the headline.
 */
export function SessionImportRow() {
  const fileRef = useRef<HTMLInputElement>(null)
  const toast = useUi((state) => state.toast)
  const [file, setFile] = useState<File | null>(null)
  const [importing, setImporting] = useState(false)
  const [result, setResult] = useState<SessionImportSummary | null>(null)
  // Kept apart from the result rather than derived from it: a file that was refused and a file that
  // imported nothing are two different facts, and the route's reason travels with the first one only — and
  // only when the first one has one. A fetch that died never reached the route, so the state says "refused"
  // and leaves the detail blank rather than inventing one.
  const [failure, setFailure] = useState<{ detail: string | null } | null>(null)

  const run = async () => {
    if (!file) return
    setImporting(true)
    setFailure(null)
    setResult(null)
    try {
      const { imported } = await api.assistant.importSessionFile({ filename: file.name, text: await file.text() })
      setResult(imported)
      toast({
        title: imported.threads || imported.messages
          ? t('assistant.settings.sessions_result', { threads: imported.threads, messages: imported.messages })
          : t('assistant.settings.import_nothing'),
        description: imported.skipped.length ? imported.skipped.join('; ') : undefined,
        tone: 'success',
        duration: 8000,
      })
      await useAssistant.getState().bootstrap(true)
    } catch (error) {
      // The route names what stopped it — the byte ceiling, or how far the write got. A toast that said
      // only "failed" would leave a reader with half a library of threads and no idea where it stopped, and
      // a toast alone disappears while the screen still looks like nothing happened.
      const detail = error instanceof ApiError ? error.serverMessage ?? null : null
      setFailure({ detail })
      toast({
        title: t('assistant.settings.sessions_failed'),
        description: detail ?? undefined,
        tone: 'danger',
        duration: detail ? 12_000 : undefined,
      })
    } finally {
      setImporting(false)
    }
  }

  return (
    <>
      <SettingRow
        title={t('assistant.settings.import_sessions')}
        description={importing
          ? t('assistant.settings.sessions_running', { name: file?.name ?? '' })
          : file
            ? t('assistant.settings.sessions_picked', { name: file.name, size: formatBytes(file.size) })
            : t('assistant.settings.import_sessions_hint')}
      >
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="secondary" disabled={importing} onClick={() => fileRef.current?.click()}>
            {t('settings.select_file')}
          </Button>
          <Button size="sm" loading={importing} icon={<Upload size={14} />} disabled={!file} onClick={() => void run()}>
            {t('assistant.settings.import_sessions')}
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,text/plain,.json,.jsonl,.ndjson,.md,.txt"
            hidden
            onChange={(event) => {
              const picked = event.target.files?.[0] ?? null
              event.target.value = ''
              setFile(picked)
              setResult(null)
              setFailure(null)
            }}
          />
        </div>
      </SettingRow>

      {failure !== null && (
        <LoadFailure messageKey="assistant.settings.sessions_failed" detail={failure.detail} onRetry={() => void run()} />
      )}

      {result !== null && (
        <div role="status" className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2.5">
          <p className="text-[length:var(--text-12)] text-[var(--text-primary)]">
            {result.threads || result.messages
              ? t('assistant.settings.sessions_result', { threads: result.threads, messages: result.messages })
              : t('assistant.settings.import_nothing')}
            {result.alreadyImported > 0 && (
              <span className="text-[var(--text-tertiary)]"> · {t('assistant.settings.sessions_already', { count: result.alreadyImported })}</span>
            )}
          </p>
          {result.skipped.length > 0 && (
            <>
              <p className="mt-1 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                {t('assistant.settings.sessions_skipped', { count: result.skipped.length })}
              </p>
              {/* The server's own reasons, listed rather than summarised: a reader deciding whether to fix
                  the file and try again needs the per-kind detail, not a count. */}
              <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-4 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
                {result.skipped.map((note) => <li key={note}>{note}</li>)}
              </ul>
            </>
          )}
        </div>
      )}
    </>
  )
}

export function DataTab() {
  const settings = useAssistant((state) => state.settings)
  const saveSettings = useAssistant((state) => state.saveSettings)
  const fileRef = useRef<HTMLInputElement>(null)
  const [importing, setImporting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const configRef = useRef<HTMLInputElement>(null)
  const [configFile, setConfigFile] = useState<File | null>(null)
  const [configBusy, setConfigBusy] = useState(false)

  /**
   * The backup, downloaded by the page rather than followed as a link.
   *
   * A link cannot tell the reader how big the file it just handed them is, and size is the one thing that
   * decides whether the file can come back: the import reads a bounded request, so a backup past that
   * bound is a copy they would only find out about on the day they need it. The warning is a warning, not
   * a refusal — the data is theirs, and taking it is not something this screen gets to block.
   */
  const runExport = async () => {
    setExporting(true)
    try {
      const payload = await api.assistant.exportBackup()
      const text = JSON.stringify(payload, null, 2)
      const bytes = new TextEncoder().encode(text).byteLength
      downloadTextFile('inkstone-assistant-backup.json', text, 'application/json')
      useUi.getState().toast({
        title: t('assistant.settings.exported'),
        ...(bytes > MAX_BACKUP_BYTES
          ? {
              description: t('assistant.settings.export_too_large', { size: formatBytes(bytes), limit: formatBytes(MAX_BACKUP_BYTES) }),
              tone: 'warning' as const,
              duration: 12_000,
            }
          : {}),
      })
    } catch {
      useUi.getState().toast({ title: t('assistant.toast.failed'), tone: 'danger' })
    } finally {
      setExporting(false)
    }
  }

  /**
   * The summary is read back from the server rather than counted here, so the toast cannot claim a
   * merge that did not happen; the skipped notes are what an imported file was not allowed to change.
   */
  const runImport = async () => {
    if (!file) return
    setImporting(true)
    try {
      const payload = JSON.parse(await file.text())
      const result = await api.assistant.importBackup(payload)
      const counts = Object.entries(result.imported)
        .filter(([key, value]) => key !== 'skipped' && typeof value === 'number' && (value as number) > 0)
        .map(([key, value]) => t(IMPORT_KEYS[key] ?? 'assistant.settings.import_items', { count: value as number }))
      const notes = result.imported.skipped ?? []
      useUi.getState().toast({
        title: counts.length ? counts.join(' · ') : t('assistant.settings.import_nothing'),
        description: notes.length ? notes.join('; ') : undefined,
        tone: 'success',
        duration: 8000,
      })
      await useAssistant.getState().bootstrap(true)
    } catch (error) {
      // The route names what stopped it — the byte ceiling a restore can read, or how many rows had
      // already landed when a chunk failed. Swallowing that into a generic "failed" would leave the
      // reader with a half-restored account and no idea where it stopped.
      const detail = error instanceof ApiError ? error.serverMessage : undefined
      useUi.getState().toast({
        title: error instanceof SyntaxError ? t('assistant.settings.import_bad_json') : t('assistant.toast.failed'),
        description: detail,
        tone: 'danger',
        duration: detail ? 12000 : undefined,
      })
    } finally {
      setImporting(false)
      setFile(null)
    }
  }

  return (
    <>
      {/* The numbers come first: a reader who opens this tab is usually asking what the assistant has
          been costing, and the export and delete rows below are what they do about it. */}
      <UsagePanel />

      <Group title={t('assistant.settings.log_group')}>
        <SettingRow title={t('assistant.settings.log_bodies')} description={t('assistant.settings.log_bodies_hint')}>
          <Switch
            checked={settings?.logRequestBodies ?? false}
            label={t('assistant.settings.log_bodies')}
            onChange={(checked) => void saveSettings({ logRequestBodies: checked })}
          />
        </SettingRow>
        <SettingRow title={t('assistant.settings.log_retention')} description={t('assistant.settings.log_retention_hint')}>
          <Select
            aria-label={t('assistant.settings.log_retention')}
            className="w-32 text-[length:var(--text-11)]"
            value={String(settings?.logRetentionDays ?? 7)}
            onChange={(event) => void saveSettings({ logRetentionDays: Number(event.target.value) })}
          >
            {[0, 1, 3, 7, 14, 30, 90, 365].map((days) => (
              <option key={days} value={days}>
                {days === 0 ? t('assistant.settings.log_unlimited') : t('assistant.settings.log_days_value', { days })}
              </option>
            ))}
          </Select>
        </SettingRow>
        <SettingRow title={t('assistant.settings.log_max_rows')} description={t('assistant.settings.log_max_rows_hint')}>
          <Select
            aria-label={t('assistant.settings.log_max_rows')}
            className="w-32 text-[length:var(--text-11)]"
            value={String(settings?.logMaxRows ?? 2_000)}
            onChange={(event) => void saveSettings({ logMaxRows: Number(event.target.value) })}
          >
            {[0, 500, 1_000, 2_000, 5_000, 10_000, 20_000].map((rows) => (
              <option key={rows} value={rows}>
                {rows === 0 ? t('assistant.settings.log_unlimited') : t('assistant.settings.log_rows_value', { rows })}
              </option>
            ))}
          </Select>
        </SettingRow>
        <SettingRow title={t('assistant.settings.log_cleanup_status')} description={t('assistant.settings.log_cleanup_status_hint')}>
          <Select
            aria-label={t('assistant.settings.log_cleanup_status')}
            className="w-36 text-[length:var(--text-11)]"
            value={settings?.logCleanupStatus ?? 'all'}
            onChange={(event) => void saveSettings({ logCleanupStatus: event.target.value as 'all' | 'ok' | 'failed' })}
          >
            <option value="all">{t('assistant.settings.log_cleanup_all')}</option>
            <option value="ok">{t('assistant.settings.log_cleanup_ok')}</option>
            <option value="failed">{t('assistant.settings.log_cleanup_failed')}</option>
          </Select>
        </SettingRow>
        <SettingRow title={t('assistant.settings.log_open')} description={t('assistant.settings.log_open_hint')}>
          <Button size="sm" variant="secondary" onClick={() => useAssistant.getState().setView('logs')}>
            {t('assistant.settings.log_open')}
          </Button>
        </SettingRow>
      </Group>

      <Group title={t('assistant.settings.config')}>
        {/* The only setting that keeps a secret on screen without an action behind it, so it carries the
          warning where it is turned on rather than in a tooltip. */}
      <SettingRow
        title={t('assistant.settings.reveal_always')}
        description={t('assistant.settings.reveal_always_hint')}
      >
        <Switch
          checked={settings?.revealKeysAlways ?? false}
          label={t('assistant.settings.reveal_always')}
          onChange={(checked) => void saveSettings({ revealKeysAlways: checked })}
        />
      </SettingRow>
      <SettingRow title={t('assistant.settings.config_export')} description={t('assistant.settings.config_export_hint')}>
          <Button
            size="sm"
            variant="secondary"
            loading={configBusy}
            icon={<Download size={14} />}
            onClick={() => {
              setConfigBusy(true)
              void api.assistant.exportAssistantConfig()
                .then((payload) => downloadTextFile('inkstone-assistant-config.json', JSON.stringify(payload, null, 2), 'application/json'))
                .catch((error: unknown) => {
                  const detail = error instanceof ApiError ? error.serverMessage : undefined
                  useUi.getState().toast({ title: t('assistant.toast.failed'), description: detail, tone: 'danger' })
                })
                .finally(() => setConfigBusy(false))
            }}
          >
            {t('assistant.settings.config_export')}
          </Button>
        </SettingRow>
        <SettingRow
          title={t('assistant.settings.config_import')}
          description={configFile ? configFile.name : t('assistant.settings.config_import_hint')}
        >
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="secondary" onClick={() => configRef.current?.click()}>
              {t('settings.select_file')}
            </Button>
            <Button
              size="sm"
              loading={configBusy}
              icon={<Upload size={14} />}
              disabled={!configFile}
              onClick={() => {
                if (!configFile) return
                setConfigBusy(true)
                void configFile.text()
                  .then((text) => api.assistant.importAssistantConfig(JSON.parse(text) as unknown))
                  .then(async ({ imported }) => {
                    useUi.getState().toast({
                      title: t('assistant.settings.config_imported', {
                        providers: imported.providers,
                        models: imported.models,
                        knowledgeBases: imported.knowledgeBases,
                        mcpServers: imported.mcpServers,
                        skills: imported.skills,
                        agents: imported.projects,
                      }),
                      description: t('assistant.settings.config_imported_hint', { skipped: imported.skipped }),
                      tone: 'success',
                      duration: 10_000,
                    })
                    await useAssistant.getState().bootstrap(true)
                  })
                  .catch((error: unknown) => {
                    const detail = error instanceof ApiError ? error.serverMessage : error instanceof SyntaxError ? t('assistant.settings.import_bad_json') : undefined
                    useUi.getState().toast({ title: t('assistant.toast.failed'), description: detail, tone: 'danger' })
                  })
                  .finally(() => { setConfigBusy(false); setConfigFile(null) })
              }}
            >
              {t('assistant.settings.config_import')}
            </Button>
            <input
              ref={configRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(event) => {
                const picked = event.target.files?.[0] ?? null
                event.target.value = ''
                setConfigFile(picked)
              }}
            />
          </div>
        </SettingRow>
      </Group>

      <Group title={t('assistant.settings.data')}>
        <SettingRow title={t('assistant.settings.export')} description={t('assistant.settings.export_hint')}>
          <Button size="sm" variant="secondary" loading={exporting} icon={<Download size={14} />} onClick={() => void runExport()}>
            {t('assistant.settings.export')}
          </Button>
        </SettingRow>
        <SettingRow
          title={t('assistant.settings.import')}
          description={file ? file.name : t('assistant.settings.import_hint')}
        >
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="secondary" onClick={() => fileRef.current?.click()}>
              {t('settings.select_file')}
            </Button>
            <Button size="sm" loading={importing} icon={<Upload size={14} />} disabled={!file} onClick={() => void runImport()}>
              {t('assistant.settings.import')}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(event) => {
                const picked = event.target.files?.[0] ?? null
                event.target.value = ''
                setFile(picked)
              }}
            />
          </div>
        </SettingRow>

        {/* The other way a conversation gets in: a file this app never wrote. It shares the group with the
            backup rows because it is the same question — the reader's own records, moving — and it is the
            one row on this screen that has to answer with what it refused, so it carries its own result
            block rather than a toast alone. */}
        <SessionImportRow />
      </Group>

      {settings && (
        <Group title={t('assistant.settings.export_options')}>
          <SettingRow title={t('assistant.settings.export_reasoning')} description={t('assistant.settings.export_reasoning_hint')}>
            <Switch
              checked={settings.exportReasoning}
              label={t('assistant.settings.export_reasoning')}
              onChange={(exportReasoning) => void saveSettings({ exportReasoning })}
            />
          </SettingRow>
          <SettingRow title={t('assistant.settings.export_tool_calls')} description={t('assistant.settings.export_tool_calls_hint')}>
            <Switch
              checked={settings.exportToolCalls}
              label={t('assistant.settings.export_tool_calls')}
              onChange={(exportToolCalls) => void saveSettings({ exportToolCalls })}
            />
          </SettingRow>
        </Group>
      )}

      <ChatFileSpace />

      {/* What leaves the account on its own: the devices this deployment may wake up. It sits with the
          export and the file list because the reader who comes to this tab is asking what the assistant
          holds and what it sends. */}
      <PushDevicesSection />

      <Group title={t('assistant.settings.danger')}>
        <SettingRow title={t('assistant.settings.clear_chats')} description={t('assistant.settings.clear_chats_hint')}>
          <Button
            size="sm"
            variant="secondary"
            className="text-[var(--danger)]"
            onClick={() => {
              void confirm({
                title: t('assistant.settings.clear_chats'),
                description: t('assistant.settings.clear_danger_hint'),
                confirmLabel: t('assistant.settings.clear_chats'),
                tone: 'danger',
              }).then(async (yes) => {
                if (!yes) return
                await api.assistant.deleteConversations()
                useAssistant.getState().bootstrap(true)
              })
            }}
          >
            {t('assistant.settings.clear_chats')}
          </Button>
        </SettingRow>
        <SettingRow title={t('assistant.settings.clear_memories')} description={t('assistant.settings.clear_memories_hint')}>
          <Button
            size="sm"
            variant="secondary"
            className="text-[var(--danger)]"
            onClick={() => {
              void confirm({
                title: t('assistant.settings.clear_memories'),
                description: t('assistant.settings.clear_danger_hint'),
                confirmLabel: t('assistant.settings.clear_memories'),
                tone: 'danger',
              }).then(async (yes) => {
                if (!yes) return
                await api.assistant.clearMemories()
                await useAssistant.getState().loadMemories()
              })
            }}
          >
            {t('assistant.settings.clear_memories')}
          </Button>
        </SettingRow>
      </Group>
    </>
  )
}
