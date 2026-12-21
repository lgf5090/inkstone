
import { inknoteApi } from './api'
import type { InknotePage, InknotePageContent } from '@shared/inknote/types'
import { emptyPageContent, serializePageContent } from '@shared/inknote/parse'
import { isEmptyPage } from '../../lib/inknote/note-search'
import { samePageOrder } from '../../lib/inknote/history-entry'
import { t } from '../../lib/i18n'
import { randomLocalId } from '../../lib/random-id'
import { enqueuePendingPage } from './offline-library'
import type { InknoteState } from './store-types'
import { message } from './inknote-store-support'
import type { InknoteActionContext } from './inknote-actions-context'

/** Build one domain slice of the Inknote client store. */
export function createInknotePageActions(ctx: InknoteActionContext): Pick<InknoteState, 'setActivePage' | 'touchPage' | 'replacePageContent' | 'insertImageAsset' | 'appendText' | 'savePage' | 'saveAll' | 'retryAutoSnapshot' | 'createPage' | 'duplicatePage' | 'deletePage' | 'clearPage' | 'deleteBlankPages' | 'reorderPages' | 'copyPageTo'> {
  const { set, get, saveTimers, dirtyPages, IMAGE_INSERT_MAX_WIDTH, IMAGE_INSERT_MAX_HEIGHT, cacheUserId, isOfflineError, runAction, cacheAssetUrl, cacheCurrentNote, cacheCurrentLibrary, persist, scheduleSave, flushSettings, currentSnapshot, pushEntry, autoBackup } = ctx
  return {
    setActivePage(id) {
      const index = get().pages.findIndex((page) => page.id === id)
      if (index < 0) return
      void get().savePage(get().activePageId ?? undefined)
      set((state) => ({ activePageId: id, activePageIndex: index, contentVersion: state.contentVersion + 1 }))
    },
    touchPage() {
      const pageId = get().activePageId
      if (pageId) dirtyPages.add(pageId)
      set((state) => ({
        contentVersion: state.contentVersion + 1,
        saveState: state.conflicts[state.activePageId ?? ''] ? 'conflict' : 'pending',
      }))
      if (pageId) scheduleSave(pageId)
    },
    replacePageContent(pageId, content) {
      dirtyPages.add(pageId)
      set((state) => ({
        pages: state.pages.map((page) => page.id === pageId ? { ...page, content } : page),
        contentVersion: state.contentVersion + 1,
      }))
      scheduleSave(pageId)
    },
    async insertImageAsset(noteId, pageId, asset, layerId, sticker) {
      const state = get()
      const page = state.pages.find((entry) => entry.id === pageId)
      if (state.note?.id !== noteId || !page) return false
      const ratio = asset.width && asset.height && asset.width > 0 && asset.height > 0
        ? asset.width / asset.height
        : IMAGE_INSERT_MAX_WIDTH / IMAGE_INSERT_MAX_HEIGHT
      let width = IMAGE_INSERT_MAX_WIDTH
      let height = width / ratio
      if (height > IMAGE_INSERT_MAX_HEIGHT) {
        height = IMAGE_INSERT_MAX_HEIGHT
        width = height * ratio
      }
      const before = serializePageContent(page.content)
      const content: InknotePageContent = {
        ...page.content,
        images: [...page.content.images, {
          id: randomLocalId(),
          x: (1 - width) / 2,
          y: (1 - height) / 2,
          w: width,
          h: height,
          assetId: asset.id,
          url: asset.url,
          rot: 0,
          ...(sticker ? { sticker } : {}),
          ...(layerId ? { layer: layerId } : {}),
        }],
      }
      state.recordContentHistory(pageId, before, serializePageContent(content), 'image')
      state.replacePageContent(pageId, content)
      const saved = await state.savePage(pageId)
      if (saved) {
        try {
          await cacheAssetUrl(asset.url)
        } catch (error) {
          console.warn('[inkstone] Could not cache the inserted Inknote asset:', error)
          set({ offlineCacheError: true })
        }
      }
      return saved
    },
    async appendText(pageId, items) {
      const state = get()
      const page = state.pages.find((entry) => entry.id === pageId)
      if (!page || items.length === 0) return false
      const before = serializePageContent(page.content)
      const content: InknotePageContent = { ...page.content, texts: [...page.content.texts, ...items] }
      state.recordContentHistory(pageId, before, serializePageContent(content), 'assistant')
      state.replacePageContent(pageId, content)
      return await state.savePage(pageId)
    },
    async savePage(pageId) {
      if (get().replaying) return true
      const target = pageId ?? get().activePageId
      if (!target) return true
      const timer = saveTimers.get(target)
      if (timer) { window.clearTimeout(timer); saveTimers.delete(target) }
      return persist(target)
    },
    async saveAll() {
      for (const timer of saveTimers.values()) window.clearTimeout(timer)
      saveTimers.clear()
      await flushSettings()
      const ids = [...dirtyPages]
      let saved = true
      for (const id of ids) {
        if (!await persist(id)) saved = false
      }
      return saved
    },
    async retryAutoSnapshot() {
      await autoBackup.retry()
      return !get().backupError
    },
    async createPage(afterPageId) {
      const note = get().note
      if (!note) return
      const before = currentSnapshot()
      await get().saveAll()
      let page: InknotePage
      let createdOffline = false
      try {
        page = await inknoteApi.createPage(note.id, afterPageId ? { afterPageId } : {})
      } catch (error) {
        const userId = cacheUserId()
        if (!isOfflineError(error) || !userId) {
          set({ error: message(error) })
          return
        }
        const position = afterPageId
          ? get().pages.findIndex((entry) => entry.id === afterPageId) + 1
          : get().pages.length
        page = {
          id: randomLocalId().slice(0, 26),
          position: Math.max(0, position),
          rev: 1,
          updatedAt: Date.now(),
          content: emptyPageContent(),
        }
        try {
          await enqueuePendingPage(userId, {
            id: page.id,
            noteId: note.id,
            afterPageId: afterPageId ?? null,
            createdAt: page.updatedAt,
          })
        } catch (cacheError) {
          set({ error: message(cacheError) })
          return
        }
        createdOffline = true
      }
      const pages = [...get().pages]
      const index = pages.findIndex((entry) => entry.id === page.id)
      if (index < 0) pages.splice(Math.min(pages.length, (afterPageId ? pages.findIndex((entry) => entry.id === afterPageId) + 1 : pages.length)), 0, page)
      const next = pages.map((entry, position) => ({ ...entry, position }))
      set((state) => ({
        pages: next,
        note: state.note ? { ...state.note, pageCount: next.length } : null,
        activePageId: page.id,
        activePageIndex: next.findIndex((entry) => entry.id === page.id),
        contentVersion: state.contentVersion + 1,
        saveState: createdOffline ? 'offline' : 'saved',
      }))
      await Promise.all([cacheCurrentNote(), cacheCurrentLibrary()]).catch((error) => {
        console.warn('[inkstone] Could not cache the new Inknote page:', error)
        set({ offlineCacheError: true })
      })
      const after = currentSnapshot()
      if (before && after) pushEntry({ kind: 'note', before, after, label: 'page-add' })
    },
    async duplicatePage(pageId) {
      const note = get().note
      if (!note) return false
      return await runAction(false, async () => {
        const before = currentSnapshot()
        await get().saveAll()
        const page = await inknoteApi.duplicatePage(note.id, pageId)
        const pages = [...get().pages, page].sort((a, b) => a.position - b.position).map((entry, position) => ({ ...entry, position }))
        set((state) => ({
          pages,
          note: state.note ? { ...state.note, pageCount: pages.length } : null,
          activePageId: page.id,
          activePageIndex: pages.findIndex((entry) => entry.id === page.id),
          contentVersion: state.contentVersion + 1,
        }))
        const after = currentSnapshot()
        if (before && after) pushEntry({ kind: 'note', before, after, label: 'page-duplicate' })
        return true
      })
    },
    async deletePage(pageId) {
      const note = get().note
      if (!note) return false
      return await runAction(false, async () => {
        const before = currentSnapshot()
        const removedIndex = get().pages.findIndex((page) => page.id === pageId)
        const activeId = get().activePageId
        await inknoteApi.deletePage(note.id, pageId)
        dirtyPages.delete(pageId)
        const pages = get().pages.filter((page) => page.id !== pageId).map((page, position) => ({ ...page, position }))
        const remainingActive = pages.findIndex((page) => page.id === activeId)
        const nextIndex = activeId === pageId
          ? Math.max(0, Math.min(removedIndex, pages.length - 1))
          : Math.max(0, remainingActive)
        set((state) => ({
          pages,
          note: state.note ? { ...state.note, pageCount: pages.length } : null,
          activePageId: pages[nextIndex]?.id ?? null,
          activePageIndex: nextIndex,
          contentVersion: state.contentVersion + 1,
        }))
        const after = currentSnapshot()
        if (before && after) pushEntry({ kind: 'note', before, after, label: 'page-delete' })
        return true
      })
    },
    async clearPage(pageId) {
      const page = get().pages.find((entry) => entry.id === pageId)
      if (!page) return false
      return await runAction(false, async () => {
        const before = serializePageContent(page.content)
        const empty = emptyPageContent()
        get().replacePageContent(pageId, empty)
        const saved = await get().savePage(pageId)
        pushEntry({ kind: 'content', pageId, before, after: serializePageContent(empty), label: 'page-clear' })
        return saved
      })
    },
    async deleteBlankPages() {
      const pages = get().pages
      const blanks = pages.filter((page) => isEmptyPage(page.content))
      let removed = 0
      for (const page of blanks) {
        if (get().pages.length <= 1) break
        if (!await get().deletePage(page.id)) break
        removed += 1
      }
      return removed
    },
    async reorderPages(pageIds) {
      const note = get().note
      if (!note) return false
      return await runAction(false, async () => {
        const before = currentSnapshot()
        await inknoteApi.reorderPages(note.id, pageIds)
        const byId = new Map(get().pages.map((page) => [page.id, page]))
        const pages = pageIds.flatMap((id, position) => {
          const page = byId.get(id)
          return page ? [{ ...page, position }] : []
        })
        set((state) => ({ pages, contentVersion: state.contentVersion + 1 }))
        const after = currentSnapshot()
        if (before && after && !samePageOrder(before.pages, after.pages)) pushEntry({ kind: 'note', before, after, label: 'page-order' })
        return true
      })
    },
    async copyPageTo(targetNoteId, pageId) {
      const note = get().note
      if (!note) return
      if (!await get().savePage(pageId)) throw new Error(t('inknote.save_failed'))
      await inknoteApi.copyPage(targetNoteId, note.id, pageId)
      if (targetNoteId === note.id) await get().openNote(note.id)
    },
  }
}
