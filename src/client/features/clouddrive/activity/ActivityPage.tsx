import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import type { MessageKey } from '@shared/locales/en-US'
import { localeTag, t } from '../../../lib/i18n'
import { Button, Spinner } from '../../../components/primitives'
import { useUi } from '../../../store/ui'
import { cloudDriveErrorKey, request, type CloudDriveActivity } from '../api'
import { ct, type CloudDriveMessageKey } from '../media-i18n'

interface ActivityRow {
  id: string
  action: string
  target_path: string
  severity: 'info' | 'warning'
  detail: string
  created_at: number
}

interface ActivityResponse {
  activities: ActivityRow[]
  cursor: string | null
  alerts: number
}

const ACTION_LABELS: Readonly<Record<string, MessageKey | undefined>> = {
  folder: 'clouddrive.activity.action.folder',
  upload: 'clouddrive.activity.action.upload',
  upload_skip: 'clouddrive.activity.action.upload_skip',
  upload_dedupe: 'clouddrive.activity.action.upload_dedupe',
  delete: 'clouddrive.activity.action.delete',
  purge: 'clouddrive.activity.action.purge',
  backup: 'clouddrive.activity.action.backup',
  snapshot_create: 'clouddrive.activity.action.snapshot_create',
  snapshot_restore: 'clouddrive.activity.action.snapshot_restore',
  snapshot_delete: 'clouddrive.activity.action.snapshot_delete',
}

function describeError(error: unknown): string {
  return ct(cloudDriveErrorKey(error) as CloudDriveMessageKey)
}

function toActivity(row: ActivityRow): CloudDriveActivity {
  return {
    id: row.id,
    action: row.action,
    targetPath: row.target_path,
    severity: row.severity,
    detail: row.detail,
    createdAt: row.created_at,
  }
}

function fetchActivities(alerts: boolean, cursor: string | null): Promise<ActivityResponse> {
  const params = new URLSearchParams()
  if (alerts) params.set('alerts', '1')
  if (cursor) params.set('cursor', cursor)
  const query = params.toString()
  return request<ActivityResponse>(`/api/clouddrive/activity${query ? `?${query}` : ''}`)
}

function targetLabel(item: CloudDriveActivity): string {
  if (item.targetPath === '/') return t('clouddrive.activity.target.drive_root')
  if (item.targetPath === '/trash') return t('clouddrive.activity.target.trash')
  if (!item.targetPath.startsWith('/') && /^[a-zA-Z0-9_-]+(?:,[a-zA-Z0-9_-]+)*$/.test(item.targetPath)) {
    return t('clouddrive.activity.target.items', { count: item.targetPath.split(',').length })
  }
  return item.targetPath || '—'
}

function detailLabel(item: CloudDriveActivity): string {
  if (['backup', 'snapshot_create', 'snapshot_delete'].includes(item.action) && /^[a-zA-Z0-9_-]+$/.test(item.detail)) return ''
  if (item.detail === 'Unusual number of destructive file operations in the last hour') {
    return t('clouddrive.activity.detail.destructive_burst')
  }
  if (item.action === 'snapshot_restore') {
    const match = item.detail.match(/^.*:(\d+):(\d+)$/)
    if (match) return t('clouddrive.activity.detail.restore', { restored: match[1], skipped: match[2] })
  }
  return item.detail
}

export function ActivityPage() {
  const toast = useUi((state) => state.toast)
  const requestSequence = useRef(0)
  const [items, setItems] = useState<CloudDriveActivity[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [alerts, setAlerts] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [onlyAlerts, setOnlyAlerts] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState('')
  const dateFormatter = useMemo(() => new Intl.DateTimeFormat(localeTag(), { dateStyle: 'medium', timeStyle: 'short' }), [])

  const load = useCallback(async () => {
    const sequence = ++requestSequence.current
    setStatus('loading')
    setError('')
    setLoadingMore(false)
    setLoadMoreError('')
    try {
      const result = await fetchActivities(onlyAlerts, null)
      if (sequence !== requestSequence.current) return
      setItems(result.activities.map(toActivity))
      setCursor(result.cursor)
      setAlerts(result.alerts)
      setStatus('ready')
    } catch (caught) {
      if (sequence !== requestSequence.current) return
      setError(describeError(caught))
      setStatus('error')
    }
  }, [onlyAlerts])

  useEffect(() => { void load() }, [load])

  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore) return
    const sequence = ++requestSequence.current
    setLoadingMore(true)
    setLoadMoreError('')
    try {
      const result = await fetchActivities(onlyAlerts, cursor)
      if (sequence !== requestSequence.current) return
      setItems((current) => {
        const seen = new Set(current.map((item) => item.id))
        return [...current, ...result.activities.map(toActivity).filter((item) => !seen.has(item.id))]
      })
      setCursor(result.cursor)
      setAlerts(result.alerts)
    } catch (caught) {
      if (sequence !== requestSequence.current) return
      const message = describeError(caught)
      setLoadMoreError(message)
      toast({ title: t('clouddrive.activity.load_more_failed'), description: message, tone: 'danger' })
    } finally {
      if (sequence === requestSequence.current) setLoadingMore(false)
    }
  }, [cursor, onlyAlerts, loadingMore, toast])

  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <h1 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">{t('clouddrive.activity.title')}</h1>
          <p className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('clouddrive.activity.description')}</p>
        </div>
        <Button size="sm" variant={onlyAlerts ? 'primary' : 'secondary'} onClick={() => setOnlyAlerts((value) => !value)}>
          <AlertTriangle size={13} /> {t('clouddrive.activity.alerts', { count: alerts })}
        </Button>
        <Button size="sm" variant="ghost" disabled={status === 'loading'} onClick={() => void load()}><RefreshCw size={13} /> {t('clouddrive.toolbar.refresh')}</Button>
      </div>
      {status === 'loading' && <div className="flex h-32 items-center justify-center"><Spinner /></div>}
      {status === 'error' && <div role="alert" className="p-6 text-center"><p className="text-[var(--danger)]">{error}</p><Button className="mt-3" onClick={() => void load()}>{t('clouddrive.retry')}</Button></div>}
      {status === 'ready' && items.length === 0 && <p className="rounded-[var(--r-lg)] border border-dashed border-[var(--border-subtle)] p-8 text-center text-[var(--text-tertiary)]">{t('clouddrive.activity.empty')}</p>}
      {status === 'ready' && items.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
              <span className={item.severity === 'warning' ? 'text-[var(--warning)]' : 'text-[var(--accent)]'}>{t(ACTION_LABELS[item.action] ?? 'clouddrive.activity.action.other')}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[var(--text-11)]" title={item.targetPath}>{targetLabel(item)}</span>
              {detailLabel(item) && <span className="text-[var(--text-11)] text-[var(--text-tertiary)]">{detailLabel(item)}</span>}
              <time className="text-[length:var(--text-10)] text-[var(--text-tertiary)]" dateTime={new Date(item.createdAt).toISOString()}>{dateFormatter.format(item.createdAt)}</time>
            </li>
          ))}
        </ul>
      )}
      {status === 'ready' && cursor && (
        <div className="mt-3 flex flex-col items-center gap-2">
          <Button size="sm" variant="secondary" loading={loadingMore} onClick={() => void loadMore()}>{t('clouddrive.activity.load_more')}</Button>
          {loadMoreError && <p role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{loadMoreError} · {t('clouddrive.retry')}</p>}
        </div>
      )}
    </div>
  )
}
