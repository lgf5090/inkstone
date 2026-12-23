import type { Dispatch, SetStateAction } from 'react'
import type { ImgbedFile, ImgbedListResult } from '@shared/imgbed/model'
import { channelPublicUrlFor, fileBaseUrl, linkFor } from '@shared/imgbed/model'
import { t } from '../../../lib/i18n'
import { copyText } from '../../../lib/clipboard'
import { confirm, prompt } from '../../../components/overlay'
import { imgbedApi, imgbedDelete, imgbedMove, imgbedRename, imgbedSetAccess, imgbedSetFlags, imgbedSetTags, type ImgbedSidebarResponse } from '../api'
import { filePath, type LibraryFile } from './library-page-support'

interface FileToast { (input: { title: string; tone?: 'success' | 'warning' | 'danger' }): void }

export function useLibraryFileActions({
  setData,
  setDetail,
  setAlbumFile,
  setGalleryFile,
  setQrFile,
  busyFlagsRef,
  setBusyFlags,
  setSidebar,
  quick,
  load,
  refresh,
  toast,
  dir,
  urlPrefix = '',
  channels = [],
}: {
  setData: Dispatch<SetStateAction<ImgbedListResult | null>>
  setDetail: Dispatch<SetStateAction<ImgbedFile | null>>
  setAlbumFile: Dispatch<SetStateAction<LibraryFile | null>>
  setGalleryFile: Dispatch<SetStateAction<LibraryFile | null>>
  setQrFile: Dispatch<SetStateAction<LibraryFile | null>>
  busyFlagsRef: { current: Set<string> }
  setBusyFlags: Dispatch<SetStateAction<Set<string>>>
  setSidebar: Dispatch<SetStateAction<ImgbedSidebarResponse | null>>
  quick: string
  load: (reset?: boolean) => Promise<void>
  refresh: () => Promise<void>
  toast: FileToast
  dir: string
  urlPrefix?: string
  channels?: readonly { id: string; type: string; name: string; publicUrl?: string }[]
}) {
  const patchFile = (id: string, patch: Partial<LibraryFile>): void => {
    const update = (entry: ImgbedFile): ImgbedFile => entry.id === id ? { ...entry, ...patch } : entry
    setData((current) => current ? { ...current, files: current.files.map(update) } : current)
    setDetail((current) => current?.id === id ? update(current) : current)
    setAlbumFile((current) => current?.id === id ? update(current) as LibraryFile : current)
    setGalleryFile((current) => current?.id === id ? update(current) as LibraryFile : current)
    setQrFile((current) => current?.id === id ? update(current) as LibraryFile : current)
  }
  const toggleFlag = async (file: ImgbedFile, key: 'favorite' | 'pinned'): Promise<void> => {
    const busyKey = `${file.id}:${key}`
    if (busyFlagsRef.current.has(busyKey)) return
    const previous = file[key]
    const next = !previous
    busyFlagsRef.current.add(busyKey)
    setBusyFlags(new Set(busyFlagsRef.current))
    patchFile(file.id, { [key]: next })
    try {
      const result = await imgbedSetFlags([file.id], { [key]: next })
      if (!result.ok) throw new Error(t('imgbed.common.error'))
      setSidebar((current) => current ? {
        ...current,
        counts: { ...current.counts, [key]: Math.max(0, current.counts[key] + (next ? 1 : -1)) },
      } : current)
      if (quick !== 'all') await load(true)
      toast({ title: t('imgbed.library.saved'), tone: 'success' })
    } catch (error) {
      patchFile(file.id, { [key]: previous })
      toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' })
    } finally {
      busyFlagsRef.current.delete(busyKey)
      setBusyFlags(new Set(busyFlagsRef.current))
    }
  }
  const setFileAccess = async (file: ImgbedFile, listType: ImgbedFile['listType']): Promise<void> => {
    if (file.listType === listType || busyFlagsRef.current.has(`${file.id}:access`)) return
    const previous = file.listType
    busyFlagsRef.current.add(`${file.id}:access`)
    setBusyFlags(new Set(busyFlagsRef.current))
    patchFile(file.id, { listType })
    try {
      const result = await imgbedSetAccess([file.id], listType)
      if (!result.results.every((item) => item.ok)) throw new Error(t('imgbed.common.error'))
      toast({ title: t('imgbed.library.saved'), tone: 'success' })
      await load(true)
    } catch (error) {
      patchFile(file.id, { listType: previous })
      toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' })
    } finally {
      busyFlagsRef.current.delete(`${file.id}:access`)
      setBusyFlags(new Set(busyFlagsRef.current))
    }
  }
  const setFileGallery = async (file: ImgbedFile, published?: boolean): Promise<void> => {
    const busyKey = `${file.id}:gallery`
    if (busyFlagsRef.current.has(busyKey)) return
    const previous = (file as LibraryFile).galleryPublished ?? (file as LibraryFile).publicGalleryStatus?.published
    const next = published ?? previous !== true
    const previousStatus = (file as LibraryFile).publicGalleryStatus
    busyFlagsRef.current.add(busyKey)
    setBusyFlags(new Set(busyFlagsRef.current))
    patchFile(file.id, {
      galleryPublished: next,
      publicGalleryStatus: previousStatus ? { ...previousStatus, published: next, visible: next ? previousStatus.visible : false } : previousStatus,
    })
    try {
      const result = await imgbedApi<{ results: { id: string; ok: boolean }[] }>('/api/imgbed/manage/files/publish', { method: 'POST', body: { ids: [file.id], published: next } })
      if (!result.results.every((entry) => entry.ok)) throw new Error(t('imgbed.common.error'))
      toast({ title: t('imgbed.library.saved'), tone: 'success' })
      await load(true)
    } catch (error) {
      patchFile(file.id, { galleryPublished: previous, publicGalleryStatus: previousStatus })
      toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' })
    } finally {
      busyFlagsRef.current.delete(busyKey)
      setBusyFlags(new Set(busyFlagsRef.current))
    }
  }
  const linkBase = fileBaseUrl(urlPrefix, location.origin)
  const publicUrlFor = (file: ImgbedFile): string => {
    const channel = channels.find((entry) => entry.id === file.channelId)
      ?? channels.find((entry) => entry.name === file.channelName)
      ?? channels.find((entry) => entry.type === file.source)
    return channel ? channelPublicUrlFor(file, channel) : ''
  }
  const absoluteFileUrl = (file: ImgbedFile): string => linkFor(file, 'originUrl', linkBase)
  const copyFileValue = async (value: string): Promise<void> => {
    try {
      const ok = await copyText(value)
      toast({ title: ok ? t('imgbed.upload.copied') : t('imgbed.common.error'), tone: ok ? 'success' : 'danger' })
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' })
    }
  }
  const copyFileLink = async (file: ImgbedFile): Promise<void> => { await copyFileValue(absoluteFileUrl(file)) }
  const copyFileMarkdown = async (file: ImgbedFile): Promise<void> => { await copyFileValue(linkFor(file, 'mdUrl', linkBase)) }
  const publicFileUrl = (file: ImgbedFile): string => publicUrlFor(file)
  const copyFileHtml = async (file: ImgbedFile): Promise<void> => { await copyFileValue(linkFor(file, 'htmlUrl', linkBase)) }
  const copyFileBbcode = async (file: ImgbedFile): Promise<void> => { await copyFileValue(linkFor(file, 'bbUrl', linkBase)) }
  const copyFilePublicUrl = async (file: ImgbedFile): Promise<void> => { await copyFileValue(publicFileUrl(file)) }
  const openFileInNewTab = (file: ImgbedFile): void => { window.open(absoluteFileUrl(file), '_blank', 'noopener,noreferrer') }
  const downloadFile = (file: ImgbedFile, thumbnail = false): void => {
    const anchor = document.createElement('a')
    const path = `/imgbed/file/${filePath(file.id)}?from=admin&v=${file.updatedAt}${thumbnail ? '&thumbnail=1' : ''}`
    anchor.href = `${location.origin}${path}${thumbnail ? '' : '&download=1'}`
    anchor.download = thumbnail ? `${file.fileName.replace(/\.[^.]+$/, '') || file.id}-thumbnail.webp` : file.fileName
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
  }
  const tagFile = async (file: ImgbedFile): Promise<void> => {
    const value = await prompt({ title: t('imgbed.library.tags'), description: t('imgbed.library.tags_prompt'), defaultValue: file.tags.join(', ') })
    if (value === null) return
    try {
      await imgbedSetTags(file.id, value.split(',').map((tag) => tag.trim()).filter(Boolean), 'set')
      toast({ title: t('imgbed.library.saved'), tone: 'success' })
      await refresh()
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const renameFile = async (file: ImgbedFile): Promise<void> => {
    const next = await prompt({ title: t('imgbed.library.rename'), description: t('imgbed.library.rename_prompt'), defaultValue: file.id })
    if (!next) return
    try { await imgbedRename(file.id, next); toast({ title: t('imgbed.library.saved'), tone: 'success' }); await refresh() }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const moveFile = async (file: ImgbedFile): Promise<void> => {
    const dist = await prompt({ title: t('imgbed.library.move'), description: t('imgbed.library.move_prompt'), defaultValue: dir })
    if (dist === null) return
    try { await imgbedMove([file.id], dist); await refresh() }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  const deleteFile = async (file: ImgbedFile): Promise<void> => {
    if (!(await confirm({ title: t('imgbed.library.confirm_delete'), tone: 'danger', confirmLabel: t('imgbed.library.delete') }))) return
    try { await imgbedDelete(file.id); toast({ title: t('imgbed.library.deleted'), tone: 'success' }); setDetail(null); await refresh() }
    catch (error) { toast({ title: error instanceof Error ? error.message : t('imgbed.common.error'), tone: 'danger' }) }
  }
  return { patchFile, toggleFlag, setFileAccess, setFileGallery, absoluteFileUrl, publicFileUrl, copyFileValue, copyFileLink, copyFileMarkdown, copyFileHtml, copyFileBbcode, copyFilePublicUrl, openFileInNewTab, downloadFile, tagFile, renameFile, moveFile, deleteFile }
}
