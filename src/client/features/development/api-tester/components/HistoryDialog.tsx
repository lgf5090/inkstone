import { useEffect, useMemo, useState } from 'react'
import { History as HistoryIcon, Pin, PinOff, Search, Trash2 } from 'lucide-react'
import { newApiTesterId } from '@shared/development/api-tester/ids'
import type { HistoryEntry } from '@shared/development/api-tester/types'
import { Modal, confirm } from '../../../../components/overlay'
import { LoadingBlock } from '../../../../components/feedback'
import { Button, IconButton } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { t } from '../../../../lib/i18n'
import { cn } from '../../../../lib/cn'
import { useUi } from '../../../../store/ui'
import { clearHistory as clearHistoryRemote, deleteHistory as deleteHistoryRemote, setHistoryPinned as setHistoryPinnedRemote } from '../api'
import { useApiTesterStore } from '../store'
import { STATUS_BORDER_CLASS, STATUS_TEXT_CLASS, statusTone } from '../lib/status-tone'

export function HistoryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const history = useApiTesterStore((s) => s.state.history)
  const workspaceId = useApiTesterStore((s) => s.activeWorkspaceId)
  const addNode = useApiTesterStore((s) => s.addNode)
  const clearLocal = useApiTesterStore((s) => s.clearHistoryLocal)
  const removeLocal = useApiTesterStore((s) => s.removeHistoryEntry)
  const setPinnedLocal = useApiTesterStore((s) => s.setHistoryPinnedLocal)
  const loadHistory = useApiTesterStore((s) => s.loadHistory)
  const historyLoading = useApiTesterStore((s) => s.historyLoading)
  const historyError = useApiTesterStore((s) => s.historyError)
  const [query, setQuery] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [pinningId, setPinningId] = useState<string | null>(null)
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return history
    return history.filter((entry) => `${entry.method} ${entry.url} ${entry.name} ${entry.status}`.toLowerCase().includes(needle))
  }, [history, query])

  // History no longer rides along with the workspace state: it is read when the dialog needs it.
  useEffect(() => {
    if (open) void loadHistory()
  }, [open, loadHistory, workspaceId])

  const restore = (entry: HistoryEntry) => {
    addNode({
      id: newApiTesterId(),
      type: 'request',
      kind: entry.kind,
      name: `${entry.name} (${t('development.apitester.restored')})`,
      parentId: null,
      tags: [...entry.tags],
      // Deep-copy the stored request so later edits in the restored node can never mutate the
      // history snapshot (nested auth/oauth2/body/form fields would otherwise be shared).
      request: structuredClone(entry.request),
      updatedAt: Date.now(),
    })
    // The stored row had its credentials removed on the way in, so say so rather than hand back a
    // request that silently will not authenticate.
    useUi.getState().toast({ title: t('development.apitester.history_restored_without_credentials'), tone: 'warning' })
    onClose()
  }

  const removeEntry = async (entry: HistoryEntry) => {
    if (deletingId) return
    const ok = await confirm({
      title: t('development.apitester.history_delete'),
      description: t('development.apitester.history_delete_confirm'),
      tone: 'danger',
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
    })
    if (!ok || !workspaceId) return
    setDeletingId(entry.id)
    try {
      await deleteHistoryRemote(workspaceId, entry.id)
      removeLocal(entry.id)
    } catch (error) {
      console.warn('[inkstone] API Tester history entry could not be deleted', error)
      useUi.getState().toast({ title: t('development.apitester.history_delete_failed'), tone: 'danger' })
    } finally {
      setDeletingId(null)
    }
  }

  const togglePin = async (entry: HistoryEntry) => {
    if (pinningId || !workspaceId) return
    const pinned = !entry.pinned
    setPinningId(entry.id)
    try {
      await setHistoryPinnedRemote(workspaceId, entry.id, pinned)
      setPinnedLocal(entry.id, pinned)
    } catch (error) {
      console.warn('[inkstone] API Tester history pin could not be changed', error)
      useUi.getState().toast({ title: t('development.apitester.history_pin_failed'), tone: 'danger' })
    } finally {
      setPinningId(null)
    }
  }

  const clear = async () => {
    const ok = await confirm({
      title: t('development.apitester.clear_history'),
      description: t('development.apitester.clear_history_confirm'),
      tone: 'danger',
      confirmLabel: t('common.clear'),
      cancelLabel: t('common.cancel'),
    })
    if (!ok) return
    clearLocal()
    void clearHistoryRemote(workspaceId).catch((error) => {
      console.warn('[inkstone] API Tester history could not be cleared', error)
      useUi.getState().toast({ title: t('development.apitester.history_clear_failed'), tone: 'danger' })
    })
  }

  return (
    <Modal open={open} onClose={onClose} title={t('development.apitester.history_title', { count: history.length })} width={680}>
      <div className="space-y-1">
        <div className="flex justify-end">
          <Button size="sm" variant="ghost" className="gap-1 text-[var(--danger)]" disabled={history.length === 0} onClick={() => void clear()}>
            <Trash2 size={13} /> {t('development.apitester.clear_history')}
          </Button>
        </div>
        {history.length > 0 && (
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('development.apitester.search_history')}
            aria-label={t('development.apitester.search_history')}
            leading={<Search size={12} aria-hidden="true" />}
            density="sm"
            className="text-[length:var(--text-11-5)]"
          />
        )}
        {historyError ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center text-[length:var(--text-12)] text-[var(--danger)]">
            <p className="max-w-[420px] break-words">{t('development.apitester.load_failed', { msg: historyError })}</p>
            <Button size="sm" variant="secondary" onClick={() => void loadHistory()}>
              {t('development.apitester.retry')}
            </Button>
          </div>
        ) : historyLoading && history.length === 0 ? (
          <LoadingBlock label={t('development.apitester.loading')} />
        ) : history.length === 0 ? (
          <p className="py-8 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.apitester.history_empty')}</p>
        ) : visible.length === 0 ? (
          <p className="py-8 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.apitester.no_match_found')}</p>
        ) : (
          <div className="max-h-[var(--overlay-body-max-h)] overflow-y-auto overscroll-contain">
            {visible.map((entry) => (
              <div key={entry.id} className="flex items-center gap-1 rounded-[var(--r-sm)] pr-1 hover:bg-[var(--bg-hover)]">
                <button
                  type="button"
                  onClick={() => restore(entry)}
                  title={t('development.apitester.restore_history')}
                  aria-label={`${t('development.apitester.restore_history')}: ${entry.method} ${entry.url || entry.name} (${entry.status})`}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-left text-[length:var(--text-11-5)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                >
                  <span className="w-12 shrink-0 font-mono text-[length:var(--text-10)] font-semibold text-[var(--text-secondary)]">{entry.method}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[var(--text-primary)]">{entry.url || entry.name}</span>
                  <span className={cn('shrink-0 rounded border px-1 font-mono text-[length:var(--text-10)]', STATUS_TEXT_CLASS[statusTone(entry.status)], STATUS_BORDER_CLASS[statusTone(entry.status)])}>{entry.status}</span>
                  <span className="shrink-0 text-[var(--text-tertiary)]">{entry.durationMs} {t('development.apitester.ms')}</span>
                  <span className="shrink-0 text-[var(--text-quaternary)]">{new Date(entry.ts).toLocaleTimeString()}</span>
                </button>
                <IconButton
                  label={`${t(entry.pinned ? 'development.apitester.history_unpin' : 'development.apitester.history_pin')}: ${entry.method} ${entry.url || entry.name}`}
                  size="sm"
                  aria-pressed={Boolean(entry.pinned)}
                  disabled={pinningId === entry.id}
                  onClick={() => void togglePin(entry)}
                  className={entry.pinned ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]'}
                >
                  {entry.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                </IconButton>
                <IconButton
                  label={`${t('development.apitester.history_delete')}: ${entry.method} ${entry.url || entry.name}`}
                  size="sm"
                  disabled={deletingId === entry.id}
                  onClick={() => void removeEntry(entry)}
                  className="text-[var(--text-tertiary)] hover:text-[var(--danger)]"
                >
                  <Trash2 size={13} />
                </IconButton>
              </div>
            ))}
          </div>
        )}
        <p className="flex items-center gap-1 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]"><HistoryIcon size={11} /> {t('development.apitester.history_hint')}</p>
      </div>
    </Modal>
  )
}
