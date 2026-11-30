import { useCallback, useState } from 'react'
import { childPath, parentPathOf, type CloudDriveEntry } from '@shared/clouddrive/model'
import type { MessageKey } from '@shared/locales/en-US'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { useSession } from '../../../store/session'
import { CloudDriveApiError, clouddriveApi, cloudDriveErrorKey } from '../api'
import { useTransferStore } from '../transfers/useTransferStore'
import { useCloudDriveStore } from '../store'
import { fetchAndSaveOffline } from '../offline/store'

export type FileListChange =
  | { type: 'remove'; ids: string[] }
  | { type: 'replace'; entry: CloudDriveEntry }

export interface FileActionsOptions {
  mountId: string
  refresh: () => void | Promise<void>
  external?: boolean
  /** Local list updates applied before the refresh confirms them. */
  onLocalChange?: (change: FileListChange) => void
}

export interface ShareOptions {
  password?: string
  expiresDays?: number
  maxViews?: number
  maxDownloads?: number
  allowDownload?: boolean
  allowList?: boolean
}

export interface FileActions {
  busy: boolean
  mkdir: (parentPath: string, name: string) => Promise<boolean>
  createFile: (parentPath: string, name: string) => Promise<boolean>
  rename: (entry: CloudDriveEntry, name: string) => Promise<boolean>
  renameBatch: (items: { id: string; name: string }[]) => Promise<boolean>
  setColor: (entry: CloudDriveEntry, color: string | null) => Promise<boolean>
  setStarred: (entries: CloudDriveEntry[], starred: boolean) => Promise<boolean>
  noteView: (entry: CloudDriveEntry) => void
  setFolderMeta: (entry: CloudDriveEntry, note: string, hiddenPatterns: string[]) => Promise<boolean>
  addTag: (entry: CloudDriveEntry, tag: string, color: string) => Promise<boolean>
  removeTag: (entry: CloudDriveEntry, tag: string) => Promise<boolean>
  move: (ids: string[], toPath: string, entries?: CloudDriveEntry[], toMountId?: string) => Promise<boolean>
  copy: (ids: string[], toPath: string, toMountId?: string, entries?: CloudDriveEntry[]) => Promise<boolean>
  trash: (ids: string[], entries?: CloudDriveEntry[]) => Promise<boolean>
  restore: (ids: string[]) => Promise<boolean>
  purge: (ids?: string[], all?: boolean) => Promise<boolean>
  upload: (files: File[], parentPath: string) => Promise<boolean>
  download: (entries: CloudDriveEntry[]) => void
  offline: (entry: CloudDriveEntry) => Promise<boolean>
  share: (entries: CloudDriveEntry[], options?: ShareOptions) => Promise<boolean>
}

function showError(error: unknown): void {
  useUi.getState().toast({ title: t(cloudDriveErrorKey(error) as MessageKey), tone: 'danger' })
}

function showSuccess(message: string): void {
  useUi.getState().toast({ title: message, tone: 'success' })
}

function successfulIds(results: { id: string; ok: boolean }[]): string[] {
  return results.filter((result) => result.ok).map((result) => result.id)
}

function failedItemLabels(ids: readonly string[], entries?: readonly CloudDriveEntry[]): string {
  return ids.slice(0, 3).map((id) => entries?.find((entry) => entry.id === id)?.name ?? id).join(', ')
    + (ids.length > 3 ? '…' : '')
}

export function useFileActions({ mountId, refresh, external = false, onLocalChange }: FileActionsOptions): FileActions {
  const [pending, setPending] = useState(0)
  const uploadConflict = useCloudDriveStore((state) => state.prefs.uploadConflict)

  const execute = useCallback(async (work: () => Promise<void | boolean>): Promise<boolean> => {
    setPending((count) => count + 1)
    let completed = true
    try {
      const result = await work()
      completed = result !== false
    } catch (error) {
      showError(error)
      return false
    } finally {
      setPending((count) => Math.max(0, count - 1))
    }
    try {
      await refresh()
    } catch (error) {
      showError(error)
    }
    return completed
  }, [refresh])

  const mkdir = useCallback((parentPathValue: string, name: string) => execute(async () => {
    if (external) await clouddriveApi.externalMkdir(mountId, childPath(parentPathValue, name))
    else await clouddriveApi.mkdir({ mountId, parentPath: parentPathValue, name })
    showSuccess(t('clouddrive.toast.created'))
  }), [execute, external, mountId])

  const createFile = useCallback((parentPathValue: string, name: string) => execute(async () => {
    if (external) await clouddriveApi.externalUpload(mountId, childPath(parentPathValue, name), new File([], name), uploadConflict)
    else await clouddriveApi.createFile({ mountId, parentPath: parentPathValue, name })
    showSuccess(t('clouddrive.toast.created'))
  }), [execute, external, mountId, uploadConflict])

  const rename = useCallback((entry: CloudDriveEntry, name: string) => execute(async () => {
    if (external) {
      await clouddriveApi.externalMove(mountId, entry.path, childPath(parentPathOf(entry.path), name))
    } else {
      const result = await clouddriveApi.patch(entry.id, { name })
      onLocalChange?.({ type: 'replace', entry: result.entry })
    }
    showSuccess(t('clouddrive.toast.renamed'))
  }), [execute, external, mountId, onLocalChange])

  /**
   * One rename after another, in listing order: the dialog has already ruled out the collisions the
   * folder can see, and a row the drive still refuses stops the run with its own error rather than
   * sending two hundred writes that race each other for the same name.
   */
  const renameBatch = useCallback((items: { id: string; name: string }[]) => execute(async () => {
    for (const item of items) {
      const result = await clouddriveApi.patch(item.id, { name: item.name })
      onLocalChange?.({ type: 'replace', entry: result.entry })
    }
    showSuccess(t('clouddrive.toast.batch_renamed', { count: items.length }))
  }), [execute, onLocalChange])

  const setColor = useCallback((entry: CloudDriveEntry, color: string | null) => execute(async () => {
    const result = await clouddriveApi.patch(entry.id, { color })
    onLocalChange?.({ type: 'replace', entry: result.entry })
    showSuccess(t('clouddrive.toast.color_saved'))
  }), [execute, onLocalChange])

  const setStarred = useCallback((entries: CloudDriveEntry[], starred: boolean) => execute(async () => {
    const results = await Promise.allSettled(entries.map((entry) => clouddriveApi.patch(entry.id, { starred })))
    for (const result of results) {
      if (result.status === 'fulfilled') onLocalChange?.({ type: 'replace', entry: result.value.entry })
    }
    const failed = results.filter((result) => result.status === 'rejected').length
    if (failed > 0) throw new Error(`${failed}`)
  }), [execute, onLocalChange])

  const noteView = useCallback((entry: CloudDriveEntry) => {
    // A view is not something the reader cares about failing, but a silent catch is not allowed either.
    clouddriveApi.view(entry.id).catch((error) => {
      console.warn('[inkstone] CloudDrive could not record a view of', entry.name, error)
    })
  }, [])

  const setFolderMeta = useCallback((entry: CloudDriveEntry, note: string, hiddenPatterns: string[]) => execute(async () => {
    const result = await clouddriveApi.patch(entry.id, { note, hidePatterns: hiddenPatterns })
    onLocalChange?.({ type: 'replace', entry: result.entry })
    showSuccess(t('clouddrive.toast.meta_saved'))
  }), [execute, onLocalChange])

  const addTag = useCallback((entry: CloudDriveEntry, tag: string, color: string) => execute(async () => {
    const result = await clouddriveApi.addTag(entry.id, { tag, color })
    onLocalChange?.({ type: 'replace', entry: result.entry })
    showSuccess(t('clouddrive.toast.tags_saved'))
  }), [execute, onLocalChange])

  const removeTag = useCallback((entry: CloudDriveEntry, tag: string) => execute(async () => {
    const result = await clouddriveApi.removeTag(entry.id, tag)
    onLocalChange?.({ type: 'replace', entry: result.entry })
    showSuccess(t('clouddrive.toast.tags_saved'))
  }), [execute, onLocalChange])

  const move = useCallback((ids: string[], toPath: string, entries?: CloudDriveEntry[], toMountId?: string) => execute(async () => {
    if (external) {
      if (!entries || entries.length === 0) throw new CloudDriveApiError('internal', 'missing entries', 0)
      const moved: string[] = []
      let skipped = 0
      for (const entry of entries) {
        const result = await clouddriveApi.externalMove(mountId, entry.path, childPath(toPath, entry.name), 'rename')
        if (result.skipped) skipped++
        else moved.push(entry.id)
      }
      if (moved.length > 0) onLocalChange?.({ type: 'remove', ids: moved })
      if (skipped > 0) {
        useUi.getState().toast({
          title: t('clouddrive.toast.failed'),
          description: t('clouddrive.toast.partial_move', { count: skipped, items: failedItemLabels(entries.map((entry) => entry.id).filter((id) => !moved.includes(id)), entries) }),
          tone: 'danger',
        })
        return false
      }
      showSuccess(t('clouddrive.toast.moved', { count: moved.length }))
      return
    }
    const result = await clouddriveApi.move({ ids, mountId, toMountId, toPath, conflict: 'rename' })
    const moved = successfulIds(result.results.filter((item) => !item.sourceRetained))
    if (moved.length > 0) onLocalChange?.({ type: 'remove', ids: moved })
    const failedItems = result.results.filter((item) => !item.ok || item.sourceRetained)
    if (failedItems.length > 0) {
      useUi.getState().toast({
        title: t('clouddrive.toast.failed'),
        description: t('clouddrive.toast.partial_move', { count: failedItems.length, items: failedItemLabels(failedItems.map((item) => item.id), entries) }),
        tone: 'danger',
      })
      return false
    }
    showSuccess(t('clouddrive.toast.moved', { count: moved.length }))
  }), [execute, external, mountId, onLocalChange])

  const copy = useCallback((ids: string[], toPath: string, toMountId?: string, entries?: CloudDriveEntry[]) => execute(async () => {
    const result = await clouddriveApi.copy({ ids, mountId, toMountId, toPath, conflict: 'rename' })
    const copied = successfulIds(result.results).length
    const failedItems = result.results.filter((item) => !item.ok || item.sourceRetained)
    if (failedItems.length > 0) {
      useUi.getState().toast({
        title: t('clouddrive.toast.failed'),
        description: t('clouddrive.toast.partial_copy', { count: failedItems.length, items: failedItemLabels(failedItems.map((item) => item.id), entries) }),
        tone: 'danger',
      })
      return false
    }
    showSuccess(t('clouddrive.toast.copied', { count: copied }))
  }), [execute, mountId])

  const trash = useCallback((ids: string[], entries?: CloudDriveEntry[]) => execute(async () => {
    if (external) {
      if (!entries || entries.length === 0) throw new CloudDriveApiError('internal', 'missing entries', 0)
      const result = await clouddriveApi.externalDelete(mountId, entries.map((entry) => entry.path))
      if (result.failed > 0) {
        useUi.getState().toast({
          title: t('clouddrive.toast.failed'),
          description: t('clouddrive.toast.partial_delete', { count: result.failed, items: failedItemLabels(ids, entries) }),
          tone: 'danger',
        })
        return false
      }
      onLocalChange?.({ type: 'remove', ids })
      showSuccess(t('clouddrive.toast.deleted_external', { count: result.deleted }))
      return
    }
    const result = await clouddriveApi.remove(ids)
    onLocalChange?.({ type: 'remove', ids })
    showSuccess(t('clouddrive.toast.deleted', { count: result.deleted || ids.length }))
  }), [execute, external, mountId, onLocalChange])

  const restore = useCallback((ids: string[]) => execute(async () => {
    const result = await clouddriveApi.restore(ids, mountId)
    const restored = successfulIds(result.results).length
    const failedItems = result.results.filter((item) => !item.ok)
    if (failedItems.length > 0) {
      useUi.getState().toast({
        title: t('clouddrive.toast.failed'),
        description: t('clouddrive.toast.partial_restore', { count: failedItems.length, items: failedItemLabels(failedItems.map((item) => item.id)) }),
        tone: 'danger',
      })
      return false
    }
    showSuccess(t('clouddrive.toast.restored', { count: restored }))
  }), [execute, mountId])

  const purge = useCallback((ids?: string[], all = false) => execute(async () => {
    const result = await clouddriveApi.purge({ ids, all, mountId })
    if (result.failed > 0) {
      useUi.getState().toast({
        title: t('clouddrive.toast.failed'),
        description: t('clouddrive.toast.partial_purge', { count: result.failed, items: failedItemLabels(ids ?? []) }),
        tone: 'danger',
      })
      return false
    }
    if (ids?.length) onLocalChange?.({ type: 'remove', ids })
    showSuccess(t('clouddrive.toast.purged', { count: result.deleted || ids?.length || 0 }))
  }), [execute, onLocalChange, mountId])

  const upload = useCallback(async (files: File[], parentPathValue: string): Promise<boolean> => {
    if (files.length === 0) return true
    if (external) {
      setPending((count) => count + 1)
      try {
        for (const file of files) {
          await clouddriveApi.externalUpload(mountId, childPath(parentPathValue, file.name), file, uploadConflict)
        }
        showSuccess(t('clouddrive.toast.uploaded_external', { count: files.length }))
        await refresh()
        return true
      } catch (error) {
        showError(error)
        try { await refresh() } catch (refreshError) { console.warn('[inkstone] CloudDrive refresh after a failed upload failed', refreshError) }
        return false
      } finally {
        setPending((count) => Math.max(0, count - 1))
      }
    }
    useTransferStore.getState().enqueueUpload(files, {
      mountId, parentPath: parentPathValue, conflict: uploadConflict,
    })
    showSuccess(t('clouddrive.upload.queued', { count: files.length }))
    return true
  }, [external, mountId, refresh, uploadConflict])

  const offline = useCallback(async (entry: CloudDriveEntry): Promise<boolean> => {
    setPending((count) => count + 1)
    try {
      const userId = useSession.getState().user?.id
      if (!userId) throw new Error('offline_user_required')
      await fetchAndSaveOffline(userId, entry)
      showSuccess(t('clouddrive.offline.saved', { name: entry.name }))
      return true
    } catch (error) {
      const key = error instanceof Error && (error.message === 'offline_too_large' || error.message === 'offline_quota')
        ? `clouddrive.offline.${error.message}`
        : 'clouddrive.offline.save_failed'
      useUi.getState().toast({ title: t(key as MessageKey), tone: 'danger' })
      return false
    } finally {
      setPending((count) => Math.max(0, count - 1))
    }
  }, [])

  const download = useCallback((entries: CloudDriveEntry[]) => {
    for (const entry of entries) {
      const href = entry.kind === 'folder'
        ? clouddriveApi.zipUrl({ mountId, path: entry.path })
        : clouddriveApi.contentUrl(entry.id, true, entry.modifiedAt)
      const anchor = document.createElement('a')
      anchor.href = href
      anchor.rel = 'noopener'
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
    }
  }, [mountId])

  const share = useCallback(async (entries: CloudDriveEntry[], options: ShareOptions = {}): Promise<boolean> => {
    if (entries.length === 0) return false
    setPending((count) => count + 1)
    try {
      const urls: string[] = []
      const expiresAt = options.expiresDays && options.expiresDays > 0
        ? Date.now() + options.expiresDays * 86_400_000
        : undefined
      for (const entry of entries) {
        const result = await clouddriveApi.createShare({
          targetKind: entry.kind === 'folder' ? 'folder' : 'file',
          fileId: entry.id,
          mountId,
          path: entry.path,
          password: options.password || undefined,
          expiresAt,
          maxViews: options.maxViews && options.maxViews > 0 ? options.maxViews : undefined,
          maxDownloads: options.maxDownloads && options.maxDownloads > 0 ? options.maxDownloads : undefined,
          allowDownload: options.allowDownload !== false,
          allowList: entry.kind === 'folder' && options.allowList !== false,
        })
        const url = result.share.url.startsWith('http')
          ? result.share.url
          : new URL(result.share.url, window.location.origin).toString()
        urls.push(url)
      }
      if (!navigator.clipboard) throw new CloudDriveApiError('internal', 'clipboard unavailable', 0)
      await navigator.clipboard.writeText(urls.join('\n'))
      showSuccess(t('clouddrive.toast.copied_link'))
      return true
    } catch (error) {
      showError(error)
      return false
    } finally {
      setPending((count) => Math.max(0, count - 1))
    }
  }, [mountId])

  return {
    busy: pending > 0,
    mkdir,
    createFile,
    rename,
    renameBatch,
    setColor,
    setStarred,
    noteView,
    setFolderMeta,
    addTag,
    removeTag,
    move,
    copy,
    trash,
    restore,
    purge,
    upload,
    download,
    offline,
    share,
  }
}
