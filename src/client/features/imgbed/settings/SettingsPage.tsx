import { useEffect, useState, type ReactElement } from 'react'
import { Check, Copy, KeyRound, Plus, RefreshCw, Trash2, X, Zap } from 'lucide-react'
import { useRef } from 'react'
import { Button, Badge, IconButton, buttonClass } from '../../../components/primitives'
import { Checkbox, Field, Input, Select, Switch, Textarea } from '../../../components/form'
import { DatePicker } from '../../../components/date-picker'
import { Tabs } from '../../../components/tabs'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Modal, confirm, prompt } from '../../../components/overlay'
import { copyText } from '../../../lib/clipboard'
import { downloadBlob } from '../../../lib/export-note'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { useThemeDark } from '../../../lib/hooks'
import { chartPalette } from '../../../lib/markdown/chart'
import { CLIENT_HEADER } from '@shared/constants'
import { imgbedApi, type ImgbedChannelResponse, type ImgbedStatsResponse, type ImgbedToken } from '../api'
import { imgbedChannelDisplayName, imgbedChannelLabel } from '@shared/imgbed/model'
import { formatBytes } from '@shared/byte-format'
import type { MessageKey } from '@shared/locales/en-US'
import { AiSettingsForm, OthersSettingsForm, PageSettingsForm, SecuritySettingsForm, UploadSettingsForm } from './forms'
import { mwebConfig, picgoConfig, picListConfig, picListWebdavConfig, sharexConfig, upicConfig, uploadUrl } from '../client-config'
import {
  backupArchiveBytes,
  downloadBackupMetadata,
  exportBackupArchive,
  isLargeBackupArchive,
  loadBackupArchive,
  type BackupExportFailure,
  type BackupExportItem,
  type BackupExportProgress,
  type ImgbedBackupArchive,
} from './backup-export'

type Tab = 'status' | 'upload' | 'security' | 'page' | 'others' | 'ai'

const TABS: readonly { id: Tab; label: MessageKey }[] = [
  { id: 'status', label: 'imgbed.settings.status' },
  { id: 'upload', label: 'imgbed.settings.upload' },
  { id: 'security', label: 'imgbed.settings.security' },
  { id: 'page', label: 'imgbed.settings.page' },
  { id: 'others', label: 'imgbed.settings.others' },
  { id: 'ai', label: 'imgbed.settings.ai' },
]

export function SettingsPage(): ReactElement {
  const [tab, setTab] = useState<Tab>('status')
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 p-3 md:p-5">
      <header className="space-y-1">
        <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{t('imgbed.settings.title')}</h2>
      </header>
      <Tabs
        value={tab}
        onChange={setTab}
        items={TABS.map((item) => ({ id: item.id, label: t(item.label) }))}
        label={t('imgbed.settings.title')}
        panelId="imgbed-settings-panel"
        className="flex-wrap"
      />
      <div id="imgbed-settings-panel" role="tabpanel" aria-labelledby={`imgbed-settings-panel-tab-${tab}`} className="flex flex-col gap-3">
        {tab === 'status' && <StatusTab />}
        {tab === 'upload' && <><UploadSettingsForm /><ChannelsPanel /></>}
        {tab === 'security' && <><SecuritySettingsForm /><TokensPanel /><ClientConfigExport /></>}
        {tab === 'page' && <PageSettingsForm />}
        {tab === 'others' && <OthersSettingsForm />}
        {tab === 'ai' && <AiSettingsForm />}
      </div>
    </div>
  )
}

function StatusTab(): ReactElement {
  const [stats, setStats] = useState<ImgbedStatsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState<BackupExportProgress | null>(null)
  const [exportFailures, setExportFailures] = useState<BackupExportFailure[]>([])
  const exportAbortRef = useRef<AbortController | null>(null)
  const lastArchiveRef = useRef<ImgbedBackupArchive | null>(null)
  const restoreRef = useRef<HTMLInputElement>(null)
  const toast = useUi((state) => state.toast)
  const executeExport = async (archive: ImgbedBackupArchive, controller: AbortController, retryItems?: readonly BackupExportItem[]): Promise<void> => {
    setExporting(true)
    setExportFailures([])
    try {
      const result = await exportBackupArchive(archive, {
        signal: controller.signal,
        retryItems,
        onProgress: setExportProgress,
      })
      setExportFailures(result.failures)
      if (result.failures.length) toast({ title: t('imgbed.settings.backup_failed', { count: result.failures.length }), tone: 'warning' })
      else toast({ title: t('imgbed.settings.backup_done'), tone: 'success' })
    } catch (reason) {
      if (reason instanceof Error && reason.name === 'AbortError') toast({ title: t('imgbed.settings.backup_cancelled'), tone: 'info' })
      else toast({ title: reason instanceof Error ? reason.message : t('imgbed.common.error'), tone: 'danger' })
    } finally {
      setExporting(false)
      setExportProgress(null)
      exportAbortRef.current = null
    }
  }
  const startFullExport = async (): Promise<void> => {
    if (exporting) return
    const controller = new AbortController()
    exportAbortRef.current = controller
    setExporting(true)
    setExportProgress(null)
    setExportFailures([])
    try {
      const archive = await loadBackupArchive(controller.signal)
      lastArchiveRef.current = archive
      if (isLargeBackupArchive(archive)) {
        const metadataOnly = await confirm({
          title: t('imgbed.settings.backup_too_large', { size: formatBytes(backupArchiveBytes(archive)) }),
          description: t('imgbed.settings.backup_too_large_desc'),
          tone: 'warning',
          confirmLabel: t('imgbed.settings.backup_metadata_only'),
        })
        if (controller.signal.aborted) {
          setExporting(false)
          exportAbortRef.current = null
          return
        }
        if (metadataOnly) {
          downloadBackupMetadata(archive)
          toast({ title: t('imgbed.settings.backup_done'), tone: 'success' })
        }
        setExporting(false)
        exportAbortRef.current = null
        return
      }
      await executeExport(archive, controller)
    } catch (reason) {
      setExporting(false)
      setExportProgress(null)
      exportAbortRef.current = null
      if (!(reason instanceof Error && reason.name === 'AbortError')) toast({ title: reason instanceof Error ? reason.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }
  const retryExportFailures = (): void => {
    const archive = lastArchiveRef.current
    if (!archive || !exportFailures.length || exporting) return
    const controller = new AbortController()
    exportAbortRef.current = controller
    void executeExport(archive, controller, exportFailures.map((failure) => failure.item))
  }
  const cancelExport = (): void => {
    exportAbortRef.current?.abort()
  }
  const restore = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const input = event.currentTarget
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    if (!(await confirm({ title: t('imgbed.settings.restore_confirm'), tone: 'danger', confirmLabel: t('imgbed.settings.restore') }))) return
    try {
      const payload = JSON.parse(await file.text()) as { files?: unknown[]; settings?: unknown; shares?: unknown[]; albums?: unknown[]; albumFiles?: unknown[]; davDirectories?: unknown[]; davProperties?: unknown[] }
      const files = Array.isArray(payload.files) ? payload.files : []
      let failedFiles = 0
      let failedSettings = 0
      for (let index = 0; index < Math.max(1, files.length); index += 50) {
        const result = await imgbedApi<{ failedFiles: number; settingErrors: unknown[] }>('/api/imgbed/manage/restore', { method: 'POST', body: {
          format: 'inkstone-imgbed-backup', version: 2, files: files.slice(index, index + 50), settings: index === 0 ? payload.settings : undefined,
          shares: index === 0 ? payload.shares : undefined, albums: index === 0 ? payload.albums : undefined,
          albumFiles: index === 0 ? payload.albumFiles : undefined, davDirectories: index === 0 ? payload.davDirectories : undefined,
          davProperties: index === 0 ? payload.davProperties : undefined,
        } })
        failedFiles += result.failedFiles
        failedSettings += result.settingErrors.length
      }
      if (failedFiles || failedSettings) toast({ title: t('imgbed.settings.restore_partial', { files: failedFiles, settings: failedSettings }), tone: 'warning' })
      else toast({ title: t('imgbed.settings.restore_done'), tone: 'success' })
      load()
    } catch (reason) { toast({ title: reason instanceof Error ? reason.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const load = (): void => {
    const params = new URLSearchParams({ timezoneOffset: String(new Date().getTimezoneOffset()) })
    if (startDate) params.set('trendStartDate', startDate)
    if (endDate) params.set('trendEndDate', endDate)
    setLoading(true)
    setError('')
    imgbedApi<ImgbedStatsResponse>(`/api/imgbed/manage/stats?${params.toString()}`)
      .then(setStats)
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : t('imgbed.common.error')))
      .finally(() => setLoading(false))
  }
  useEffect(load, [])
  if (!stats && loading) return <LoadingBlock label={t('imgbed.common.loading')} />
  if (!stats && error) return <Empty art="search" title={error} action={<Button loading={loading} onClick={load}>{t('imgbed.common.retry')}</Button>} />
  if (!stats) return <LoadingBlock label={t('imgbed.common.loading')} />
  return (
    <div className="flex flex-col gap-3">
      {loading && <div role="status" className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('imgbed.common.loading')}</div>}
      {error && <Empty art="search" title={error} action={<Button loading={loading} onClick={load}>{t('imgbed.common.retry')}</Button>} />}
      <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-6">
        <Metric label={t('imgbed.settings.total_files')} value={String(stats.totalFiles)} />
        <Metric label={t('imgbed.settings.total_size')} value={formatBytes(stats.totalBytes)} />
        <Metric label={t('imgbed.settings.total_views')} value={stats.totalViews.toLocaleString()} />
        <Metric label={t('imgbed.settings.total_bandwidth')} value={formatBytes(stats.totalBandwidthBytes)} />
        <Metric label={t('imgbed.library.normal')} value={String(stats.accessStats.normal)} />
        <Metric label={t('imgbed.library.blocked')} value={String(stats.accessStats.blocked)} />
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <PopularFiles title={t('imgbed.settings.popular_files')} files={stats.popularFiles} metric="views" />
        <PopularFiles title={t('imgbed.settings.top_bandwidth')} files={stats.topBandwidthFiles} metric="bandwidth" />
      </div>
      <p className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('imgbed.settings.sampling_hint')}</p>
      <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('imgbed.settings.status')}</span>
          <IconButton size="sm" label={t('imgbed.common.refresh')} onClick={load} disabled={loading}><RefreshCw size={14} /></IconButton>
        </div>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <Field label={t('imgbed.settings.trend_start')}><DatePicker label={t('imgbed.settings.trend_start')} value={startDate} onChange={setStartDate} className="h-9 md:h-7" /></Field>
          <Field label={t('imgbed.settings.trend_end')}><DatePicker label={t('imgbed.settings.trend_end')} value={endDate} onChange={setEndDate} className="h-9 md:h-7" /></Field>
          <Button size="sm" variant="secondary" loading={loading} onClick={load}>{t('imgbed.common.refresh')}</Button>
        </div>
        <CategoryDonut stats={stats.categoryStats} />
        {!stats.uploadTrend.labels.length ? <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('imgbed.settings.no_data')}</p> : (
          <>
          <div className="flex h-32 items-end gap-1">
            {stats.uploadTrend.total.map((value, index) => (
              <div key={index} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                <div className="flex h-24 w-full items-end">
                  <div className="w-full rounded-t bg-[var(--accent-soft)]" style={{ height: `${Math.max(2, value / Math.max(1, ...stats.uploadTrend.total) * 100)}%` }} title={`${stats.uploadTrend.labels[index]}: ${value}`} />
                </div>
                <span className="max-w-full truncate text-[length:var(--text-9)] text-[var(--text-quaternary)]">{stats.uploadTrend.labels[index]}</span>
              </div>
            ))}
          </div>
          <details className="mt-2 text-[length:var(--text-11)] text-[var(--text-secondary)]">
            <summary className="cursor-pointer rounded-[var(--r-sm)] px-1 py-0.5 hover:bg-[var(--bg-hover)]">{t('imgbed.settings.trend_data')}</summary>
            <div className="mt-2 max-h-48 overflow-auto rounded-[var(--r-sm)] border border-[var(--border-subtle)]">
              <table className="w-full text-left">
                <caption className="sr-only">{t('imgbed.settings.trend_data')}</caption>
                <thead className="bg-[var(--bg-sunken)] text-[var(--text-quaternary)]"><tr><th scope="col" className="p-2">{t('imgbed.settings.trend_start')}</th><th scope="col" className="p-2">{t('imgbed.settings.total_files')}</th></tr></thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">{stats.uploadTrend.labels.map((label, index) => <tr key={label}><td className="p-2">{label}</td><td className="p-2 tabular">{stats.uploadTrend.total[index]}</td></tr>)}</tbody>
              </table>
            </div>
          </details>
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <a href="/api/imgbed/manage/backup" className={buttonClass({ size: 'sm' })}>{t('imgbed.settings.export')}</a>
        <Button size="sm" variant="secondary" loading={exporting} onClick={() => void startFullExport()}>{t('imgbed.settings.export_archive')}</Button>
        <Button size="sm" variant="secondary" onClick={() => restoreRef.current?.click()}>{t('imgbed.settings.restore')}</Button>
        <input ref={restoreRef} type="file" accept="application/json,.json" hidden onChange={(event) => void restore(event)} />
      </div>
      {exporting && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-[length:var(--text-11)] text-[var(--text-secondary)]">
          <span>{exportProgress ? t('imgbed.settings.backup_progress', { done: exportProgress.completed, total: exportProgress.total }) : t('imgbed.common.loading')}</span>
          {exportProgress && exportProgress.total > 0 && (
            <div className="h-1 w-28 overflow-hidden rounded-full bg-[var(--bg-inset)]" aria-hidden="true">
              <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${Math.round(exportProgress.completed / exportProgress.total * 100)}%` }} />
            </div>
          )}
          <Button size="sm" variant="secondary" onClick={cancelExport}>{t('imgbed.settings.backup_cancel')}</Button>
        </div>
      )}
      {!exporting && exportFailures.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-[length:var(--text-11)] text-[var(--text-secondary)]">
          <span>{t('imgbed.settings.backup_failed', { count: exportFailures.length })}</span>
          <Button size="sm" variant="secondary" onClick={retryExportFailures}>{t('imgbed.settings.backup_retry')}</Button>
        </div>
      )}
    </div>
  )
}

function Metric({ label, value }: { label: string; value: string }): ReactElement {
  return <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"><div className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{label}</div><div className="mt-1 text-[length:var(--text-18)] font-semibold text-[var(--text-primary)]">{value}</div></div>
}

function PopularFiles({ title, files, metric }: { title: string; files: ImgbedStatsResponse['popularFiles']; metric: 'views' | 'bandwidth' }): ReactElement {
  return (
    <section aria-label={title} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
      <h3 className="mb-2 text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{title}</h3>
      {files.length === 0 ? <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('imgbed.settings.no_data')}</p> : (
        <ol className="space-y-1.5">
          {files.map((file, index) => (
            <li key={file.id} className="flex items-center gap-2 text-[length:var(--text-11)]">
              <span className="w-4 shrink-0 text-[var(--text-quaternary)]">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]" title={file.id}>{file.fileName}</span>
              <span className="shrink-0 tabular text-[var(--text-primary)]">{metric === 'views' ? file.viewCount.toLocaleString() : formatBytes(file.bandwidthBytes)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

const CATEGORY_LABELS: Record<string, MessageKey> = {
  images: 'imgbed.category.images', videos: 'imgbed.category.videos', audios: 'imgbed.category.audios',
  txt: 'imgbed.category.txt', documents: 'imgbed.category.documents', archives: 'imgbed.category.archives', other: 'imgbed.category.other',
}
const TOKEN_SCOPE_LABELS: Record<string, MessageKey> = {
  list: 'imgbed.token.scope_list', upload: 'imgbed.token.scope_upload', delete: 'imgbed.token.scope_delete', manage: 'imgbed.token.scope_manage',
}

function CategoryDonut({ stats }: { stats: Record<string, number> }): ReactElement {
  const dark = useThemeDark()
  const palette = chartPalette(dark)
  const entries = Object.entries(stats).filter(([, value]) => value > 0)
  const total = entries.reduce((sum, [, value]) => sum + value, 0)
  if (!total) return <p className="mb-3 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('imgbed.settings.no_data')}</p>
  const radius = 42
  const circumference = 2 * Math.PI * radius
  let offset = 0
  return (
    <div className="mb-3 flex flex-wrap items-center gap-4">
      <svg viewBox="0 0 120 120" className="size-28 shrink-0" role="img" aria-label={t('imgbed.settings.status')}>
        <circle cx="60" cy="60" r={radius} fill="none" stroke="var(--bg-inset)" strokeWidth="14" />
        {entries.map(([key, value], index) => {
          const dash = (value / total) * circumference
          const circle = <circle key={key} cx="60" cy="60" r={radius} fill="none" stroke={palette[index % palette.length]} strokeWidth="14" strokeDasharray={`${dash} ${circumference - dash}`} strokeDashoffset={-offset} transform="rotate(-90 60 60)" />
          offset += dash
          return circle
        })}
      </svg>
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[length:var(--text-11)]">
        {entries.map(([key, value], index) => (
          <li key={key} className="flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ background: palette[index % palette.length] }} />
            <span className="text-[var(--text-secondary)]">{t(CATEGORY_LABELS[key] ?? 'imgbed.public.other')}</span>
            <span className="text-[var(--text-quaternary)]">{value}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function ChannelsPanel(): ReactElement {
  const [channels, setChannels] = useState<ImgbedChannelResponse[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<ImgbedChannelResponse | null>(null)
  const [usage, setUsage] = useState<Record<string, { count: number; usedMB: number }>>({})
  const toast = useUi((state) => state.toast)
  const loadUsage = (): void => {
    imgbedApi<{ usage: { channelName: string; count: number; usedMB: number }[] }>('/api/imgbed/manage/quota')
      .then((result) => setUsage(Object.fromEntries(result.usage.map((entry) => [entry.channelName, entry]))))
      .catch((error: unknown) => {
        console.warn('[inkstone] Image bed channel quota could not be loaded', error)
        setUsage({})
      })
  }
  const load = (): void => {
    setLoading(true)
    setError('')
    imgbedApi<{ channels: ImgbedChannelResponse[] }>('/api/imgbed/channels?includeDisabled=true')
      .then((result) => setChannels(result.channels))
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : t('imgbed.common.error')))
      .finally(() => setLoading(false))
    loadUsage()
  }
  useEffect(load, [])
  const test = async (channel: ImgbedChannelResponse): Promise<void> => {
    try { const result = await imgbedApi<{ ok: boolean; message: string }>(`/api/imgbed/channels/${channel.id}/test`, { method: 'POST' }); toast({ title: result.message, tone: result.ok ? 'success' : 'danger' }) }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const remove = async (channel: ImgbedChannelResponse): Promise<void> => {
    if (!(await confirm({ title: t('imgbed.settings.delete_channel'), tone: 'danger', confirmLabel: t('imgbed.library.delete') }))) return
    try { await imgbedApi(`/api/imgbed/channels/${channel.id}`, { method: 'DELETE' }); load() }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  return (
    <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('imgbed.settings.channels')}</span>
        <Button size="sm" icon={<Plus size={13} />} onClick={() => setEditing({ id: '', type: 'telegram', name: '', config: {}, enabled: true, fixed: false, quota: { enabled: false, limitGB: null, threshold: 95 }, hasCredentials: false })}>{t('imgbed.settings.add_channel')}</Button>
      </div>
      {loading && channels && <div role="status" className="mb-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('imgbed.common.loading')}</div>}
      {error ? <Empty art="search" title={error} action={<Button size="sm" loading={loading} onClick={load}>{t('imgbed.common.retry')}</Button>} /> : !channels ? <LoadingBlock label={t('imgbed.common.loading')} /> : channels.length === 0 ? <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('imgbed.settings.no_data')}</p> : (
        <ul className="divide-y divide-[var(--border-subtle)]">
          {channels.map((channel) => {
            const displayName = channel.fixed ? imgbedChannelDisplayName(channel.name) : channel.name
            return (
            <li key={`${channel.type}:${channel.name}`} className="flex flex-wrap items-center gap-2 py-2">
              {displayName !== imgbedChannelLabel(channel.type) && <Badge tone={channel.enabled ? 'success' : 'neutral'}>{imgbedChannelLabel(channel.type)}</Badge>}
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{displayName}</span>
              {usage[channel.name] && <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('imgbed.settings.usage')} {channel.quota.limitGB
                ? t('imgbed.settings.usage_quota', { used: (usage[channel.name]!.usedMB / 1024).toFixed(2), limit: channel.quota.limitGB })
                : t('imgbed.settings.usage_value', { used: (usage[channel.name]!.usedMB / 1024).toFixed(2) })}</span>}
              {channel.quota.limitGB ? <span className="h-1 w-16 overflow-hidden rounded-full bg-[var(--bg-inset)]"><span className="block h-full rounded-full bg-[var(--accent)]" style={{ width: `${Math.min(100, (usage[channel.name]?.usedMB ?? 0) / 1024 / channel.quota.limitGB * 100)}%` }} /></span> : null}
              {channel.fixed && <Badge tone="neutral">{t('imgbed.settings.fixed')}</Badge>}
              {channel.hasCredentials && <KeyRound size={13} className="text-[var(--text-quaternary)]" role="img" aria-label={t('imgbed.settings.credentials')} />}
              <IconButton label={t('imgbed.settings.test_channel')} onClick={() => void test(channel)}><Zap size={13} /></IconButton>
              {!channel.fixed && <IconButton label={t('imgbed.settings.edit_channel')} onClick={() => setEditing(channel)}><Check size={13} /></IconButton>}
              {!channel.fixed && <IconButton label={t('imgbed.settings.delete_channel')} onClick={() => void remove(channel)}><Trash2 size={13} /></IconButton>}
            </li>
            )
          })}
        </ul>
      )}
      {editing && <ChannelDialog channel={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load() }} />}
    </div>
  )
}

const channelText = (value: unknown): string => (typeof value === 'string' ? value : '')

function ChannelDialog({ channel, onClose, onSaved }: { channel: ImgbedChannelResponse; onClose: () => void; onSaved: () => void }): ReactElement {
  const initial = channel.config as Record<string, unknown>
  const [type, setType] = useState<string>(channel.type)
  const [name, setName] = useState(channel.name)
  const [values, setValues] = useState<Record<string, string>>({
    chatId: channelText(initial.chatId),
    proxyUrl: channelText(initial.proxyUrl),
    publicUrl: channelText(initial.publicUrl),
    endpoint: channelText(initial.endpoint),
    region: channelText(initial.region) || 'auto',
    bucketName: channelText(initial.bucketName),
    cdnDomain: channelText(initial.cdnDomain),
    userAgent: channelText(initial.userAgent),
    channelId: channelText(initial.channelId),
    repo: channelText(initial.repo),
    baseUrl: channelText(initial.baseUrl),
    headers: initial.headers && typeof initial.headers === 'object' && !Array.isArray(initial.headers)
      ? JSON.stringify(initial.headers, null, 2)
      : '',
  })
  const [flags, setFlags] = useState({
    pathStyle: initial.pathStyle === true,
    isNitro: initial.isNitro === true,
    isPrivate: initial.isPrivate === true,
    createDirectory: initial.createDirectory !== false,
    directUrlEnabled: initial.directUrlEnabled === true,
  })
  const [secrets, setSecrets] = useState<Record<string, string>>({})
  const [enabled, setEnabled] = useState(channel.enabled)
  const [quotaEnabled, setQuotaEnabled] = useState(channel.quota.enabled)
  const [quotaLimit, setQuotaLimit] = useState(channel.quota.limitGB ?? 0)
  const [error, setError] = useState('')
  const [clearSecrets, setClearSecrets] = useState(false)
  const field = (key: string, label: string, options?: { password?: boolean; secret?: boolean; savedHint?: boolean }): ReactElement => (
    <Field label={label}>
      <Input
        type={options?.password ? 'password' : 'text'}
        value={options?.password || options?.secret ? (secrets[key] ?? '') : values[key] ?? ''}
        placeholder={options?.savedHint && channel.hasCredentials ? t('imgbed.channel.secret_hint') : undefined}
        onChange={(event) => options?.password || options?.secret
          ? setSecrets((current) => ({ ...current, [key]: event.target.value }))
          : setValues((current) => ({ ...current, [key]: event.target.value }))}
      />
    </Field>
  )
  const secretsFor = (kind: string): string[] => {
    if (kind === 'telegram' || kind === 'discord') return ['botToken']
    if (kind === 's3') return ['accessKeyId', 'secretAccessKey']
    if (kind === 'huggingface') return ['token']
    if (kind === 'webdav') return ['username', 'password']
    return []
  }
  const save = async (): Promise<void> => {
    try {
      const trim = (key: string): string => (values[key] ?? '').trim()
      const config: Record<string, unknown> = {}
      if (type === 'telegram') Object.assign(config, { chatId: trim('chatId'), proxyUrl: trim('proxyUrl') })
      if (type === 'cfr2') Object.assign(config, { publicUrl: trim('publicUrl'), directUrlEnabled: flags.directUrlEnabled })
      if (type === 's3') Object.assign(config, { endpoint: trim('endpoint'), region: trim('region') || 'auto', bucketName: trim('bucketName'), pathStyle: flags.pathStyle, cdnDomain: trim('cdnDomain'), userAgent: trim('userAgent'), directUrlEnabled: flags.directUrlEnabled })
      if (type === 'discord') Object.assign(config, { channelId: trim('channelId'), proxyUrl: trim('proxyUrl'), isNitro: flags.isNitro })
      if (type === 'huggingface') Object.assign(config, { repo: trim('repo'), isPrivate: flags.isPrivate })
      if (type === 'webdav') {
        Object.assign(config, { baseUrl: trim('baseUrl'), publicUrl: trim('publicUrl'), createDirectory: flags.createDirectory, directUrlEnabled: flags.directUrlEnabled })
        if (values.headers?.trim()) {
          let parsed: unknown
          try { parsed = JSON.parse(values.headers) } catch { throw new Error(t('imgbed.channel.headers_invalid')) }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.values(parsed).some((value) => typeof value !== 'string')) {
            throw new Error(t('imgbed.channel.headers_invalid'))
          }
          config.headers = parsed
        }
      }
      const names = secretsFor(type)
      const entered = names.map((key) => (secrets[key] ?? '').trim())
      const anySecret = entered.some(Boolean)
      if (!channel.id && names.length && entered.some((value) => !value)) throw new Error(t('imgbed.channel.required_fields'))
      if (channel.id && anySecret && entered.some((value) => !value)) throw new Error(t('imgbed.channel.required_fields'))
      const required = type === 'telegram' ? [values.chatId]
        : type === 's3' ? [values.bucketName]
        : type === 'discord' ? [values.channelId]
        : type === 'huggingface' ? [values.repo]
        : type === 'webdav' ? [values.baseUrl]
        : []
      if (required.some((value) => !value.trim()) || (!channel.id && names.length && !anySecret)) {
        throw new Error(t('imgbed.channel.required_fields'))
      }
      const credentials = anySecret && !clearSecrets
        ? Object.fromEntries(names.map((key, index) => [key, entered[index]!]))
        : null
      const body = {
        type, name: name.trim(), config,
        ...(credentials ? { credentials } : {}),
        ...(channel.id && clearSecrets ? { clearCredentials: true } : {}),
        enabled,
        quota: { enabled: quotaEnabled, limitGB: quotaLimit || null, threshold: channel.quota.threshold },
      }
      if (channel.id) await imgbedApi(`/api/imgbed/channels/${channel.id}`, { method: 'PUT', body })
      else await imgbedApi('/api/imgbed/channels', { method: 'POST', body })
      onSaved()
    } catch (reason) { setError(reason instanceof Error ? reason.message : t('imgbed.common.error')) }
  }
  return (
    <Modal open onClose={onClose} title={channel.id ? t('imgbed.settings.edit_channel') : t('imgbed.settings.add_channel')} width={560} footer={<div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>{t('imgbed.common.cancel')}</Button><Button type="submit" form="imgbed-channel-form">{t('imgbed.library.save')}</Button></div>}>
      <form id="imgbed-channel-form" className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void save() }}>
        {error && <div role="alert" className="text-[length:var(--text-11-5)] text-[var(--danger)]">{error}</div>}
        <Field label={t('imgbed.settings.type')}><Select value={type} onChange={(event) => setType(event.target.value)} disabled={Boolean(channel.id)}>{['telegram', 'cfr2', 's3', 'discord', 'huggingface', 'webdav'].map((item) => <option key={item} value={item}>{imgbedChannelLabel(item)}</option>)}</Select></Field>
        <Field label={t('imgbed.settings.name')}><Input value={name} onChange={(event) => setName(event.target.value)} /></Field>
        {type === 'telegram' && <>{field('chatId', t('imgbed.channel.chat_id'))}{field('proxyUrl', t('imgbed.channel.proxy_url'))}{field('botToken', t('imgbed.channel.bot_token'), { password: true })}</>}
        {type === 'cfr2' && field('publicUrl', t('imgbed.channel.public_url'))}
        {type === 's3' && <>
          {field('endpoint', t('imgbed.channel.endpoint'))}
          {field('region', t('imgbed.channel.region'))}
          {field('bucketName', t('imgbed.channel.bucket_name'))}
          {field('cdnDomain', t('imgbed.channel.cdn_domain'))}
          {field('userAgent', t('imgbed.channel.user_agent'))}
          {field('accessKeyId', t('imgbed.channel.access_key_id'), { password: true })}
          {field('secretAccessKey', t('imgbed.channel.secret_access_key'), { password: true })}
          <Field label={t('imgbed.channel.path_style')}><Switch checked={flags.pathStyle} onChange={(next) => setFlags((current) => ({ ...current, pathStyle: next }))} /></Field>
        </>}
        {type === 'discord' && <>
          {field('channelId', t('imgbed.channel.channel_id'))}
          {field('proxyUrl', t('imgbed.channel.proxy_url'))}
          {field('botToken', t('imgbed.channel.bot_token'), { password: true })}
          <Field label={t('imgbed.channel.nitro')}><Switch checked={flags.isNitro} onChange={(next) => setFlags((current) => ({ ...current, isNitro: next }))} /></Field>
        </>}
        {type === 'huggingface' && <>
          {field('repo', t('imgbed.channel.repo'))}
          {field('token', t('imgbed.channel.token'), { password: true, savedHint: true })}
          <Field label={t('imgbed.channel.private_repo')}><Switch checked={flags.isPrivate} onChange={(next) => setFlags((current) => ({ ...current, isPrivate: next }))} /></Field>
        </>}
        {(type === 'cfr2' || type === 's3' || type === 'webdav') && <Field label={t('imgbed.channel.direct_url')}><Switch checked={flags.directUrlEnabled} onChange={(next) => setFlags((current) => ({ ...current, directUrlEnabled: next }))} /></Field>}
        {type === 'webdav' && <>
          {field('baseUrl', t('imgbed.channel.base_url'))}
          {field('publicUrl', t('imgbed.channel.public_url'))}
          {field('username', t('imgbed.channel.username'), { secret: true, savedHint: true })}
          {field('password', t('imgbed.channel.password'), { password: true, savedHint: true })}
          <Field label={t('imgbed.channel.headers')}><Textarea value={values.headers ?? ''} onChange={(event) => setValues((current) => ({ ...current, headers: event.target.value }))} rows={3} className="font-mono text-[length:var(--text-11)]" /></Field>
          <Field label={t('imgbed.channel.create_directory')}><Switch checked={flags.createDirectory} onChange={(next) => setFlags((current) => ({ ...current, createDirectory: next }))} /></Field>
        </>}
        <div className="flex flex-wrap items-center gap-3">
          <Field label={t('imgbed.settings.enabled')}><Switch checked={enabled} onChange={setEnabled} /></Field>
          <Checkbox checked={quotaEnabled} onChange={setQuotaEnabled} label={t('imgbed.settings.quota')} />
        </div>
        {channel.hasCredentials && <Checkbox checked={clearSecrets} onChange={setClearSecrets} label={t('imgbed.channel.clear_credentials')} />}
        {quotaEnabled && <Field label={t('imgbed.channel.quota_limit')}><Input type="number" value={quotaLimit} onChange={(event) => setQuotaLimit(Number(event.target.value))} /></Field>}
      </form>
    </Modal>
  )
}

function ClientConfigExport(): ReactElement {
  const [channel, setChannel] = useState('cfr2')
  const [testing, setTesting] = useState(false)
  const [testUrl, setTestUrl] = useState('')
  const [testError, setTestError] = useState('')
  const toast = useUi((state) => state.toast)
  const testUpload = async (): Promise<void> => {
    const token = await prompt({ title: t('imgbed.settings.client_token'), description: t('imgbed.settings.client_test_token_hint') })
    if (!token?.trim()) return
    setTesting(true)
    setTestError('')
    setTestUrl('')
    try {
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6nKsAAAAASUVORK5CYII='), (character) => character.charCodeAt(0))
      const form = new FormData()
      form.append('file', new Blob([bytes], { type: 'image/png' }), 'inkstone-test.png')
      const response = await fetch(uploadUrl(location.origin, channel), { method: 'POST', headers: { Authorization: `Bearer ${token.trim()}`, [CLIENT_HEADER]: '1' }, body: form })
      const body = await response.json().catch(() => null) as { src?: string; url?: string; error?: { message?: string } }[] | { error?: { message?: string } } | null
      if (!response.ok) throw new Error((body as { error?: { message?: string } } | null)?.error?.message ?? t('imgbed.common.error'))
      const result = (body as { url?: string; src?: string }[])[0]
      if (!result?.url && !result?.src) throw new Error(t('imgbed.common.error'))
      setTestUrl(result.url ?? result.src!)
      toast({ title: t('imgbed.settings.client_test_success'), tone: 'success' })
    } catch (error) {
      setTestError(error instanceof Error ? error.message : t('imgbed.common.error'))
    } finally { setTesting(false) }
  }
  const exportConfig = async (kind: 'picgo' | 'piclist' | 'piclist-webdav' | 'sharex' | 'upic' | 'mweb'): Promise<void> => {
    const username = kind === 'piclist-webdav' ? await prompt({ title: t('imgbed.settings.webdav_user') }) : null
    if (kind === 'piclist-webdav' && username === null) return
    const password = kind === 'piclist-webdav' ? await prompt({ title: t('imgbed.settings.webdav_password') }) : null
    if (kind === 'piclist-webdav' && password === null) return
    if (kind === 'piclist-webdav' && (!username?.trim() || !password)) {
      toast({ title: t('imgbed.error.required'), tone: 'danger' })
      return
    }
    const token = kind === 'piclist-webdav' ? '' : await prompt({ title: t('imgbed.settings.client_token'), description: t('imgbed.settings.client_token_hint') })
    if (kind !== 'piclist-webdav' && !token?.trim()) return
    const config = kind === 'picgo' ? picgoConfig(location.origin, token!.trim(), channel)
      : kind === 'piclist' ? picListConfig(location.origin, token!.trim(), channel)
        : kind === 'piclist-webdav' ? picListWebdavConfig(location.origin, username!, password!, '')
          : kind === 'sharex' ? sharexConfig(location.origin, token!.trim(), channel)
            : kind === 'mweb' ? mwebConfig(location.origin, token!.trim(), channel)
              : upicConfig(location.origin, token!.trim(), channel)
    const name = kind === 'picgo' ? 'inkstone-picgo.json' : kind === 'piclist' ? 'inkstone-piclist.json'
      : kind === 'piclist-webdav' ? 'inkstone-piclist-webdav.json' : kind === 'sharex' ? 'inkstone.sxcu' : kind === 'mweb' ? 'inkstone-mweb.json' : 'inkstone-upic.json'
    downloadBlob(name, new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' }))
    toast({ title: t('imgbed.settings.client_exported'), tone: 'success' })
  }
  return (
    <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field label={t('imgbed.upload.channel')}><Select value={channel} onChange={(event) => setChannel(event.target.value)}>{['cfr2', 's3', 'telegram', 'discord', 'huggingface', 'webdav'].map((item) => <option key={item} value={item}>{imgbedChannelLabel(item)}</option>)}</Select></Field>
        <Button variant="secondary" onClick={() => void exportConfig('picgo')}>{t('imgbed.settings.export_picgo')}</Button>
        <Button variant="secondary" onClick={() => void exportConfig('piclist')}>{t('imgbed.settings.export_piclist')}</Button>
        <Button variant="secondary" onClick={() => void exportConfig('piclist-webdav')}>{t('imgbed.settings.export_piclist_webdav')}</Button>
        <Button variant="secondary" onClick={() => void exportConfig('sharex')}>{t('imgbed.settings.export_sharex')}</Button>
        <Button variant="secondary" onClick={() => void exportConfig('mweb')}>{t('imgbed.settings.export_mweb')}</Button>
        <Button variant="secondary" onClick={() => void exportConfig('upic')}>{t('imgbed.settings.export_upic')}</Button>
        <Button variant="secondary" loading={testing} onClick={() => void testUpload()}>{t('imgbed.settings.client_test')}</Button>
      </div>
      {testError ? <p role="alert" className="mt-2 text-[length:var(--text-12)] text-[var(--danger)]">{testError}</p> : null}
      {testUrl ? <div className="mt-2 flex flex-wrap items-center gap-2"><Input readOnly value={testUrl} aria-label={t('imgbed.settings.client_test_result')} className="min-w-0 flex-1" /><Button size="sm" variant="secondary" icon={<Copy size={13} />} onClick={() => void copyText(testUrl).then((ok) => toast({ title: t(ok ? 'imgbed.upload.copied' : 'imgbed.common.error'), tone: ok ? 'success' : 'danger' }))}>{t('imgbed.upload.copy')}</Button></div> : null}
      {(() => {
        const endpoint = uploadUrl(location.origin, channel)
        const headers = `'Authorization': 'Bearer YOUR_TOKEN', '${CLIENT_HEADER}': '1'`
        const examples = [
          {
            title: t('imgbed.settings.example_curl'),
            code: `curl -X POST '${endpoint}' \\\n  -H 'Authorization: Bearer YOUR_TOKEN' \\\n  -H '${CLIENT_HEADER}: 1' \\\n  -F 'file=@./image.png'`,
          },
          {
            title: t('imgbed.settings.example_fetch'),
            code: `const form = new FormData()\nform.append('file', file)\nconst response = await fetch('${endpoint}', {\n  method: 'POST',\n  headers: { ${headers} },\n  body: form,\n})\nconst [result] = await response.json()`,
          },
          {
            title: t('imgbed.settings.example_chunk'),
            code: `const init = await fetch('/api/imgbed/uploads/init', {\n  method: 'POST',\n  headers: { ${headers}, 'Content-Type': 'application/json' },\n  body: JSON.stringify({ fileName: file.name, fileType: file.type, size: file.size, folder: 'uploads', nameType: 'origin', channel: '${channel}' }),\n}).then(r => r.json())\nfor (let index = 0; index < init.totalParts; index++) {\n  const part = file.slice(index * init.partSize, (index + 1) * init.partSize)\n  await fetch('/api/imgbed/uploads/' + init.uploadId + '/parts/' + index, {\n    method: 'PUT', headers: { ${headers} }, body: part,\n  })\n}\nconst result = await fetch('/api/imgbed/uploads/' + init.uploadId + '/complete', {\n  method: 'POST', headers: { ${headers} },\n}).then(r => r.json())`,
          },
          {
            title: t('imgbed.settings.example_manage'),
            code: `await fetch('/api/imgbed/manage/files/move', {\n  method: 'POST', headers: { ${headers}, 'Content-Type': 'application/json' },\n  body: JSON.stringify({ ids: ['FILE_ID'], dist: 'archive' }),\n})\nawait fetch('/api/imgbed/manage/files/delete', {\n  method: 'POST', headers: { ${headers}, 'Content-Type': 'application/json' },\n  body: JSON.stringify({ ids: ['FILE_ID'] }),\n})`,
          },
        ]
        return <details className="mt-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-3">
          <summary className="cursor-pointer text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('imgbed.settings.api_examples')}</summary>
          <p className="mt-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('imgbed.settings.example_errors')}</p>
          <div className="mt-2 space-y-3">{examples.map((example) => <section key={example.title} className="space-y-1">
            <div className="flex items-center justify-between gap-2"><h3 className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">{example.title}</h3><Button size="sm" variant="secondary" icon={<Copy size={12} />} onClick={() => void copyText(example.code).then((ok) => toast({ title: ok ? t('imgbed.upload.copied') : t('imgbed.common.error'), tone: ok ? 'success' : 'danger' }))}>{t('imgbed.upload.copy')}</Button></div>
            <pre className="overflow-auto rounded-[var(--r-sm)] bg-[var(--bg-inset)] p-2 text-[length:var(--text-10-5)] text-[var(--text-secondary)]"><code>{example.code}</code></pre>
          </section>)}</div>
        </details>
      })()}

    </div>
  )
}

function TokensPanel(): ReactElement {
  const [tokens, setTokens] = useState<ImgbedToken[] | null>(null)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<string[]>(['upload'])
  const [expiresDays, setExpiresDays] = useState('')
  const [created, setCreated] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [formError, setFormError] = useState('')
  const toast = useUi((state) => state.toast)
  const load = (): void => {
    setLoadError('')
    imgbedApi<{ tokens: ImgbedToken[] }>('/api/imgbed/tokens')
      .then((result) => setTokens(result.tokens))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : t('imgbed.common.error')
        setLoadError(message)
        toast({ title: message, tone: 'danger' })
      })
  }
  useEffect(load, [])
  const create = async (): Promise<void> => {
    const trimmedName = name.trim()
    const days = Number(expiresDays)
    if (!trimmedName) { setFormError(t('imgbed.error.required')); return }
    if (!scopes.length) { setFormError(t('imgbed.error.scope_required')); return }
    if (expiresDays && (!Number.isInteger(days) || days < 1 || days > 3650)) {
      setFormError(t('imgbed.settings.token_expires_invalid'))
      return
    }
    setBusy(true)
    setFormError('')
    try {
      const expiresAt = expiresDays ? Date.now() + days * 86_400_000 : null
      const result = await imgbedApi<{ token: string }>('/api/imgbed/tokens', { method: 'POST', body: { name: trimmedName, scopes, expiresAt } })
      setCreated(result.token)
      setCreating(false)
      setName('')
      setExpiresDays('')
      load()
    } catch (error) {
      setFormError(error instanceof Error ? error.message : t('imgbed.common.error'))
    } finally { setBusy(false) }
  }
  const remove = async (id: string): Promise<void> => {
    if (!(await confirm({ title: t('imgbed.settings.delete_token'), tone: 'danger', confirmLabel: t('imgbed.library.delete') }))) return
    await imgbedApi(`/api/imgbed/tokens/${id}`, { method: 'DELETE' }).then(load).catch(() => toast({ title: t('imgbed.common.error'), tone: 'danger' }))
  }
  return (
    <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('imgbed.settings.tokens')}</span>
        <Button size="sm" icon={<Plus size={13} />} onClick={() => setCreating(true)}>{t('imgbed.settings.create_token')}</Button>
      </div>
      {created && <div className="mb-2 flex items-start gap-2 rounded bg-[var(--bg-inset)] p-2 font-mono text-[length:var(--text-11)] text-[var(--text-primary)]"><span className="min-w-0 flex-1 break-all">{t('imgbed.settings.token_created')}<br />{created}</span><IconButton label={t('imgbed.upload.copy')} onClick={() => void copyText(created).then((ok) => toast({ title: t(ok ? 'imgbed.upload.copied' : 'imgbed.common.error'), tone: ok ? 'success' : 'danger' }))}><Copy size={13} /></IconButton><IconButton label={t('imgbed.common.close')} onClick={() => setCreated('')}><X size={13} /></IconButton></div>}
      {loadError ? <Empty art="search" title={loadError} action={<Button size="sm" onClick={load}>{t('imgbed.common.retry')}</Button>} /> : !tokens ? <LoadingBlock label={t('imgbed.common.loading')} /> : tokens.length === 0 ? <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('imgbed.settings.no_data')}</p> : (
        <ul className="divide-y divide-[var(--border-subtle)]">
          {tokens.map((token) => (
            <li key={token.id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{token.name}</span>
              <span className="font-mono text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{token.prefix}…</span>
              <Badge tone="neutral">{token.scopes.map((scope) => t(`imgbed.token.scope_${scope}`)).join(' ')}</Badge>
              <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{token.owner}</span>
              <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]" title={token.lastUsedAt ? new Date(token.lastUsedAt).toLocaleString() : ''}>{token.expiresAt ? new Date(token.expiresAt).toLocaleDateString() : t('imgbed.settings.token_never_expires')}</span>
              <IconButton label={t('imgbed.library.delete')} onClick={() => void remove(token.id)}><Trash2 size={13} /></IconButton>
            </li>
          ))}
        </ul>
      )}
      <Modal open={creating} onClose={() => { setCreating(false); setFormError('') }} title={t('imgbed.settings.create_token')} width={420} footer={<div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => { setCreating(false); setFormError('') }}>{t('imgbed.common.cancel')}</Button><Button type="submit" form="imgbed-token-form" loading={busy}>{t('imgbed.settings.create_token')}</Button></div>}>
        <form id="imgbed-token-form" className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void create() }}>
          {formError ? <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{formError}</p> : null}
          <Field label={t('imgbed.settings.token_name')}><Input required maxLength={80} invalid={Boolean(formError) && !name.trim()} value={name} onChange={(event) => setName(event.target.value)} /></Field>
          <Field label={t('imgbed.settings.token_expires_days')}><Input type="number" min={1} max={3650} value={expiresDays} onChange={(event) => setExpiresDays(event.target.value)} /></Field>
          <Field label={t('imgbed.settings.token_scopes')}>
            <div className="flex flex-wrap gap-2">{['list', 'upload', 'delete', 'manage'].map((scope) => <Checkbox key={scope} checked={scopes.includes(scope)} onChange={(next) => setScopes((current) => next ? [...current, scope] : current.filter((item) => item !== scope))} label={t(TOKEN_SCOPE_LABELS[scope] ?? 'imgbed.public.other')} />)}</div>
          </Field>
        </form>
      </Modal>
    </div>
  )
}
