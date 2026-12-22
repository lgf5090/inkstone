import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { ProjectBoardBundle, ProjectProperty, ProjectViewPatch, ProjectViewType } from '@shared/project/model'
import { projectFilterPrefill } from '@shared/project/view-eval'
import { newProjectId, PROJECT_LIMITS } from '@shared/project/limits'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { confirm } from '../../components/overlay'
import { batchPatchProjectBoard, createProjectCard, createProjectView, deleteProjectCard, deleteProjectView, duplicateProjectCard, duplicateProjectView, patchProjectBoard, patchProjectCard, patchProjectView, undeleteProjectCard, undeleteProjectView } from './api'
import type { createUndoStack } from './undo'
import { viewPatchSnapshot, cardPatchSnapshot } from './board-page-helpers'
import { randomProjectIcon, readRandomIconPref } from './project-icon'
import { useProjectStore } from './store'

export interface UseBoardCommandsOptions {
  boardId: string
  bundle: ProjectBoardBundle | null
  setBundle: Dispatch<SetStateAction<ProjectBoardBundle | null>>
  refresh: () => Promise<void>
  refreshBoard: MutableRefObject<string>
  boardEpoch: MutableRefObject<number>
  undoStack: ReturnType<typeof createUndoStack>
  activeViewId: string | null
  openCardId: string | null
  forgetCard: (cardId: string) => void
  title: string
  busy: boolean
  setTitle: Dispatch<SetStateAction<string>>
  setBusy: Dispatch<SetStateAction<boolean>>
}

export function useBoardCommands(options: UseBoardCommandsOptions) {
  const { boardId, bundle, setBundle, refresh, refreshBoard, boardEpoch, undoStack, activeViewId, openCardId, forgetCard, title, busy, setTitle, setBusy } = options
  const refreshAfterCommand = useCallback(() => refresh().catch((reason: unknown) => {
    useUi.getState().toast({ title: reason instanceof Error ? reason.message : String(reason), tone: 'danger' })
  }), [refresh])

  const addCard = useCallback(async () => {
    const trimmed = title.trim()
    if (!trimmed || busy || !bundle) return
    setBusy(true)
    const epoch = boardEpoch.current
    try {
      const values = projectFilterPrefill(bundle.views.find((view) => view.id === activeViewId)?.fields.filter)
      const card = await createProjectCard(boardId, readRandomIconPref() ? { title: trimmed, values, icon: await randomProjectIcon() } : { title: trimmed, values })
      if (refreshBoard.current !== boardId || boardEpoch.current !== epoch) return
      setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, card.createAt), cards: [...current.cards, card] } : current)
      undoStack.push({
        undo: async () => { await deleteProjectCard(card.id); await refreshAfterCommand() },
        redo: async () => { await undeleteProjectCard(card.id); await refreshAfterCommand() },
      })
      setTitle('')
    } catch (reason) {
      useUi.getState().toast({ title: reason instanceof Error ? reason.message : String(reason), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }, [title, busy, bundle, boardId, activeViewId, refreshAfterCommand])

  const removeCard = useCallback(async (cardId: string) => {
    const ok = await confirm({ title: t('project.board.delete_card'), tone: 'danger', confirmLabel: t('project.boards.delete_confirm') })
    if (!ok) return
    const epoch = boardEpoch.current
    await deleteProjectCard(cardId)
    if (refreshBoard.current !== boardId || boardEpoch.current !== epoch) return
    forgetCard(cardId)
    setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, Date.now()), cards: current.cards.filter((card) => card.id !== cardId) } : current)
    undoStack.push({
      undo: async () => { await undeleteProjectCard(cardId); await refreshAfterCommand() },
      redo: async () => { await deleteProjectCard(cardId); await refreshAfterCommand() },
    })
  }, [boardId, undoStack, refreshAfterCommand, forgetCard])

  const patchCard = useCallback(async (id: string, patch: Record<string, unknown>) => {
    const previous = bundle?.cards.find((card) => card.id === id)
    const epoch = boardEpoch.current
    const updated = await patchProjectCard(id, patch)
    if (refreshBoard.current !== boardId || boardEpoch.current !== epoch) return
    setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, updated.updateAt), cards: current.cards.map((card) => (card.id === id ? updated : card)) } : current)
    if (previous) {
      undoStack.push({
        undo: async () => { await patchProjectCard(id, cardPatchSnapshot(previous, patch)); await refreshAfterCommand() },
        redo: async () => { await patchProjectCard(id, patch); await refreshAfterCommand() },
      })
    }
  }, [bundle, boardId, undoStack, refreshAfterCommand])

  const patchCardsBatch = useCallback(async (patches: { id: string, patch: Record<string, unknown> }[]): Promise<void> => {
    const previous = bundle?.cards.filter((card) => patches.some((entry) => entry.id === card.id)) ?? []
    const epoch = boardEpoch.current
    await batchPatchProjectBoard(boardId, { cards: patches })
    if (refreshBoard.current !== boardId || boardEpoch.current !== epoch) return
    setBundle((current) => current ? {
      ...current,
      cursor: Math.max(current.cursor, Date.now()),
      cards: current.cards.map((card) => {
        const values = patches.find((entry) => entry.id === card.id)?.patch.values as Record<string, string | null> | undefined
        if (!values) return card
        const merged = { ...card.values }
        for (const [key, value] of Object.entries(values)) {
          if (value === null) delete merged[key]
          else merged[key] = value
        }
        return { ...card, values: merged }
      }),
    } : current)
    if (previous.length) {
      undoStack.push({
        undo: async () => {
          await batchPatchProjectBoard(boardId, { cards: previous.map((card) => ({
            id: card.id,
            patch: cardPatchSnapshot(card, patches.find((entry) => entry.id === card.id)?.patch),
          })) })
          await refreshAfterCommand()
        },
        redo: async () => {
          await batchPatchProjectBoard(boardId, { cards: patches })
          await refreshAfterCommand()
        },
      })
    }
  }, [bundle, boardId, undoStack, refreshAfterCommand])

  const dragCards = useCallback(async (patches: { id: string, patch: Record<string, unknown> }[], cardOrder: string[]) => {
    if (!bundle || !activeViewId) return
    const view = bundle.views.find((entry) => entry.id === activeViewId)
    if (!view) return
    const previous = bundle.cards.filter((card) => patches.some((entry) => entry.id === card.id))
    const epoch = boardEpoch.current
    await batchPatchProjectBoard(boardId, {
      cards: patches,
      views: [{ id: view.id, patch: { fields: { cardOrder } } }],
    })
    if (refreshBoard.current !== boardId || boardEpoch.current !== epoch) return
    const updatedAt = Date.now()
    setBundle((current) => {
      if (!current) return current
      const patchValues = new Map(patches.map((entry) => [entry.id, entry.patch.values as Record<string, string | null> | undefined]))
      return {
        ...current,
        cursor: Math.max(current.cursor, updatedAt),
        cards: current.cards.map((card) => {
          const values = patchValues.get(card.id)
          if (!values) return card
          const merged = { ...card.values }
          for (const [key, value] of Object.entries(values)) {
            if (value === null) delete merged[key]
            else merged[key] = value
          }
          return { ...card, values: merged, updateAt: updatedAt }
        }),
        views: current.views.map((entry) => (entry.id === view.id
          ? { ...entry, fields: { ...entry.fields, cardOrder }, updateAt: updatedAt }
          : entry)),
      }
    })
    undoStack.push({
      undo: async () => {
        await batchPatchProjectBoard(boardId, {
          cards: previous.map((card) => ({
            id: card.id,
            patch: cardPatchSnapshot(card, patches.find((entry) => entry.id === card.id)?.patch),
          })),
          views: [{ id: view.id, patch: { fields: { cardOrder: view.fields.cardOrder } } }],
        })
        await refreshAfterCommand()
      },
      redo: async () => {
        await batchPatchProjectBoard(boardId, {
          cards: patches,
          views: [{ id: view.id, patch: { fields: { cardOrder } } }],
        })
        await refreshAfterCommand()
      },
    })
  }, [bundle, boardId, activeViewId, undoStack, setBundle, refreshAfterCommand])

  const applyProperties = useCallback(async (properties: ProjectProperty[], deletedIds: string[] = []) => {
    if (!bundle) return
    const previous = bundle.properties
    const epoch = boardEpoch.current
    const nextIds = new Set(properties.map((property) => property.id))
    const removedIds = [...new Set([
      ...previous.filter((property) => !nextIds.has(property.id)).map((property) => property.id),
      ...deletedIds,
    ])]
    const deletedValuePatches = removedIds.length
      ? bundle.cards.flatMap((card) => {
          const values = Object.fromEntries(removedIds.flatMap((id) => id in card.values ? [[id, card.values[id]!] as const] : []))
          return Object.keys(values).length ? [{ id: card.id, patch: { values } }] : []
        })
      : []
    const result = await patchProjectBoard(boardId, { updatedCardProperties: properties, deletedCardProperties: removedIds, propertyRevision: bundle.propertyRevision })
    if (refreshBoard.current !== boardId || boardEpoch.current !== epoch) return
    setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, result.propertyRevision), properties: result.properties, propertyRevision: result.propertyRevision } : current)
    let revision = result.propertyRevision
    const previousIds = new Set(previous.map((property) => property.id))
    const undoDeletedIds = result.properties.filter((property) => !previousIds.has(property.id)).map((property) => property.id)
    undoStack.push({
      undo: async () => {
        const restored = await patchProjectBoard(boardId, { updatedCardProperties: previous, deletedCardProperties: undoDeletedIds, propertyRevision: revision })
        revision = restored.propertyRevision
        for (let at = 0; at < deletedValuePatches.length; at += PROJECT_LIMITS.batchOperations) {
          await batchPatchProjectBoard(boardId, { cards: deletedValuePatches.slice(at, at + PROJECT_LIMITS.batchOperations) })
        }
        await refreshAfterCommand()
      },
      redo: async () => {
        const reapplied = await patchProjectBoard(boardId, { updatedCardProperties: properties, deletedCardProperties: removedIds, propertyRevision: revision })
        revision = reapplied.propertyRevision
        await refreshAfterCommand()
      },
    })
  }, [bundle, boardId, undoStack, refreshAfterCommand])

  const addGroupOption = useCallback(async (propertyId: string, value: string) => {
    if (!bundle) return
    const properties = bundle.properties.map((property) => (property.id === propertyId
      ? { ...property, options: [...property.options, { id: newProjectId('property'), value, color: '' }] }
      : property))
    await applyProperties(properties)
  }, [bundle, applyProperties])

  // Renaming a column renames the option, so every card wearing it and every other view of it agree.
  const renameGroupOption = useCallback(async (propertyId: string, optionId: string, value: string) => {
    if (!bundle) return
    const properties = bundle.properties.map((property) => (property.id === propertyId
      ? { ...property, options: property.options.map((option) => (option.id === optionId ? { ...option, value } : option)) }
      : property))
    await applyProperties(properties)
  }, [bundle, applyProperties])

  const setGroupOptionColor = useCallback(async (propertyId: string, optionId: string, color: string) => {
    if (!bundle) return
    const properties = bundle.properties.map((property) => (property.id === propertyId
      ? { ...property, options: property.options.map((option) => (option.id === optionId ? { ...option, color } : option)) }
      : property))
    await applyProperties(properties)
  }, [bundle, applyProperties])

  const setIcon = useCallback(async (icon: string) => {
    const previous = bundle?.board.icon ?? ''
    const epoch = boardEpoch.current
    await useProjectStore.getState().setBoardIcon(boardId, icon)
    if (refreshBoard.current !== boardId || boardEpoch.current !== epoch) return
    setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, Date.now()), board: { ...current.board, icon } } : current)
    undoStack.push({
      undo: async () => { await useProjectStore.getState().setBoardIcon(boardId, previous); await refreshAfterCommand() },
      redo: async () => { await useProjectStore.getState().setBoardIcon(boardId, icon); await refreshAfterCommand() },
    })
  }, [boardId, bundle, undoStack, refreshAfterCommand])

  const addView = useCallback(async (viewType: ProjectViewType) => {
    const epoch = boardEpoch.current
    const view = await createProjectView(boardId, viewType)
    if (refreshBoard.current !== boardId || boardEpoch.current !== epoch) return
    setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, view.createAt), views: [...current.views, view] } : current)
    undoStack.push({
      undo: async () => { await deleteProjectView(view.id); await refreshAfterCommand() },
      redo: async () => { await undeleteProjectView(view.id); await refreshAfterCommand() },
    })
  }, [boardId, undoStack, refreshAfterCommand])

  const saveProps = useCallback(async (properties: ProjectProperty[], deletedIds: string[]) => {
    await applyProperties(properties, deletedIds)
  }, [applyProperties])

  const patchView = useCallback(async (viewId: string, patch: ProjectViewPatch) => {
    const previous = bundle?.views.find((view) => view.id === viewId)
    const epoch = boardEpoch.current
    const view = await patchProjectView(viewId, patch)
    if (refreshBoard.current !== boardId || boardEpoch.current !== epoch) return
    setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, view.updateAt), views: current.views.map((entry) => (entry.id === viewId ? view : entry)) } : current)
    if (previous) {
      undoStack.push({
        undo: async () => { await patchProjectView(viewId, viewPatchSnapshot(previous)); await refreshAfterCommand() },
        redo: async () => { await patchProjectView(viewId, patch); await refreshAfterCommand() },
      })
    }
  }, [bundle, boardId, undoStack, refreshAfterCommand])

  const removeView = useCallback(async (viewId: string) => {
    const ok = await confirm({ title: t('project.view.delete'), tone: 'danger', confirmLabel: t('common.delete') })
    if (!ok) return
    const previous = bundle?.views.find((view) => view.id === viewId)
    const epoch = boardEpoch.current
    await deleteProjectView(viewId)
    if (refreshBoard.current !== boardId || boardEpoch.current !== epoch) return
    setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, Date.now()), views: current.views.filter((entry) => entry.id !== viewId) } : current)
    if (previous) {
      undoStack.push({
        undo: async () => { await undeleteProjectView(viewId); await refreshAfterCommand() },
        redo: async () => { await deleteProjectView(viewId); await refreshAfterCommand() },
      })
    }
  }, [bundle, boardId, undoStack, refreshAfterCommand])

  const copyView = useCallback(async (viewId: string) => {
    const epoch = boardEpoch.current
    const view = await duplicateProjectView(viewId)
    if (refreshBoard.current !== boardId || boardEpoch.current !== epoch) return
    setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, view.createAt), views: [...current.views, view] } : current)
    undoStack.push({
      undo: async () => { await deleteProjectView(view.id); await refreshAfterCommand() },
      redo: async () => { await undeleteProjectView(view.id); await refreshAfterCommand() },
    })
  }, [boardId, undoStack, refreshAfterCommand])

  const guard = useCallback((action: () => Promise<void>): Promise<void> => {
    return action().catch((reason: unknown) => {
      useUi.getState().toast({ title: reason instanceof Error ? reason.message : String(reason), tone: 'danger' })
    })
  }, [])
  const guardedPatchCard = useCallback((id: string, patch: Record<string, unknown>) => guard(() => patchCard(id, patch)), [guard, patchCard])
  const guardedPatchCardsBatch = useCallback((patches: { id: string, patch: Record<string, unknown> }[]) => guard(() => patchCardsBatch(patches)), [guard, patchCardsBatch])
  const guardedDeleteCard = useCallback((id: string) => guard(() => removeCard(id)), [guard, removeCard])
  const runUndo = useCallback(() => guard(async () => { await undoStack.undo() }), [guard, undoStack])
  const runRedo = useCallback(() => guard(async () => { await undoStack.redo() }), [guard, undoStack])
  const duplicateOpenCard = useCallback(() => guard(async () => {
    if (!openCardId) return
    const epoch = boardEpoch.current
    const copy = await duplicateProjectCard(openCardId)
    if (refreshBoard.current !== boardId || boardEpoch.current !== epoch) return
    undoStack.push({
      undo: async () => { await deleteProjectCard(copy.id); await refreshAfterCommand() },
      redo: async () => { await undeleteProjectCard(copy.id); await refreshAfterCommand() },
    })
    await refreshAfterCommand()
  }), [guard, boardId, openCardId, undoStack, refreshAfterCommand])
  return {
    addCard,
    removeCard,
    patchCard,
    dragCards,
    applyProperties,
    addGroupOption,
    renameGroupOption,
    setGroupOptionColor,
    setIcon,
    addView,
    saveProps,
    patchView,
    removeView,
    copyView,
    guard,
    guardedPatchCard,
    guardedPatchCardsBatch,
    guardedDeleteCard,
    runUndo,
    runRedo,
    duplicateOpenCard,
  }
}