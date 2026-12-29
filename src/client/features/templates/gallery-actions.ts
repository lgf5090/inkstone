import { useCallback } from 'react'
import type { CommunityTemplate, NoteTemplate, NoteTemplateCategory } from '@shared/types'
import type { MessageKey } from '@shared/locales/en-US'
import { TEMPLATE_IMPORT_LIMITS } from '@shared/note-templates'
import { parseTemplateProtocol } from '@shared/note-template-render'
import { bodyHasAiSlots, bodyRunsCode, createNoteWithEngine, insertNoteWithEngine } from './template-engine'
import { peekNoteContent } from "@/features/preview/card-content"
import { useNotes } from '../../store/notes'
import { templateOrderValue, useNoteTemplates } from '../../store/note-templates'
import { useSession } from '../../store/session'
import { useUi } from '../../store/ui'
import { confirm } from '../../components/overlay'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import type { GalleryLocalState } from './gallery-state'

const TEMPLATE_NAME_MAX = TEMPLATE_IMPORT_LIMITS.maxNameLength

/**
 * Deleting stays reversible for as long as the toast is on screen, which is the only
 * window an undo button printed on it can honestly promise.
 */
function toastUndoableDelete(count: number, key: MessageKey) {
  if (count <= 0) return
  useUi.getState().toast({
    title: t(key, { value0: count }),
    tone: 'success',
    action: { label: t('common.undo'), run: () => void useNoteTemplates.getState().restoreUndoable() },
  })
}

/**
 * The two directions a note and the library can move in: this note becomes a
 * template, or a template becomes text at the caret of this note. Both need the note
 * that is open behind the panel, so both say so when there is none.
 */
export function useGalleryNoteBridge(state: GalleryLocalState, onClose: () => void) {
  const { setSavingNote } = state
  const activeNoteId = useUi((ui) => ui.activeNoteId)
  const activeTitle = useNotes((notes) => (activeNoteId ? notes.notes[activeNoteId]?.title ?? null : null))
  const saveActiveNoteAsTemplate = useCallback(() => {
    void (async () => {
      if (!activeNoteId) return
      const content = await peekNoteContent(activeNoteId)
      const ui = useUi.getState()
      if (!content || !content.trim()) {
        ui.toast({ title: t('templates.note_has_nothing_to_save'), tone: 'danger' })
        return
      }
      setSavingNote({
        name: (activeTitle ?? t('templates.template_from_note')).slice(0, TEMPLATE_NAME_MAX),
        description: '',
        content,
        categoryId: null,
        tags: [],
      })
    })()
  }, [activeNoteId, activeTitle, setSavingNote])
  const insertActiveNote = useCallback((template: NoteTemplate) => {
    // One call for both syntaxes: `run-shell.ts` is where a body is read as the syntax it is written in, so
    // the card and the chord cannot give the same template two different answers.
    void (async () => {
      if (await insertNoteWithEngine(template))
        onClose()
    })()
  }, [onClose])
  return { saveActiveNoteAsTemplate, insertActiveNote, hasActiveNote: Boolean(activeNoteId && activeTitle) }
}

export function useGalleryFilterActions(state: GalleryLocalState, categories: NoteTemplateCategory[]) {
  const { setFilter } = state
  const toggleTagFilter = useCallback((tag: string) => {
    setFilter((current) => current.kind === 'tag' && current.tag === tag
      ? { kind: 'all' }
      : { kind: 'tag', tag })
  }, [setFilter])
  const deleteCategory = useCallback(async (category: NoteTemplateCategory) => {
    const ok = await confirm({
      title: t('templates.delete_category'),
      description: t('templates.delete_category_confirm', { value0: category.name }),
      confirmLabel: t('templates.delete_category'),
      tone: 'danger',
    })
    if (!ok) return
    const removed = useNoteTemplates.getState().deleteCategory(category.id)
    if (removed)
      toastUndoableDelete(1, 'templates.deleted_category_toast_value0')
    setFilter((current) => current.kind === 'category' && current.id === category.id
      ? { kind: 'all' }
      : current)
  }, [setFilter])
  const categoryName = useCallback((id: string | null) => {
    if (id === null) return t('templates.uncategorized')
    return categories.find((item) => item.id === id)?.name ?? t('templates.uncategorized')
  }, [categories])
  return { toggleTagFilter, deleteCategory, categoryName }
}

export function useGalleryTemplateActions(state: GalleryLocalState, categories: NoteTemplateCategory[]) {
  const { onClose } = state
  const useTemplate = useCallback((template: NoteTemplate) => {
    void (async () => {
      // Whichever syntax the body is written in, this is the one call: `run-shell.ts` reads the body and picks
      // the renderer, and both of them own their toast, their caret and their refusal the same way.
      const made = await createNoteWithEngine(template, null)
      if (made)
        onClose()
    })()
  }, [onClose])
  const deleteTemplate = useCallback(async (template: NoteTemplate) => {
    const ok = await confirm({
      title: t('templates.delete_template'),
      description: t('templates.delete_template_confirm'),
      confirmLabel: t('templates.delete_template'),
      tone: 'danger',
    })
    if (ok && useNoteTemplates.getState().deleteTemplate(template.id))
      toastUndoableDelete(1, 'templates.deleted_templates_toast_value0')
  }, [])
  const importCommunityTemplate = useCallback((item: CommunityTemplate) => {
    void (async () => {
      // Importing is the moment a stranger's template becomes the reader's own: afterwards it runs with the
      // reader's rights, because they have now read it. That is why the question is asked here and not at
      // every use — and why a body with no commands in it needs no question at all.
      const runsCode = bodyRunsCode(item.content)
      const fillsWithAi = bodyHasAiSlots(item.content)
      const protocol = parseTemplateProtocol(item.content)
      if (protocol.errors.length > 0) {
        useUi.getState().toast({ title: t('templates.ai_declaration_invalid'), tone: 'danger' })
        return
      }
      if (runsCode || fillsWithAi) {
        const capability = protocol.ai.enabled
          ? t('templates.community_ai_capabilities', {
            value0: protocol.ai.tools.length > 0 ? protocol.ai.tools.join(', ') : t('templates.import_ai_tools_none'),
          })
          : ''
        const accepted = await confirm({
          title: t('templates.community_import_title'),
          description: `${
            runsCode ? t('templates.community_import_body') : t('templates.community_import_body_ai')
          }${capability ? `\n\n${capability}` : ''}`,
          confirmLabel: t('templates.community_import'),
          tone: 'danger',
        })
        if (!accepted) return
      }
      const match = categories.find((category) => category.name.toLocaleLowerCase() === item.category.toLocaleLowerCase())
      const id = useNoteTemplates.getState().createTemplate({
        name: item.name,
        description: item.description,
        content: item.content,
        categoryId: match?.id ?? null,
        tags: item.tags,
      })
      useUi.getState().toast({
        title: id ? t('templates.community_imported') : t('common.action_failed'),
        tone: id ? 'success' : 'danger',
      })
      // A use counter for the author's statistics. The template the reader imported is in their own library
      // and was reported above; this call only tells the server somebody used it, and nothing on screen
      // reads the count it answers with.
      if (id) void api.communityTemplates.use(item.id).catch(() => {})
    })()
  }, [categories])
  const useCommunityTemplate = useCallback((item: CommunityTemplate) => {
    void (async () => {
      const now = Date.now()
      const template: NoteTemplate = {
        id: item.id,
        categoryId: null,
        name: item.name,
        description: item.description,
        content: item.content,
        tags: item.tags,
        builtin: false,
        isPinned: false,
        isStarred: false,
        createdAt: item.createdAt || now,
        updatedAt: item.createdAt || now,
      }
      // Plan §0.6: a gallery body that runs code is not executed on a reader's word alone. The default
      // posture says "import it first", which is the step where the confirmation happens; the reader who
      // turned the policy to "trusted" has already said they want direct use, and gets the run — under the
      // community profile, which is read-only no matter what the template asks for. An AI slot is the
      // same kind of action: it spends a model turn and the account's tools, so it waits for the same
      // import-first confirmation.
      const protocol = parseTemplateProtocol(template.content)
      if (protocol.errors.length > 0) {
        useUi.getState().toast({ title: t('templates.ai_declaration_invalid'), tone: 'danger' })
        return
      }
      const runsCode = bodyRunsCode(template.content)
      const fillsWithAi = bodyHasAiSlots(template.content)
      if ((runsCode || fillsWithAi) && useSession.getState().settings.templater.communityScriptPolicy === 'readonly') {
        useUi.getState().toast({
          title: t(runsCode ? 'templates.community_direct_blocked' : 'templates.community_direct_blocked_ai'),
          tone: 'warning',
        })
        return
      }
      const made = await createNoteWithEngine(template, null, runsCode ? 'community' : 'library')
      if (made)
        onClose()
    })()
  }, [onClose])
  return { useTemplate, deleteTemplate, importCommunityTemplate, useCommunityTemplate }
}

export function useGalleryCommunityActions(setCommunity: (updater: (current: CommunityTemplate[]) => CommunityTemplate[]) => void) {
  const unpublishCommunityTemplate = useCallback(async (item: CommunityTemplate) => {
    const ok = await confirm({
      title: t('templates.community_unpublish'),
      description: t('templates.community_unpublish_confirm'),
      confirmLabel: t('templates.community_unpublish'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await api.communityTemplates.remove(item.id)
      setCommunity((current) => current.filter((entry) => entry.id !== item.id))
      useUi.getState().toast({ title: t('templates.community_unpublished'), tone: 'success' })
    }
    catch {
      useUi.getState().toast({ title: t('common.action_failed'), tone: 'danger' })
    }
  }, [setCommunity])
  return { unpublishCommunityTemplate }
}

export function useGallerySelectActions(state: GalleryLocalState, visible: NoteTemplate[]) {
  const { setSelectedIds, setSelectMode, setFocusedId } = state
  const exitSelectMode = useCallback(() => {
    setSelectedIds(new Set())
    setSelectMode(false)
    setFocusedId(null)
  }, [setSelectedIds, setSelectMode, setFocusedId])
  const toggleSelectMode = useCallback(() => {
    setSelectMode((current) => !current)
    setSelectedIds(new Set())
    setFocusedId(null)
  }, [setSelectedIds, setSelectMode, setFocusedId])
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [setSelectedIds])
  const toggleSelectAll = useCallback(() => {
    setSelectedIds((current) => {
      if (visible.length > 0 && visible.every((item) => current.has(item.id)))
        return new Set()
      return new Set(visible.map((item) => item.id))
    })
  }, [visible])
  return { exitSelectMode, toggleSelectMode, toggleSelect, toggleSelectAll }
}

/**
 * Batch actions apply one store write per template. Each write re-serializes the
 * whole library, so the count reported back is the number that actually changed
 * rather than the size of the selection.
 */
/**
 * Which category a card drop lands in, and where in it.
 *
 * A tag or favourites view mixes categories the reader cannot see, so a drop there
 * must not move the card between categories: it reorders inside its own. Everywhere
 * else the target card's category is what the pointer visibly said.
 */
export function dropTarget(
  templates: readonly NoteTemplate[],
  source: NoteTemplate,
  target: NoteTemplate,
  after: boolean,
  mixedView: boolean,
): { categoryId: string | null; index: number } {
  const categoryId = mixedView ? source.categoryId : target.categoryId
  const siblings = templates
    .filter((item) => item.categoryId === categoryId && item.id !== source.id)
    .sort((a, b) => templateOrderValue(a) - templateOrderValue(b))
  const at = siblings.findIndex((item) => item.id === target.id)
  if (at < 0) return { categoryId, index: siblings.length }
  return { categoryId, index: at + (after ? 1 : 0) }
}

/**
 * What a click on a card means. In select mode every click is a tick; the star keeps
 * its gesture only where the grid is showing something other than a selection.
 */
export function cardClickAction(selectMode: boolean, modifier: boolean): 'select' | 'star' | 'use' {
  if (selectMode) return 'select'
  if (modifier) return 'star'
  return 'use'
}

/**
 * Where the focused card goes for a keyboard reorder.
 *
 * Up and Down step inside the card's own category, which is what dragging does; Left
 * and Right move it into the neighbouring category of the sidebar order, keeping the
 * card where it was in the list. Returning the full target lets the caller refuse a
 * built-in category rename without duplicating that rule.
 */
export function reorderTarget(
  templates: readonly NoteTemplate[],
  categories: readonly NoteTemplateCategory[],
  focusedId: string | null,
  key: 'up' | 'down' | 'left' | 'right',
): { id: string; categoryId: string | null; index: number } | null {
  const moving = focusedId ? templates.find((item) => item.id === focusedId) : null
  if (!moving) return null
  if (key === 'up' || key === 'down') {
    const ordered = templates
      .filter((item) => item.categoryId === moving.categoryId)
      .sort((a, b) => templateOrderValue(a) - templateOrderValue(b))
    const at = ordered.findIndex((item) => item.id === moving.id)
    const step = key === 'up' ? at - 1 : at + 1
    if (at < 0 || step < 0 || step >= ordered.length) return null
    const siblings = ordered.filter((item) => item.id !== moving.id)
    const target = ordered[step]!
    const index = siblings.findIndex((item) => item.id === target.id) + (key === 'down' ? 1 : 0)
    return { id: moving.id, categoryId: moving.categoryId, index }
  }
  const order = categories.map((item) => item.id)
  const here = moving.categoryId === null ? -1 : order.indexOf(moving.categoryId)
  const step = key === 'left' ? here - 1 : here + 1
  if (here < 0) return order.length && key === 'right' ? { id: moving.id, categoryId: order[0]!, index: 0 } : null
  if (step < 0) return { id: moving.id, categoryId: null, index: 0 }
  if (step >= order.length) return null
  return { id: moving.id, categoryId: order[step], index: 0 }
}

/**
 * Batch actions take the store's batch primitives, so a selection costs one
 * library write instead of one per card. The count reported back is the number
 * that actually changed, not the size of the selection.
 */
export function runBatchStar(templates: readonly NoteTemplate[], starred: boolean): number {
  return useNoteTemplates.getState().applyBatch(
    templates.map((item) => item.id),
    (item) => (item.isStarred === starred ? null : { isStarred: starred }),
  )
}

export function runBatchMove(templates: readonly NoteTemplate[], categoryId: string | null): number {
  return useNoteTemplates.getState().applyBatch(
    templates.map((item) => item.id),
    (item) => (item.categoryId === categoryId ? null : { categoryId }),
  )
}

export function runBatchDelete(templates: readonly NoteTemplate[]): number {
  return useNoteTemplates.getState().removeTemplates(
    templates.filter((item) => !item.builtin).map((item) => item.id),
  )
}

export function useGalleryBatchActions(
  state: GalleryLocalState,
  selectedTemplates: NoteTemplate[],
  allSelectedStarred: boolean,
) {
  const { setSelectedIds, setIsBatchMoving } = state
  const batchToggleStar = useCallback(() => {
    const star = !allSelectedStarred
    const changed = runBatchStar(selectedTemplates, star)
    useUi.getState().toast({
      title: t(star ? 'templates.batch_starred_value0' : 'templates.batch_unstarred_value0', { value0: changed }),
      tone: 'success',
    })
  }, [allSelectedStarred, selectedTemplates])
  const batchMove = useCallback((categoryId: string | null) => {
    const moved = runBatchMove(selectedTemplates, categoryId)
    setSelectedIds(new Set())
    setIsBatchMoving(false)
    useUi.getState().toast({ title: t('templates.batch_moved_value0', { value0: moved }), tone: 'success' })
  }, [selectedTemplates, setSelectedIds, setIsBatchMoving])
  const batchDelete = useCallback(async () => {
    const deletable = selectedTemplates.filter((item) => !item.builtin)
    const ok = await confirm({
      title: t('templates.delete_template'),
      description: t('templates.batch_delete_confirm_value0', { value0: deletable.length }),
      confirmLabel: t('templates.delete_template'),
      tone: 'danger',
    })
    if (!ok) return
    const deleted = runBatchDelete(selectedTemplates)
    setSelectedIds(new Set())
    toastUndoableDelete(deleted, 'templates.batch_deleted_value0')
  }, [selectedTemplates, setSelectedIds])
  return { batchToggleStar, batchMove, batchDelete }
}

export function useGalleryDragActions(state: GalleryLocalState, templates: NoteTemplate[]) {
  const { draggingId, setDraggingId, setDropHint, setDropCategory, filter } = state
  const handleCardDrop = useCallback((target: NoteTemplate, after: boolean) => {
    const source = templates.find((item) => item.id === draggingId)
    if (!source || source.id === target.id) {
      setDraggingId(null)
      setDropHint(null)
      return
    }
    const mixedView = filter.kind === 'tag' || filter.kind === 'favorites'
    const { categoryId, index } = dropTarget(templates, source, target, after, mixedView)
    useNoteTemplates.getState().placeTemplate(source.id, categoryId, index)
    setDraggingId(null)
    setDropHint(null)
  }, [draggingId, templates, filter.kind, setDraggingId, setDropHint])
  const handleCategoryDrop = useCallback((categoryId: string | null) => {
    const source = templates.find((item) => item.id === draggingId)
    if (source) {
      const index = templates.filter((item) => item.categoryId === categoryId && item.id !== source.id).length
      useNoteTemplates.getState().placeTemplate(source.id, categoryId, index)
    }
    setDraggingId(null)
    setDropHint(null)
    setDropCategory(null)
  }, [draggingId, templates, setDraggingId, setDropHint, setDropCategory])
  return { handleCardDrop, handleCategoryDrop }
}
