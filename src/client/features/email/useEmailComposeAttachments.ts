import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { EditorView } from '@codemirror/view'
import type { EmailAccount } from '@shared/email/model'
import { EMAIL_ATTACHMENT_MAX_BYTES, EMAIL_ATTACHMENT_TOTAL_MAX_BYTES } from '@shared/email/model'
import { t } from '../../lib/i18n'
import { attachmentHubApi } from "@/features/attachment-hub/api"
import { composeService } from './compose-service'
import type { ComposeAttachment } from './compose-fields'
import { INLINE_IMAGE_TYPES, inlineImageAlt } from './compose-fields'

interface ComposeAttachmentsOptions {
  account: EmailAccount
  draft: string | null
  busy?: boolean
  attachments: ComposeAttachment[]
  setAttachments: Dispatch<SetStateAction<ComposeAttachment[]>>
  saveDraft: (silent?: boolean) => Promise<string | null>
  noteDraftRevision?: (updatedAt: number) => void
  setError: (message: string | null) => void
  setBody: Dispatch<SetStateAction<string>>
  view: RefObject<EditorView | null>
  toast: (title: string, tone?: 'default' | 'danger') => void
}

export interface ComposeAttachments {
  addFiles: (files: FileList | readonly File[] | null) => Promise<void>
  insertImage: (file: File) => Promise<void>
  removeAttachment: (attachment: ComposeAttachment) => Promise<void>
}

export function useEmailComposeAttachments(options: ComposeAttachmentsOptions): ComposeAttachments {
  const {
    account,
    draft,
    busy = false,
    attachments,
    setAttachments,
    saveDraft,
    noteDraftRevision,
    setError,
    setBody,
    view: viewRef,
    toast,
  } = options

  const refuseWhileBusy = (): boolean => {
    if (!busy) return false
    toast(t('email.compose.attachments_busy'), 'default')
    return true
  }

  const addFiles = async (files: FileList | readonly File[] | null): Promise<void> => {
    if (!files?.length) return
    if (refuseWhileBusy()) return
    setError(null)
    let activeDraft = draft
    let total = attachments.reduce((sum, entry) => sum + entry.size, 0)
    for (const file of Array.from(files)) {
      if (file.size > EMAIL_ATTACHMENT_MAX_BYTES) {
        toast(t('email.compose.attachment_too_large'), 'danger')
        continue
      }
      if (total + file.size > EMAIL_ATTACHMENT_TOTAL_MAX_BYTES) {
        toast(t('email.compose.attachments_total_too_large'), 'danger')
        break
      }
      try {
        if (!activeDraft) {
          activeDraft = await saveDraft()
          if (!activeDraft) {
            if (!refuseWhileBusy()) toast(t('email.compose.attachments_busy'), 'default')
            return
          }
        }
        const uploaded = await attachmentHubApi.upload('email', file)
        const linked = await composeService.linkAttachment(account.id, activeDraft, uploaded.id)
        total += uploaded.size
        if (typeof linked.updatedAt === 'number') noteDraftRevision?.(linked.updatedAt)
        setAttachments((current) => [...current, {
          id: uploaded.id,
          filename: uploaded.filename,
          mime: uploaded.mime,
          size: uploaded.size,
          contentId: linked.contentId,
          disposition: linked.disposition,
          version: linked.createdAt,
        }])
        if (linked.scheduledInvalidated) toast(t('email.compose.schedule_invalidated'), 'danger')
      } catch (reason) {
        toast((reason as Error).message, 'danger')
      }
    }
  }

  const insertImage = async (file: File): Promise<void> => {
    if (refuseWhileBusy()) return
    if (!INLINE_IMAGE_TYPES.has(file.type)) {
      toast(t('email.compose.image_type_invalid'), 'danger')
      return
    }
    if (file.size > EMAIL_ATTACHMENT_MAX_BYTES) {
      toast(t('email.compose.attachment_too_large'), 'danger')
      return
    }
    const total = attachments.reduce((sum, entry) => sum + entry.size, 0)
    if (total + file.size > EMAIL_ATTACHMENT_TOTAL_MAX_BYTES) {
      toast(t('email.compose.attachments_total_too_large'), 'danger')
      return
    }
    setError(null)
    let activeDraft = draft
    try {
      if (!activeDraft) {
        activeDraft = await saveDraft()
        if (!activeDraft) {
          if (!refuseWhileBusy()) toast(t('email.compose.attachments_busy'), 'default')
          return
        }
      }
      const uploaded = await attachmentHubApi.upload('email', file)
      const linked = await composeService.linkAttachment(account.id, activeDraft, uploaded.id, { inline: true })
      if (!linked.contentId) {
        toast(t('email.compose.image_failed'), 'danger')
        return
      }
      const markdown = `![${inlineImageAlt(uploaded.filename)}](cid:${linked.contentId})`
      const view = viewRef.current
      if (view) {
        const range = view.state.selection.main
        const before = view.state.sliceDoc(0, range.from)
        const after = view.state.sliceDoc(range.to)
        const prefix = before && !before.endsWith('\n') ? '\n\n' : ''
        const suffix = after && !after.startsWith('\n') ? '\n\n' : ''
        const insert = `${prefix}${markdown}${suffix}`
        view.dispatch({
          changes: { from: range.from, to: range.to, insert },
          selection: { anchor: range.from + insert.length },
        })
        view.focus()
      } else {
        setBody((current) => `${current}${current.endsWith('\n') ? '' : '\n\n'}${markdown}`)
      }
      if (typeof linked.updatedAt === 'number') noteDraftRevision?.(linked.updatedAt)
      setAttachments((current) => [...current, {
        id: uploaded.id,
        filename: uploaded.filename,
        mime: uploaded.mime,
        size: uploaded.size,
        contentId: linked.contentId,
        disposition: linked.disposition,
        version: linked.createdAt,
      }])
      if (linked.scheduledInvalidated) toast(t('email.compose.schedule_invalidated'), 'danger')
    } catch (reason) {
      toast((reason as Error).message, 'danger')
    }
  }

  const removeAttachment = async (attachment: ComposeAttachment): Promise<void> => {
    if (refuseWhileBusy()) return
    if (!draft) return
    try {
      const unlinked = await composeService.unlinkAttachment(account.id, draft, attachment.id)
      if (typeof unlinked?.updatedAt === 'number') noteDraftRevision?.(unlinked.updatedAt)
      setAttachments((current) => current.filter((entry) => entry.id !== attachment.id))
      if (unlinked?.scheduledInvalidated) toast(t('email.compose.schedule_invalidated'), 'danger')
    } catch (reason) {
      toast((reason as Error).message, 'danger')
    }
  }

  return { addFiles, insertImage, removeAttachment }
}
