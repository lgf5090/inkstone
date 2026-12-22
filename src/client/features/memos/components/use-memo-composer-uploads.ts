import { type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { MEMO_ATTACHMENT_MAX_BYTES, MEMOS_API_PREFIX } from '@shared/memos/constants'
import type { MemoAttachment } from '@shared/memos/types'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { memosApi } from '../api'
import { memoErrorMessage, memoIsAbortError } from '../errors'
import { prepareMemoAttachment } from '../image-metadata'
import { pairMemoMotionFiles, type MemoMotionAssignment } from '../motion-photo'
import { attachmentMarkdown } from './memo-editor-format'

const MEGABYTE = 1024 * 1024
const ATTACHMENT_BATCH_DELETE_MAX = 100

export interface UploadTask {
  key: number
  name: string
  file: File
  motion: MemoMotionAssignment | null
  controller: AbortController
  status: 'uploading' | 'error'
  error: string | null
}

export type ComposerAttachment = Pick<MemoAttachment, 'id' | 'filename' | 'mime'>

async function rollbackComposerAttachment(id: string): Promise<void> {
  try {
    await memosApi.attachments.delete(id)
  } catch (error) {
    console.warn('[inkstone] Could not roll back a failed memo attachment insertion', error)
  }
}

export async function discardComposerAttachments(ids: string[]): Promise<void> {
  for (let offset = 0; offset < ids.length; offset += ATTACHMENT_BATCH_DELETE_MAX) {
    try {
      await memosApi.attachments.batchDelete(ids.slice(offset, offset + ATTACHMENT_BATCH_DELETE_MAX))
    } catch (error) {
      console.warn('[inkstone] Could not discard unsaved memo attachments', error)
    }
  }
}

type MemoComposerUploadsOptions = {
  mountedRef: MutableRefObject<boolean>
  appendSnippet: (snippet: string) => void
  newAttachmentIdsRef: MutableRefObject<Set<string>>
  attachmentIdsRef: MutableRefObject<string[]>
  setAttachmentIds: Dispatch<SetStateAction<string[]>>
  setAttachmentItems: Dispatch<SetStateAction<ComposerAttachment[]>>
  attachmentItems: ComposerAttachment[]
  uploadKey: MutableRefObject<number>
  uploadingRef: MutableRefObject<number>
  uploadControllersRef: MutableRefObject<Set<AbortController>>
  setUploadTasks: Dispatch<SetStateAction<UploadTask[]>>
  setText: Dispatch<SetStateAction<string>>
  saving: boolean
  editing: boolean
  removedAttachmentIdsRef: MutableRefObject<string[]>
  onCancel?: () => void
  preferences: { saveMediaMetadata: boolean }
}

export function useMemoComposerUploads(options: MemoComposerUploadsOptions) {
  const { mountedRef, appendSnippet, newAttachmentIdsRef, attachmentIdsRef, setAttachmentIds, setAttachmentItems, attachmentItems, uploadKey, uploadingRef, uploadControllersRef, setUploadTasks, setText, saving, editing, removedAttachmentIdsRef, onCancel, preferences } = options

  const uploadOne = async (
    file: File,
    motion: MemoMotionAssignment | null,
    controller: AbortController,
  ): Promise<boolean> => {
    let attachment: MemoAttachment | null = null
    try {
      const prepared = await prepareMemoAttachment(file, {
        saveMediaMetadata: preferences.saveMediaMetadata,
      })
      if (controller.signal.aborted || !mountedRef.current) return false
      const uploaded = await memosApi.attachments.upload({
        file: prepared.file,
        thumbnail: prepared.thumbnail,
        metadata: prepared.metadata,
        memoId: null,
        motionGroupId: motion?.groupId ?? null,
        motionRole: motion?.role ?? null,
      }, controller.signal)
      attachment = uploaded
      if (controller.signal.aborted || !mountedRef.current) {
        await rollbackComposerAttachment(uploaded.id)
        return false
      }
      if (motion?.role !== 'video') appendSnippet(attachmentMarkdown(uploaded))
      newAttachmentIdsRef.current.add(uploaded.id)
      attachmentIdsRef.current = [...attachmentIdsRef.current, uploaded.id]
      setAttachmentIds((current) => [...current, uploaded.id])
      setAttachmentItems((current) => [...current, { id: uploaded.id, filename: uploaded.filename, mime: uploaded.mime }])
      return true
    } catch (error) {
      if (attachment) await rollbackComposerAttachment(attachment.id)
      if (controller.signal.aborted || !mountedRef.current || memoIsAbortError(error)) return false
      throw error
    }
  }

  const runUpload = async (task: UploadTask): Promise<boolean> => {
    uploadControllersRef.current.add(task.controller)
    uploadingRef.current += 1
    setUploadTasks((current) => current.some((item) => item.key === task.key)
      ? current.map((item) => item.key === task.key
        ? { ...task, status: 'uploading', error: null }
        : item)
      : [...current, { ...task, status: 'uploading', error: null }])
    let uploaded = false
    try {
      uploaded = await uploadOne(task.file, task.motion, task.controller)
      if (mountedRef.current && uploaded) {
        setUploadTasks((current) => current.filter((item) => item.key !== task.key))
      }
    } catch (error) {
      if (mountedRef.current && !task.controller.signal.aborted && !memoIsAbortError(error)) {
        const message = memoErrorMessage(error)
        setUploadTasks((current) => current.map((item) => item.key === task.key
          ? { ...item, status: 'error', error: message }
          : item))
        useUi.getState().toast({
          title: t('memos.composer.upload_failed', { name: task.name }),
          description: message,
          tone: 'danger',
        })
      }
    } finally {
      uploadControllersRef.current.delete(task.controller)
      uploadingRef.current -= 1
      if (mountedRef.current && task.controller.signal.aborted) {
        setUploadTasks((current) => current.filter((item) => item.key !== task.key))
      }
    }
    return uploaded
  }

  const startUpload = (file: File, motion: MemoMotionAssignment | null): Promise<boolean> => {
    const task: UploadTask = {
      key: ++uploadKey.current,
      name: file.name,
      file,
      motion,
      controller: new AbortController(),
      status: 'uploading',
      error: null,
    }
    return runUpload(task)
  }

  const retryUpload = (task: UploadTask): void => {
    if (saving || task.status !== 'error') return
    void runUpload({ ...task, controller: new AbortController(), status: 'uploading', error: null })
  }

  const cancelUpload = (task: UploadTask): void => {
    task.controller.abort()
    if (mountedRef.current) {
      setUploadTasks((current) => current.filter((item) => item.key !== task.key))
    }
  }

  const moveAttachment = (id: string, direction: -1 | 1): void => {
    const ids = [...attachmentIdsRef.current]
    const index = ids.indexOf(id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= ids.length) return
    const first = ids[index]!
    ids[index] = ids[target]!
    ids[target] = first
    attachmentIdsRef.current = ids
    setAttachmentIds(ids)
    setAttachmentItems((current) => {
      const items = [...current]
      const from = items.findIndex((item) => item.id === id)
      const to = from + direction
      if (from < 0 || to < 0 || to >= items.length) return current
      const first = items[from]!
      items[from] = items[to]!
      items[to] = first
      return items
    })
  }

  const removeAttachment = (id: string): void => {
    const item = attachmentItems.find((entry) => entry.id === id)
    const uploadedThisSession = newAttachmentIdsRef.current.delete(id)
    attachmentIdsRef.current = attachmentIdsRef.current.filter((entry) => entry !== id)
    setAttachmentIds(attachmentIdsRef.current)
    setAttachmentItems((current) => current.filter((entry) => entry.id !== id))
    if (item) {
      const markdown = attachmentMarkdown({ ...item, url: `${MEMOS_API_PREFIX}/files/${encodeURIComponent(id)}` })
      setText((current) => current.split(markdown).join('').replace(/\n{3,}/g, '\n\n'))
    }
    if (editing && !uploadedThisSession) {
      removedAttachmentIdsRef.current = [...new Set([...removedAttachmentIdsRef.current, id])]
    } else {
      void memosApi.attachments.delete(id).catch((error: unknown) => {
        useUi.getState().toast({ title: t('memos.composer.attachment_remove_failed'), description: memoErrorMessage(error), tone: 'warning' })
      })
    }
  }

  const cancelComposer = (): void => {
    for (const controller of uploadControllersRef.current) controller.abort()
    uploadControllersRef.current.clear()
    if (mountedRef.current) setUploadTasks([])
    const leftover = [...newAttachmentIdsRef.current]
    newAttachmentIdsRef.current.clear()
    if (leftover.length > 0) void discardComposerAttachments(leftover)
    onCancel?.()
  }

  const uploadFiles = async (files: File[]): Promise<void> => {
    if (saving || files.length === 0) return
    const accepted: File[] = []
    for (const file of files) {
      if (file.size > MEMO_ATTACHMENT_MAX_BYTES) {
        useUi.getState().toast({
          title: t('memos.composer.upload_too_large', {
            name: file.name,
            limit: Math.floor(MEMO_ATTACHMENT_MAX_BYTES / MEGABYTE),
          }),
          tone: 'warning',
        })
        continue
      }
      accepted.push(file)
    }
    const pairing = await pairMemoMotionFiles(accepted)
    if (!mountedRef.current) return
    const failedGroups = new Set<string>()
    for (const file of pairing.files) {
      if (!mountedRef.current) return
      const motion = pairing.assignments.get(file) ?? null
      if (motion?.role === 'video' && failedGroups.has(motion.groupId)) continue
      const uploaded = await startUpload(file, motion)
      if (!uploaded && motion?.role === 'still') failedGroups.add(motion.groupId)
    }
  }

  return { retryUpload, cancelUpload, moveAttachment, removeAttachment, cancelComposer, uploadFiles }
}
