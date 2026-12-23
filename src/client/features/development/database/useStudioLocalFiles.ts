/** Database studio local database file state and open, save, and download actions. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '../../../lib/i18n'
import { confirm } from '../../../components/overlay'
import { downloadBlob } from './export-utils'
import { NEW_LOCAL_NAME } from './studio-app-support'
import {
  createLocalSqliteFile,
  listRecentLocalSqliteFiles,
  openLocalSqliteFile,
  openRecentLocalSqliteFile,
  pickLocalSqliteSaveHandle,
  removeRecentLocalSqliteFile,
  type LocalSqliteOpenFile,
  type LocalSqliteRecent,
  type LocalSqliteSaveResult,
  type StudioDriver,
} from './drivers'
import type { StudioSelection } from './types'

interface StudioLocalFilesParams {
  selection: StudioSelection | null
  driver: StudioDriver | null
  setSelection: React.Dispatch<React.SetStateAction<StudioSelection | null>>
  setMobileSidebarOpen: (open: boolean) => void
  setDialogOpen: (open: boolean) => void
  notify: (title: string, description?: string, tone?: 'default' | 'success' | 'warning' | 'danger') => void
  notifyError: (message: string) => void
  confirmDiscardLocal: () => Promise<boolean>
  sessionKeyRef: { current: string | null }
  sessionRestoredRef: { current: string | null }
}

export function useStudioLocalFiles({
  selection,
  driver,
  setSelection,
  setMobileSidebarOpen,
  setDialogOpen,
  notify,
  notifyError,
  confirmDiscardLocal,
  sessionKeyRef,
  sessionRestoredRef,
}: StudioLocalFilesParams) {
  const [localFile, setLocalFile] = useState<LocalSqliteOpenFile | null>(null)
  const [localEpoch, setLocalEpoch] = useState(0)
  const [recentLocalFiles, setRecentLocalFiles] = useState<LocalSqliteRecent[]>([])
  const [recentLocalLoading, setRecentLocalLoading] = useState(true)
  const [recentLocalError, setRecentLocalError] = useState<string | null>(null)
  const [localSaving, setLocalSaving] = useState(false)
  const [localDirty, setLocalDirty] = useState(false)
  const localFileRef = useRef<LocalSqliteOpenFile | null>(null)
  const recentRequestSeq = useRef(0)
  const localOpenSeq = useRef(0)

  const refreshRecentLocal = useCallback(async () => {
    const request = ++recentRequestSeq.current
    setRecentLocalLoading(true)
    try {
      const recent = await listRecentLocalSqliteFiles()
      if (request !== recentRequestSeq.current) return
      setRecentLocalFiles(recent)
      setRecentLocalError(null)
    } catch (error) {
      if (request !== recentRequestSeq.current) return
      const message = error instanceof Error ? error.message : String(error)
      setRecentLocalFiles([])
      setRecentLocalError(message)
    } finally {
      if (request === recentRequestSeq.current) setRecentLocalLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshRecentLocal()
  }, [refreshRecentLocal])

  const activateLocalFile = (opened: LocalSqliteOpenFile) => {
    localFileRef.current = opened
    setLocalFile(opened)
    setSelection({ kind: 'local', name: opened.name, ...(opened.file ? { file: opened.file } : {}) })
    setLocalEpoch((epoch) => epoch + 1)
    setMobileSidebarOpen(false)
    setDialogOpen(false)
    if (opened.notice) notify(opened.name, opened.notice, 'warning')
    void refreshRecentLocal()
  }

  const handleRemoveRecentLocal = (id: string) => {
    void (async () => {
      const name = recentLocalFiles.find((entry) => entry.id === id)?.name ?? id
      const ok = await confirm({
        title: t('development.database.local.remove_recent_title', { name }),
        description: t('development.database.local.remove_recent_description'),
        confirmLabel: t('development.database.local.remove_recent'),
        tone: 'danger',
      })
      if (!ok) return
      try {
        await removeRecentLocalSqliteFile(id)
        await refreshRecentLocal()
        notify(t('development.database.local.remove_recent_done'), undefined, 'success')
      } catch (error) {
        notifyError(error instanceof Error ? error.message : String(error))
      }
    })()
  }

  const handleLocalFile = (file: File, handle?: FileSystemFileHandle) => {    void (async () => {
      const request = ++localOpenSeq.current
      if (!(await confirmDiscardLocal())) return
      try {
        const opened = await openLocalSqliteFile(file, handle)
        if (request === localOpenSeq.current) activateLocalFile(opened)
      } catch (error) {
        if (request === localOpenSeq.current) notifyError(error instanceof Error ? error.message : String(error))
      }
    })()
  }

  const handleNewLocal = () => {
    void (async () => {
      const request = ++localOpenSeq.current
      if (!(await confirmDiscardLocal())) return
      try {
        const opened = await createLocalSqliteFile(NEW_LOCAL_NAME)
        if (request === localOpenSeq.current) activateLocalFile(opened)
      } catch (error) {
        if (request === localOpenSeq.current) notifyError(error instanceof Error ? error.message : String(error))
      }
    })()
  }

  const handleRecentLocal = (id: string) => {
    void (async () => {
      const request = ++localOpenSeq.current
      if (!(await confirmDiscardLocal())) return
      try {
        const opened = await openRecentLocalSqliteFile(id)
        if (request === localOpenSeq.current) activateLocalFile(opened)
      } catch (error) {
        if (request === localOpenSeq.current) notifyError(error instanceof Error ? error.message : String(error))
      }
    })()
  }


  const applyLocalSave = (result: LocalSqliteSaveResult) => {
    const current = localFileRef.current
    const changed = current !== null && result.dirty !== true && (
      current.name !== result.name
      || current.opfsId !== result.opfsId
      || current.handle !== result.handle
    )
    if (changed) {
      // The in-memory database stays the live source; only its persistence pointers change. The
      // driver is rebound instead of recreated, so tabs, drafts and scroll state survive Save As.
      const next: LocalSqliteOpenFile = {
        name: result.name,
        ...(result.opfsId ? { opfsId: result.opfsId } : {}),
        ...(result.handle ? { handle: result.handle } : {}),
        recent: result,
      }
      localFileRef.current = next
      setLocalFile(next)
      driver?.rebindStorage?.({
        ...(result.opfsId ? { opfsId: result.opfsId } : {}),
        ...(result.handle ? { handle: result.handle } : {}),
      })
      setSelection((active) => (active?.kind === 'local' ? { ...active, name: next.name } : active))
      // Save As changes the persistence identity, so the next visit must find the session there.
      const nextSessionKey = `local:${result.opfsId ?? next.name}`
      sessionKeyRef.current = nextSessionKey
      sessionRestoredRef.current = nextSessionKey
    }
    const recent: LocalSqliteRecent = {
      id: result.id,
      name: result.name,
      size: result.size,
      updatedAt: result.updatedAt,
      storage: result.storage,
    }
    setRecentLocalFiles((entries) => [recent, ...entries.filter((entry) => entry.id !== recent.id)])
    setLocalDirty(result.dirty ?? false)
    void refreshRecentLocal()
  }

  const handleSaveLocal = async () => {
    if (selection?.kind !== 'local' || !driver?.save) return
    setLocalSaving(true)
    try {
      const result = await driver.save()
      applyLocalSave(result)
      notify(t('common.save'), undefined, 'success')
    } catch (error) {
      notifyError(error instanceof Error ? error.message : String(error))
    } finally {
      setLocalSaving(false)
    }
  }

  const downloadLocalFile = async () => {
    if (!driver?.exportFile) throw new Error(t('development.database.local.export_failed'))
    const bytes = await driver.exportFile()
    const source = localFile?.name ?? 'database.sqlite'
    const filename = /\.(?:sqlite3?|db3?)$/i.test(source) ? source : `${source}.sqlite`
    downloadBlob(filename, new Blob([new Uint8Array(bytes)], { type: 'application/x-sqlite3' }))
    notify(t('development.database.app.download_sqlite_done'), undefined, 'success')
  }

  const handleDownloadLocal = async () => {
    if (selection?.kind !== 'local' || !driver?.exportFile) return
    setLocalSaving(true)
    try {
      if (!driver.save) {
        await downloadLocalFile()
        return
      }
      const picked = await pickLocalSqliteSaveHandle(localFile?.name ?? selection.name)
      if (picked.kind === 'cancelled') return
      if (picked.kind === 'unavailable') {
        const detail = picked.error
          ? t('development.database.local.picker_failed_detail', { detail: picked.error instanceof Error ? picked.error.message : String(picked.error) })
          : t('development.database.local.picker_unavailable_detail')
        notify(t('development.database.app.download_sqlite'), detail, 'warning')
        await downloadLocalFile()
        return
      }
      try {
        const result = await driver.save({ handle: picked.handle, saveAs: true })
        applyLocalSave(result)
        notify(t('development.database.app.download_sqlite_done'), undefined, 'success')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        notify(t('development.database.app.download_sqlite'), t('development.database.local.direct_save_failed_detail', { detail: message }), 'warning')
        await downloadLocalFile()
      }
    } catch (error) {
      notifyError(error instanceof Error ? error.message : String(error))
    } finally {
      setLocalSaving(false)
    }
  }

  return {
    localFile,
    localEpoch,
    recentLocalFiles,
    recentLocalLoading,
    recentLocalError,
    localSaving,
    localDirty,
    setLocalDirty,
    localFileRef,
    refreshRecentLocal,
    handleLocalFile,
    handleNewLocal,
    handleRecentLocal,
    handleRemoveRecentLocal,
    handleSaveLocal,
    handleDownloadLocal,
  }
}
