
import { compressImageFile } from '../../lib/image-compress'
import { MAX_CHAT_ATTACHMENTS } from '@shared/assistant'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import type { AssistantState } from './assistant-store-types'
import { uploadAborts, replaceDraft, updatePending, failureLine, attachmentTarget, attachmentUploadRefusal, uploadAttachment } from './assistant-store-support'
import type { AssistantStoreGet, AssistantStoreSet } from './assistant-store-types'
import { PASTE_FILE_MIN_CHARS } from './assistant-store-types'

export function createAttachmentsActions(set: AssistantStoreSet, get: AssistantStoreGet) {
  return {
  attachFiles: async (files) => {
    const conversationId = get().activeId
    const room = MAX_CHAT_ATTACHMENTS - get().pending.length
    if (room <= 0) {
      useUi.getState().toast({ title: t('assistant.attach.too_many', { count: MAX_CHAT_ATTACHMENTS }), tone: 'danger' })
      return
    }
    // Files that do not fit are named rather than silently dropped: a folder picked as a whole can hold
    // more than the box does, and "only some of them appeared" is otherwise indistinguishable from a bug.
    if (files.length > room) {
      useUi.getState().toast({ title: t('assistant.attach.dropped', { count: files.length - room, max: MAX_CHAT_ATTACHMENTS }), tone: 'warning' })
    }
    for (const file of files.slice(0, room)) {
      const settings = get().settings
      const prepared = file.type.startsWith('image/') && settings?.imageCompressEnabled
        ? await compressImageFile(file, settings.imageCompressQuality)
        : file
      const localId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      const kind = prepared.type.startsWith('image/') ? 'image' : 'file'
      const filename = prepared.name || 'file'
      // Refused before the request, not explained after it: no door into this function respects the
      // pickers' `accept` filter — a drag and a paste both hand over whatever the reader had, and a file
      // dialog lets them widen the type themselves — so the question has to be asked here, where all three
      // arrive. Nothing is uploaded, and the row carries the reason instead of the bytes.
      const refused = attachmentUploadRefusal(prepared.type, filename, prepared.size, attachmentTarget())
      if (refused) {
        updatePending(conversationId, (current) => [...current, {
          localId, id: '', filename, mime: prepared.type, size: prepared.size, kind, progress: 0, status: 'error' as const, error: refused, sourceFile: prepared,
        }])
        continue
      }
      updatePending(conversationId, (current) => [...current, {
        localId, id: '', filename, mime: prepared.type, size: prepared.size, kind, progress: 0, status: 'uploading' as const, sourceFile: prepared,
      }])
      const upload = new AbortController()
      uploadAborts.set(localId, upload)
      await uploadAttachment(conversationId, localId, prepared, upload.signal)
    }
  },

  /**
   * Try a failed upload again, with the file the browser still has.
   *
   * The row keeps its place and its name, so a flaky connection costs one press rather than re-picking
   * the file and losing which one failed. A row the gate turned away is asked the same question again
   * rather than refused on sight: the answer is about the model on screen, so a recording refused under
   * one model uploads after the reader ticks audio or switches to a wire that carries it. What stays
   * refused is what no press can change — a clip, a container nothing decodes, and the case where there
   * is still no model to answer — and the strip hides the press for all of them, while this keeps the
   * other doors honest.
   */
  retryAttachment: async (localId) => {
    const conversationId = get().activeId
    const entry = get().pending.find((item) => item.localId === localId)
    if (!entry?.sourceFile || entry.status === 'uploading') return
    const refused = attachmentUploadRefusal(entry.mime, entry.filename, entry.sourceFile.size, attachmentTarget())
    if (refused) {
      updatePending(conversationId, (current) => current.map((item) => (
        item.localId === localId ? { ...item, status: 'error' as const, progress: 0, error: refused } : item
      )))
      return
    }
    updatePending(conversationId, (current) => current.map((item) => (
      item.localId === localId ? { ...item, status: 'uploading' as const, progress: 0, error: undefined } : item
    )))
    const upload = new AbortController()
    uploadAborts.set(localId, upload)
    await uploadAttachment(conversationId, localId, entry.sourceFile, upload.signal)
  },

  attachUrl: async (url) => {
    const conversationId = get().activeId
    const trimmed = url.trim()
    if (!trimmed) return
    if (get().pending.length >= MAX_CHAT_ATTACHMENTS) {
      useUi.getState().toast({ title: t('assistant.attach.too_many', { count: MAX_CHAT_ATTACHMENTS }), tone: 'danger' })
      return
    }
    try {
      const stored = await api.assistant.addChatFileFromUrl(trimmed)
      updatePending(conversationId, (current) => [...current, {
        localId: stored.attachment.id,
        id: stored.attachment.id,
        filename: stored.attachment.filename,
        mime: stored.attachment.mime,
        size: stored.attachment.size,
        kind: stored.attachment.kind,
        progress: 1,
        status: 'ready' as const,
      }])
      set((current) => ({ fileIndex: { ...current.fileIndex, [stored.attachment.id]: stored.attachment } }))
    } catch (error) {
      useUi.getState().toast({ title: t('assistant.attach.failed'), description: failureLine(error, String(error)), tone: 'danger' })
    }
  },

  /**
   * A long paste becomes a file rather than a wall of text.
   *
   * The reader pasted it because it is context, not because they want to scroll past it for the next
   * three turns; as an attachment it is read once, quoted by name, and stays out of the way.
   */
  attachPastedText: async (text) => {
    if (text.trim().length < PASTE_FILE_MIN_CHARS) return false
    const file = new File([text], `pasted-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.txt`, { type: 'text/plain' })
    await get().attachFiles([file])
    return true
  },

  dropAttachment: async (localId) => {
    const conversationId = get().activeId
    const entry = get().pending.find((item) => item.localId === localId)
    uploadAborts.get(localId)?.abort()
    uploadAborts.delete(localId)
    updatePending(conversationId, (current) => current.filter((item) => item.localId !== localId))
    // Best-effort release of the uploaded copy. The reader asked for the attachment out of the draft and
    // the draft no longer holds it, which is the outcome they can see and act on; a failed server-side
    // delete leaves a file this conversation will never reference again, and there is no retry a reader
    // could be offered for an object they have already removed. Reporting it would say "could not
    // remove" about a removal that did happen.
    if (entry?.id) await api.assistant.deleteChatFile(entry.id).catch(() => undefined)
  },

  clearAttachments: () => {
    for (const entry of get().pending) {
      if (entry.status !== 'uploading') continue
      uploadAborts.get(entry.localId)?.abort()
      uploadAborts.delete(entry.localId)
    }
    replaceDraft(get().activeId, { pending: [] })
  },
  } satisfies Partial<AssistantState>
}
