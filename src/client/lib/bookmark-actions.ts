/** Shared client helper that creates a generalized bookmark with toast feedback and list refresh. */
import type { BookmarkKind } from '@shared/types'
import { BOOKMARKS_CHANGED_EVENT, notesApi } from './api-notes'
import { t } from './i18n'
import { useUi } from '../store/ui'

export async function createBookmarkWithFeedback(input: {
    kind: BookmarkKind
    ref: string
    title: string
    groupName?: string
}): Promise<boolean> {
    try {
        await notesApi.notes.bookmarks.create(input)
        useUi.getState().toast({ title: t('bookmarks.added'), tone: 'success' })
        window.dispatchEvent(new CustomEvent(BOOKMARKS_CHANGED_EVENT))
        return true
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/already exists/i.test(message)) {
            useUi.getState().toast({ title: t('bookmarks.exists'), tone: 'warning' })
            return false
        }
        useUi.getState().toast({ title: t('bookmarks.add_failed'), description: message, tone: 'danger' })
        return false
    }
}