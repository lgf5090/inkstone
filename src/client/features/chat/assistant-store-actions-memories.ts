
import type { AssistantMemory } from '@shared/assistant'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { useNotes } from '../../store/notes'
import type { AssistantState } from './assistant-store-types'
import { toast } from './assistant-store-support'
import type { AssistantStoreGet, AssistantStoreSet } from './assistant-store-types'

function describeMemoryWrite(result: { superseded: AssistantMemory[], reviews: number }): void {
  const parts = [t('assistant.toast.memory_saved')]
  if (result.superseded.length) {
    parts.push(t('assistant.toast.memory_superseded', { count: result.superseded.length }))
  }
  if (result.reviews) parts.push(t('assistant.toast.memory_review'))
  useUi.getState().toast({ title: parts.join(' · '), tone: 'success' })
}

export function createMemoriesActions(set: AssistantStoreSet, get: AssistantStoreGet) {
  return {
  loadMemories: async () => {
    const { memoryQuery, memoryStatus, memoryCategory } = get()
    try {
      const [list, reviews] = await Promise.all([
        api.assistant.memories({
          ...(memoryQuery.trim() ? { q: memoryQuery.trim() } : {}),
          status: memoryStatus,
          ...(memoryCategory ? { category: memoryCategory } : {}),
        }),
        api.assistant.reviews(),
      ])
      set({
        memories: list.memories,
        memoryTotal: list.total,
        memoryCounts: list.counts,
        reviews: reviews.reviews,
      })
    } catch (error) {
      toast(error)
    }
  },

  setMemoryFilter: async (patch) => {
    set({
      ...(patch.query !== undefined ? { memoryQuery: patch.query } : {}),
      ...(patch.status !== undefined ? { memoryStatus: patch.status } : {}),
      ...(patch.category !== undefined ? { memoryCategory: patch.category } : {}),
    })
    await get().loadMemories()
  },

  addMemory: async (content, category) => {
    try {
      const result = await api.assistant.createMemory(content, category)
      describeMemoryWrite(result)
      await get().loadMemories()
    } catch (error) {
      toast(error)
    }
  },

  editMemory: async (id, content, category) => {
    try {
      const result = await api.assistant.updateMemory(id, { content, category })
      describeMemoryWrite(result)
      await get().loadMemories()
    } catch (error) {
      toast(error)
    }
  },

  correctMemory: async (id, content) => {
    try {
      const result = await api.assistant.correctMemory(id, content)
      describeMemoryWrite(result)
      await get().loadMemories()
    } catch (error) {
      toast(error)
    }
  },

  setMemoryStatus: async (id, status) => {
    try {
      await api.assistant.memoryStatus(id, status)
      await get().loadMemories()
    } catch (error) {
      toast(error)
    }
  },

  saveMemoryAsNote: async (id, folderId, title) => {
    const memory = get().memories.find((entry) => entry.id === id)
    if (!memory) return null
    try {
      // The note is made here rather than by the assistant's tools: the reader is choosing a folder and a
      // title in a dialog, and the notes module is what owns creating a note. The server is then told
      // which note this memory became, which is the half that survives a reload.
      const note = await api.notes.create({
        title: title.trim().slice(0, 300) || memory.content.slice(0, 120),
        content: memory.content,
        folderId,
      })
      const { memory: updated } = await api.assistant.memoryNote(id, note.id)
      set((state) => ({
        memories: state.memories.map((entry) => (entry.id === id ? updated : entry)),
      }))
      // The vault's own list is stale until it hears about the new note, and the reader is about to be
      // sent to it.
      void useNotes.getState().openNote(note.id)
      return note.id
    } catch (error) {
      toast(error)
      return null
    }
  },

  removeMemory: async (id) => {
    try {
      await api.assistant.deleteMemory(id)
      await get().loadMemories()
    } catch (error) {
      toast(error)
    }
  },

  resolveReview: async (id, action) => {
    try {
      await api.assistant.resolveReview(id, action)
      await get().loadMemories()
    } catch (error) {
      toast(error)
    }
  },
  } satisfies Partial<AssistantState>
}

