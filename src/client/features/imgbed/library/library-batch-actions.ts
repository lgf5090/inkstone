import { downloadZip } from 'client-zip'
import type { Dispatch, SetStateAction } from 'react'
import type { ImgbedListResult } from '@shared/imgbed/model'
import { t } from '../../../lib/i18n'
import { copyText } from '../../../lib/clipboard'
import { downloadBlob } from '../../../lib/export-note'
import { confirm, prompt } from '../../../components/overlay'
import { imgbedAddAlbumFiles, imgbedApi, imgbedCopyLinks, imgbedDeleteMany, imgbedMove, imgbedSetAccess, imgbedSetFlags, imgbedTagMany, type ImgbedAlbum } from '../api'
import { filePath, mapWithConcurrency } from './library-page-support'

interface BatchToast { (input: { title: string; tone?: 'success' | 'warning' | 'danger' }): void }

export function useLibraryBatchActions({
  ids,
  selected,
  setSelected,
  data,
  dir,
  toast,
  bulkBusy,
  setBulkBusy,
  setBatchFailed,
  setBulkAlbumOpen,
  refresh,
  load,
}: {
  ids: string[]
  selected: ReadonlySet<string>
  setSelected: Dispatch<SetStateAction<Set<string>>>
  data: ImgbedListResult | null
  dir: string
  toast: BatchToast
  bulkBusy: boolean
  setBulkBusy: Dispatch<SetStateAction<boolean>>
  setBatchFailed: Dispatch<SetStateAction<string[]>>
  setBulkAlbumOpen: Dispatch<SetStateAction<boolean>>
  refresh: () => Promise<void>
  load: (reset?: boolean) => Promise<void>
}) {
  const toggle = (id: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const notifyBatch = (failed: string[], total: number): void => {
    setBatchFailed(failed)
    toast(failed.length
      ? { title: t('imgbed.library.batch_partial', { failed: failed.length, total }), tone: 'warning' }
      : { title: t('imgbed.library.batch_success', { count: total }), tone: 'success' })
  }
  const flagSelected = async (key: 'favorite' | 'pinned', value: boolean): Promise<void> => {
    if (!ids.length || bulkBusy) return
    setBulkBusy(true)
    try {
      const result = await imgbedSetFlags(ids, { [key]: value })
      notifyBatch(result.results.filter((item) => !item.ok).map((item) => item.id), ids.length)
      await refresh()
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setBulkBusy(false) }
  }
  const publishSelected = async (published: boolean): Promise<void> => {
    if (!ids.length || bulkBusy) return
    if (!await confirm({ title: t(published ? 'imgbed.library.publish_confirm' : 'imgbed.library.unpublish_confirm', { count: ids.length }), confirmLabel: t(published ? 'imgbed.library.gallery_publish' : 'imgbed.library.gallery_remove') })) return
    setBulkBusy(true)
    try {
      const result = await imgbedApi<{ results: { id: string; ok: boolean }[] }>('/api/imgbed/manage/files/publish', { method: 'POST', body: { ids, published } })
      notifyBatch(result.results.filter((item) => !item.ok).map((item) => item.id), ids.length)
      await refresh()
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setBulkBusy(false) }
  }
  const addSelectedToAlbum = async (album: ImgbedAlbum): Promise<void> => {
    if (!ids.length || bulkBusy) return
    setBulkBusy(true)
    try {
      const added = await imgbedAddAlbumFiles(album.id, ids)
      setBulkAlbumOpen(false)
      toast({ title: t('imgbed.album.files_added', { count: added }), tone: 'success' })
      await refresh()
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
    finally { setBulkBusy(false) }
  }
  const deleteSelected = async (): Promise<void> => {
    if (!ids.length) return
    if (!(await confirm({ title: t('imgbed.library.confirm_delete'), tone: 'danger', confirmLabel: t('imgbed.library.delete') }))) return
    try {
      const result = await imgbedDeleteMany(ids)
      setSelected(new Set())
      if (result.failed.length) toast({ title: t('imgbed.common.error'), tone: 'danger' })
      else toast({ title: t('imgbed.library.deleted'), tone: 'success' })
      await refresh()
    } catch (deleteError) {
      toast({ title: deleteError instanceof Error ? deleteError.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }

  const moveSelected = async (): Promise<void> => {
    if (!ids.length) return
    const dist = await prompt({ title: t('imgbed.library.move'), description: t('imgbed.library.move_prompt'), defaultValue: dir })
    if (dist === null) return
    try {
      await imgbedMove(ids, dist)
      setSelected(new Set())
      await load(true)
    } catch (moveError) {
      toast({ title: moveError instanceof Error ? moveError.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }

  const tagSelected = async (): Promise<void> => {
    if (!ids.length) return
    const value = await prompt({ title: t('imgbed.library.tags'), description: t('imgbed.library.tags_prompt'), defaultValue: '' })
    if (value === null) return
    const tags = value.split(',').map((tag) => tag.trim()).filter(Boolean)
    try {
      const result = await imgbedTagMany(ids, tags, 'add')
      notifyBatch(result.results.filter((item) => !item.ok).map((item) => item.id), ids.length)
      await refresh()
    } catch (tagError) {
      toast({ title: tagError instanceof Error ? tagError.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }

  const copySelected = async (format = 'originUrl'): Promise<void> => {
    if (!ids.length) return
    try {
      const links = await imgbedCopyLinks(ids, format)
      if (await copyText(links)) toast({ title: t('imgbed.upload.copied'), tone: 'success' })
    } catch (copyError) {
      toast({ title: copyError instanceof Error ? copyError.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }

  const downloadSelected = async (): Promise<void> => {
    const files = (data?.files ?? []).filter((file) => selected.has(file.id))
    if (!files.length) return
    try {
      const entries = await mapWithConcurrency(files, 4, async (file) => {
        const response = await fetch(`/imgbed/file/${filePath(file.id)}?from=admin&v=${file.updatedAt}`)
        if (!response.ok) throw new Error(t('imgbed.common.error'))
        return { name: file.fileName, lastModified: new Date(file.createdAt), input: response }
      })
      downloadBlob(`imgbed-${Date.now()}.zip`, await downloadZip(entries).blob())
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }

  const accessSelected = async (listType: string): Promise<void> => {
    if (!ids.length) return
    try {
      const result = await imgbedSetAccess(ids, listType)
      notifyBatch(result.results.filter((item) => !item.ok).map((item) => item.id), ids.length)
      await load(true)
    } catch (accessError) {
      toast({ title: accessError instanceof Error ? accessError.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }
  return { toggle, flagSelected, publishSelected, addSelectedToAlbum, deleteSelected, moveSelected, tagSelected, copySelected, downloadSelected, accessSelected }
}
