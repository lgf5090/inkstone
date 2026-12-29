import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { AlertTriangle, ArrowLeft, Bell, CloudOff, FileDown, History, MoreHorizontal, PanelLeft, Plus, Settings2, Share2, Sparkles, SquareKanban, Trash2, Users } from 'lucide-react'
import type { ProjectActivityEntry } from '@shared/project/model'
import { projectRoleAtLeast, emptyProjectViewFields, projectPersonLabel } from '@shared/project/model'
import { buildProjectAssistantFacts } from '@shared/project/assistant-context'
import type { AssistantPageContext } from '@shared/assistant'
import { t, useLocale } from '../../lib/i18n'
import { navigateToPath } from '../../lib/app-history'
import { PROJECT_OUTBOX_CHANGED_EVENT, PROJECT_OUTBOX_FLUSHED_EVENT } from '../../lib/runtime'
import { discardProjectWriteConflict, pendingProjectWrites, projectWriteConflicts } from './offline-outbox'
import type { OutboxItem } from '../../lib/db'

import { AssistantDock, useAssistant, useAssistantToolRefresh } from "@/features/assistant-client/index"
import { useUi } from '../../store/ui'
import { Button, IconButton, Avatar } from '../../components/primitives'
import { Input } from '../../components/form'
import { SelectMenu } from '../../components/select-menu'
import { Empty, LoadingBlock } from '../../components/feedback'
import { confirm, Drawer, Menu, type MenuItem } from '../../components/overlay'
import { createCardFromTemplate, fetchBoardActivity, fetchBoardCursor, patchProjectBoard } from './api'
import { createUndoStack } from './undo'
import { useBoardSession } from './use-board-session'
import { useBoardPresence } from './use-board-presence'
import { PROJECT_REALTIME_EVENT, type ProjectRealtimeDetail } from './realtime-events'
import type { SkinTone } from '@shared/types'

import { readSidebarOpenPref, writeSidebarOpenPref } from './project-prefs'
import { useSession } from '../../store/session'
import { useMediaQuery } from '../../lib/hooks'
import { useProjectStore } from './store'
import { ProjectSidebar } from './ProjectSidebar'
import { ImportDialog } from './ImportDialog'
import { BoardViews } from './BoardViews'
import { BoardPropertiesDialog } from './BoardPropertiesDialog'
import { CardDialog } from './CardDialog'
import { ProjectConflictsDialog } from './ProjectConflictsDialog'
import { ShareDialog } from './ShareDialog'
import { MembersDialog } from './MembersDialog'
import { TrashDialog } from './TrashDialog'
import { useProjectWatch } from './use-watch'
import { PROJECT_WRITE_TOOL_NAMES } from '@shared/project/assistant-tools'

import type { Status } from './board-page-helpers'
import { isOfflineReadFailure } from './board-page-helpers'
import { useBoardCommands } from './use-board-commands'
import { BoardActivityModal, BoardIconModal } from './BoardModals'
export function BoardPage({ boardId }: { boardId: string }): ReactElement {
  const [openCardId, setOpenCardId] = useState<string | null>(null)
  const {
    bundle, setBundle, bundleRef, refresh, loadMoreCards, loadingMore, cardsError, usingCachedBundle,
    detailCardId, refreshBoard, boardEpoch, forgetCard,
  } = useBoardSession(boardId, setOpenCardId)
  const [status, setStatus] = useState<Status>('loading')
  const [error, setError] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [activeViewId, setActiveViewId] = useState<string | null>(null)
  const [iconOpen, setIconOpen] = useState(false)
  const [iconTone, setIconTone] = useState<SkinTone>(0)
  const [undoStack] = useState(() => createUndoStack())
  useEffect(() => { undoStack.clear() }, [boardId, undoStack])
  const loadGeneration = useRef(0)
  const activityBoard = useRef(boardId)
  activityBoard.current = boardId
  const activityGeneration = useRef(0)
  const [pendingWrites, setPendingWrites] = useState(0)
  const [conflicts, setConflicts] = useState<OutboxItem[]>([])
  const [showConflicts, setShowConflicts] = useState(false)
  useEffect(() => {
    let alive = true
    const read = (): void => {
      void Promise.all([pendingProjectWrites(), projectWriteConflicts()])
        .then(([count, items]) => { if (alive) { setPendingWrites(count); setConflicts(items) } })
        .catch((cause: unknown) => { console.warn('[inkstone] project outbox count failed:', cause) })
    }
    const onFlushed = (): void => { read(); void refresh() }
    read()
    window.addEventListener(PROJECT_OUTBOX_CHANGED_EVENT, read)
    window.addEventListener(PROJECT_OUTBOX_FLUSHED_EVENT, onFlushed)
    return () => {
      alive = false
      window.removeEventListener(PROJECT_OUTBOX_CHANGED_EVENT, read)
      window.removeEventListener(PROJECT_OUTBOX_FLUSHED_EVENT, onFlushed)
    }
  }, [refresh])
  const [showProps, setShowProps] = useState(false)
  const [showShare, setShowShare] = useState(false)
  const [showMembers, setShowMembers] = useState(false)
  const [showTrash, setShowTrash] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const moreAnchor = useRef<HTMLButtonElement>(null)
  const boardWatch = useProjectWatch('board', boardId)
  const onlineUserIds = useBoardPresence(boardId, status === 'ready' && !usingCachedBundle)
  useEffect(() => {
    const onProjectChange = (event: Event): void => {
      const detail = (event as CustomEvent<ProjectRealtimeDetail>).detail
      if (detail?.boardId !== boardId) return
      void refresh().catch((cause: unknown) => {
        console.warn('[inkstone] project realtime refresh failed:', cause)
      })
    }
    window.addEventListener(PROJECT_REALTIME_EVENT, onProjectChange)
    return () => window.removeEventListener(PROJECT_REALTIME_EVENT, onProjectChange)
  }, [boardId, refresh])
  useAssistantToolRefresh(PROJECT_WRITE_TOOL_NAMES, refresh)
  const [showActivity, setShowActivity] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(readSidebarOpenPref)
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const mobile = useMediaQuery('(max-width: 767px)')
  const narrow = useMediaQuery('(max-width: 639px)')
  const sidebarOpen = mobile ? mobileSidebarOpen : desktopSidebarOpen
  const [activity, setActivity] = useState<ProjectActivityEntry[]>([])
  const [activityStatus, setActivityStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const locale = useLocale()

  const assistantDockOpen = useUi((state) => state.assistantDockOpen)
  const currentUserId = useSession((state) => state.user?.id)
  const boards = useProjectStore((state) => state.boards)
  const ensureBoards = useProjectStore((state) => state.ensureBoards)
  useEffect(() => { void ensureBoards() }, [ensureBoards])
  // The sidebar renames and recolours through the store; the open header must read the same copy.
  const listedBoard = boards.find((entry) => entry.id === boardId)
  const headerTitle = listedBoard?.title || bundle?.board.title || t('project.boards.untitled')
  const headerIcon = listedBoard?.icon || bundle?.board.icon

  const activeView = bundle?.views.find((v) => v.id === activeViewId) ?? bundle?.views[0]
  const assistantContext = useMemo<AssistantPageContext | null>(() => {
    if (!bundle) return null
    return {
      surface: 'project',
      label: bundle.board.title || t('project.boards.untitled'),
      facts: buildProjectAssistantFacts(bundle, activeView?.fields ?? emptyProjectViewFields()),
    }
  }, [bundle, activeView])

  useEffect(() => {
    useAssistant.getState().setDockSurface('project')
    useAssistant.getState().setProjectContext(assistantContext)
    return () => {
      useAssistant.getState().setProjectContext(null)
    }
  }, [assistantContext])

  const retryBoard = () => {
    const generation = ++loadGeneration.current
    setStatus('loading')
    setError(null)
    void refresh()
      .then(() => { if (generation === loadGeneration.current && refreshBoard.current === boardId) setStatus('ready') })
      .catch((reason: unknown) => {
        if (generation !== loadGeneration.current || refreshBoard.current !== boardId) return
        if (bundleRef.current && isOfflineReadFailure(reason)) {
          setStatus('ready')
          setError(null)
          return
        }
        const isNotFound = typeof reason === 'object' && reason !== null && 'status' in reason && (reason as { status: number }).status === 404
        setStatus(isNotFound ? 'notfound' : 'error')
        setError(reason instanceof Error ? reason.message : String(reason))
      })
  }

  const openActivity = () => {
    const generation = ++activityGeneration.current
    setShowActivity(true)
    setActivityStatus('loading')
    fetchBoardActivity(boardId)
      .then((entries) => {
        if (generation === activityGeneration.current && activityBoard.current === boardId) {
          setActivity(entries)
          setActivityStatus('ready')
        }
      })
      .catch(() => { if (generation === activityGeneration.current && activityBoard.current === boardId) setActivityStatus('error') })
  }
  const exportMarkdown = () => {
    window.open(`/api/project/boards/${encodeURIComponent(boardId)}/markdown`, '_blank')
  }
  const discardConflict = async (item: OutboxItem): Promise<void> => {
    const ok = await confirm({ title: t('project.offline.conflict_discard_confirm'), tone: 'danger', confirmLabel: t('project.offline.conflict_discard') })
    if (!ok) return
    try {
      await discardProjectWriteConflict(item.id, item.writeId)
      if (conflicts.length <= 1) setShowConflicts(false)
    } catch (reason) {
      useUi.getState().toast({ title: reason instanceof Error ? reason.message : String(reason), tone: 'danger' })
    }
  }

  useEffect(() => {
    let alive = true
    const generation = ++loadGeneration.current
    setStatus('loading')
    setError(null)
    void refresh()
      .then(() => { if (alive && generation === loadGeneration.current) setStatus('ready') })
      .catch((err: unknown) => {
        if (!alive || generation !== loadGeneration.current) return
        if (bundleRef.current && isOfflineReadFailure(err)) {
          setStatus('ready')
          setError(null)
          return
        }
        const isNotFound = typeof err === 'object' && err !== null && 'status' in err && (err as { status: number }).status === 404
        setStatus(isNotFound ? 'notfound' : 'error')
        setError(err instanceof Error ? err.message : String(err))
      })
    return () => { alive = false }
  }, [boardId, refresh])

  useEffect(() => {
    activityGeneration.current += 1
    setShowActivity(false)
    setActivity([])
    setActivityStatus('idle')
  }, [boardId])

  // Realtime fallback (D-11): the sync hub notifies members on writes, but a tab that misses the
  // notification (or a deployment without the DO) still converges via a quiet 30s refetch.
  useEffect(() => {
    const controller = new AbortController()
    const converge = () => {
      if (typeof document !== 'undefined' && document.hidden) return
      // Ask the cheap question first: an unchanged cursor means the copy on screen is still current,
      // and a busy board's whole-bundle read is the expensive half of this poll.
      fetchBoardCursor(boardId, controller.signal)
        .then(async (cursor) => {
          if (cursor <= (bundleRef.current?.cursor ?? 0)) return
          await refresh()
        })
        .catch(() => { /* best-effort convergence poll: a failed refetch keeps the last good bundle */ return undefined })
    }
    const timer = window.setInterval(converge, 30_000)
    let lastRefetch = Date.now()
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden && Date.now() - lastRefetch > 5_000) {
        lastRefetch = Date.now()
        void refresh().catch(() => { /* best-effort wake-up refetch: the interval still converges on its next beat */ return undefined })
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    return () => {
      window.clearInterval(timer)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
      controller.abort()
    }
  }, [boardId, refresh])

  const {
    addCard, removeCard, patchCard, dragCards, addGroupOption, renameGroupOption, setGroupOptionColor, setIcon,
    addView, saveProps, patchView, removeView, copyView, guard, guardedPatchCard, guardedPatchCardsBatch,
    guardedDeleteCard, runUndo, runRedo, duplicateOpenCard,
  } = useBoardCommands({
    boardId, bundle, setBundle, refresh, refreshBoard, boardEpoch, undoStack, activeViewId, openCardId,
    forgetCard, title, busy, setTitle, setBusy,
  })

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target.isContentEditable) return
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      const overlayOpen = Boolean(document.querySelector('[role="dialog"], [role="menu"]'))
      const currentCard = bundle?.cards.find((card) => card.id === openCardId)
      if (mod && key === 'z') { if (overlayOpen) return; event.preventDefault(); if (event.shiftKey) void runRedo(); else void runUndo() }
      else if (mod && key === 'y') { if (overlayOpen) return; event.preventDefault(); void runRedo() }
      else if (mod && key === 'd' && openCardId && !overlayOpen) { event.preventDefault(); void duplicateOpenCard() }
      else if ((event.key === 'Delete' || event.key === 'Backspace') && openCardId) {
        event.preventDefault()
        if (currentCard && !overlayOpen) void removeCard(openCardId)
        else if (!currentCard) setOpenCardId(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openCardId, bundle, removeCard, runUndo, runRedo, duplicateOpenCard])

  if (status === 'loading') return <LoadingBlock />
  if (status === 'notfound') return <Empty art="select" title={t('project.board.not_found')} action={<Button onClick={() => navigateToPath('/project')}>{t('project.board.back')}</Button>} />
  if (status === 'error' || !bundle) {
    return <Empty art="select" title={t('project.board.load_failed')} description={error ?? undefined} action={<div className="flex flex-wrap justify-center gap-2"><Button variant="primary" onClick={retryBoard}>{t('project.common.retry')}</Button><Button variant="ghost" onClick={() => navigateToPath('/project')}>{t('project.board.back')}</Button></div>} />
  }

  const canEdit = !usingCachedBundle && projectRoleAtLeast(bundle.role, 'editor')
  const isOwner = bundle.board.ownerId === currentUserId
  const openCard = bundle.cards.find((card) => card.id === openCardId) ?? null
  const headerMenuItems: MenuItem[] = []
  if (canEdit) headerMenuItems.push({ id: 'props', label: t('project.props.title'), icon: <Settings2 size={15} />, onSelect: () => setShowProps(true) })
  if (bundle.role === 'admin') headerMenuItems.push({ id: 'members', label: t('project.members.title'), icon: <Users size={15} />, onSelect: () => setShowMembers(true) })
  if (isOwner) headerMenuItems.push({ id: 'share', label: t('project.share.title'), icon: <Share2 size={15} />, onSelect: () => setShowShare(true) })
  headerMenuItems.push({
    id: 'watch',
    label: boardWatch.watching ? t('project.watch.off') : t('project.watch.on'),
    icon: <Bell size={15} />,
    disabled: boardWatch.status !== 'ready',
    onSelect: () => { void boardWatch.toggle() },
  })
  if (bundle.role === 'admin') headerMenuItems.push({ id: 'trash', label: t('project.trash.title'), icon: <Trash2 size={15} />, onSelect: () => setShowTrash(true) })
  headerMenuItems.push(
    { id: 'activity', label: t('project.board.activity'), icon: <History size={15} />, onSelect: openActivity },
    { id: 'export', label: t('project.board.export_md'), icon: <FileDown size={15} />, onSelect: exportMarkdown },
    { id: 'assistant', label: t('assistant.dock.toggle'), icon: <Sparkles size={15} />, onSelect: () => useUi.getState().toggleAssistantDock() },
  )

  return (
    <div className="flex h-full w-full min-w-0 bg-[var(--bg-base)]" data-project-board-page={boardId}>
      {mobile
        ? mobileSidebarOpen && (
          <Drawer open side="left" width={320} leftOffset={48} title={t('project.title')} onClose={() => setMobileSidebarOpen(false)}>
            <ProjectSidebar boards={boards} onImport={() => setShowImport(true)} embedded />
          </Drawer>
        )
        : desktopSidebarOpen && <ProjectSidebar boards={boards} onImport={() => setShowImport(true)} />}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {usingCachedBundle && (
          <div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            <CloudOff size={15} aria-hidden="true" />
            <span className="font-medium">{t('project.offline.cached_title')}</span>
            <span>{t('project.offline.cached_description')}</span>
            <Button size="sm" variant="ghost" onClick={retryBoard}>{t('project.common.retry')}</Button>
          </div>
        )}
        <header className={`flex shrink-0 gap-2 border-b border-[var(--border-subtle)] px-3 py-2 ${narrow ? 'flex-col' : 'flex-wrap items-center'}`}>
          <div className={narrow ? 'flex min-w-0 items-center gap-2' : 'contents'}>
            <IconButton label={t('project.board.back')} size="sm" onClick={() => navigateToPath('/project')}>
              <ArrowLeft size={16} />
            </IconButton>
            <IconButton
              label={t('project.board.toggle_sidebar')}
              size="sm"
              active={sidebarOpen}
              onClick={() => {
                if (mobile) setMobileSidebarOpen((v) => !v)
                else setDesktopSidebarOpen((v) => { writeSidebarOpenPref(!v); return !v })
              }}
            >
              <PanelLeft size={16} />
            </IconButton>
            <button type="button" aria-label={t('project.board.change_icon')} disabled={!canEdit} className="flex size-7 shrink-0 items-center justify-center rounded-[var(--r-md)] bg-[var(--accent-soft)] text-[length:var(--text-14)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-50" onClick={() => setIconOpen(true)}>
              {headerIcon || <SquareKanban size={16} className="text-[var(--accent-on-soft)]" />}
            </button>
            <h1 className={`min-w-0 truncate text-[length:var(--text-13)] font-semibold text-[var(--text-primary)] ${narrow ? 'flex-1' : ''}`}>
              {headerTitle}
            </h1>
          </div>
          {!narrow && (
            <>
              {onlineUserIds.length > 0 && (
                <div
                  className="flex shrink-0 items-center -space-x-2"
                  role="status"
                  aria-label={t('project.presence.label', { count: onlineUserIds.length })}
                >
                  {onlineUserIds.slice(0, 4).map((userId) => (
                    <span key={userId} title={projectPersonLabel(bundle.people, userId)} className="rounded-full ring-2 ring-[var(--bg-elevated)]">
                      <Avatar src={bundle.people[userId]?.avatarUrl} name={projectPersonLabel(bundle.people, userId)} size={22} />
                    </span>
                  ))}
                  {onlineUserIds.length > 4 && (
                    <span className="flex h-[22px] min-w-[22px] items-center justify-center rounded-full bg-[var(--bg-sunken)] px-1 text-[length:var(--text-10)] text-[var(--text-secondary)] ring-2 ring-[var(--bg-elevated)]">
                      +{onlineUserIds.length - 4}
                    </span>
                  )}
                </div>
              )}
              {pendingWrites > 0 && (
                <span role="status" className="shrink-0 rounded-[var(--r-sm)] bg-[var(--accent-soft)] px-2 py-1 text-[length:var(--text-11)] text-[var(--text-secondary)]">
                  {t('project.offline.pending', { count: pendingWrites })}
                </span>
              )}
              {conflicts.length > 0 && (
                <Button size="sm" variant="ghost" onClick={() => setShowConflicts(true)}>
                  <AlertTriangle size={14} className="text-[var(--danger)]" aria-hidden="true" />
                  {t('project.offline.conflicts_badge', { count: conflicts.length })}
                </Button>
              )}
              <span className="ml-auto shrink-0 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {bundle.cardsHasMore
                  ? t('project.board.cards_loaded', { loaded: bundle.cards.length, total: bundle.cardCount ?? bundle.cards.length })
                  : t('project.board.cards_count', { count: bundle.cardCount ?? bundle.cards.length })}
              </span>
              {bundle.cardsHasMore && (
                <Button size="sm" variant="ghost" disabled={loadingMore} onClick={() => void loadMoreCards()}>
                  {loadingMore ? t('common.loading') : t('project.board.load_more')}
                </Button>
              )}
              {cardsError && (
                <span role="alert" className="flex shrink-0 items-center gap-1 text-[length:var(--text-11)] text-[var(--danger)]">
                  {t('project.common.load_failed')}
                  <Button size="sm" variant="ghost" onClick={() => void loadMoreCards()}>{t('project.common.retry')}</Button>
                </span>
              )}
              {canEdit && (
                <IconButton label={t('project.props.title')} size="sm" onClick={() => setShowProps(true)}>
                  <Settings2 size={16} />
                </IconButton>
              )}
              {bundle.role === 'admin' && (
                <IconButton label={t('project.members.title')} size="sm" onClick={() => setShowMembers(true)}>
                  <Users size={16} />
                </IconButton>
              )}
              {isOwner && (
                <IconButton label={t('project.share.title')} size="sm" onClick={() => setShowShare(true)}>
                  <Share2 size={16} />
                </IconButton>
              )}
              {boardWatch.status === 'error' && !usingCachedBundle && (
                <span role="alert" className="flex items-center gap-1">
                  <span className="sr-only text-[length:var(--text-11)] text-[var(--danger)] xl:not-sr-only">{t('project.common.load_failed')}</span>
                  <Button size="sm" variant="ghost" onClick={boardWatch.retry}>{t('project.common.retry')}</Button>
                </span>
              )}
              <IconButton label={boardWatch.watching ? t('project.watch.off') : t('project.watch.on')} size="sm" active={boardWatch.watching} disabled={boardWatch.status !== 'ready'} onClick={() => { void boardWatch.toggle() }}><Bell size={16} /></IconButton>
              {bundle.role === 'admin' && (
                <IconButton label={t('project.trash.title')} size="sm" onClick={() => setShowTrash(true)}><Trash2 size={16} /></IconButton>
              )}
              <IconButton label={t('project.board.activity')} size="sm" onClick={openActivity}><History size={16} /></IconButton>
              <IconButton label={t('project.board.export_md')} size="sm" onClick={exportMarkdown}><FileDown size={16} /></IconButton>
              <IconButton
                label={t('assistant.dock.toggle')}
                size="sm"
                active={assistantDockOpen}
                onClick={() => useUi.getState().toggleAssistantDock()}
              >
                <Sparkles size={16} />
              </IconButton>
            </>
          )}
          {narrow && (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {pendingWrites > 0 && (
                <span role="status" className="shrink-0 rounded-[var(--r-sm)] bg-[var(--accent-soft)] px-2 py-1 text-[length:var(--text-11)] text-[var(--text-secondary)]">
                  {t('project.offline.pending', { count: pendingWrites })}
                </span>
              )}
              {conflicts.length > 0 && (
                <Button size="sm" variant="ghost" onClick={() => setShowConflicts(true)}>
                  <AlertTriangle size={14} className="text-[var(--danger)]" aria-hidden="true" />
                  {t('project.offline.conflicts_badge', { count: conflicts.length })}
                </Button>
              )}
              <span className="shrink-0 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                {bundle.cardsHasMore
                  ? t('project.board.cards_loaded', { loaded: bundle.cards.length, total: bundle.cardCount ?? bundle.cards.length })
                  : t('project.board.cards_count', { count: bundle.cardCount ?? bundle.cards.length })}
              </span>
              {bundle.cardsHasMore && (
                <Button size="sm" variant="ghost" disabled={loadingMore} onClick={() => void loadMoreCards()}>
                  {loadingMore ? t('common.loading') : t('project.board.load_more')}
                </Button>
              )}
              {cardsError && (
                <span role="alert" className="flex shrink-0 items-center gap-1 text-[length:var(--text-11)] text-[var(--danger)]">
                  {t('project.common.load_failed')}
                  <Button size="sm" variant="ghost" onClick={() => void loadMoreCards()}>{t('project.common.retry')}</Button>
                </span>
              )}
              {boardWatch.status === 'error' && !usingCachedBundle && (
                <span role="alert" className="flex items-center gap-1">
                  <span className="sr-only text-[length:var(--text-11)] text-[var(--danger)]">{t('project.common.load_failed')}</span>
                  <Button size="sm" variant="ghost" onClick={boardWatch.retry}>{t('project.common.retry')}</Button>
                </span>
              )}
              <span className="ml-auto flex shrink-0 items-center">
                <IconButton ref={moreAnchor} label={t('project.board.more')} size="sm" onClick={() => setMoreOpen(true)}>
                  <MoreHorizontal size={16} />
                </IconButton>
                <Menu anchor={moreAnchor} open={moreOpen} onClose={() => setMoreOpen(false)} items={headerMenuItems} align="end" label={t('project.board.more')} />
              </span>
            </div>
          )}
        </header>
      {canEdit && (
        <form
          className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault()
            void addCard()
          }}
        >
          <Input
            className="min-w-0 flex-1"
            value={title}
            disabled={!canEdit || busy}
            placeholder={t('project.board.card_placeholder')}
            aria-label={t('project.board.card_placeholder')}
            onChange={(event) => setTitle(event.target.value)}
          />
          <Button type="submit" variant="primary" disabled={!canEdit || busy || !title.trim()} icon={<Plus size={15} />}>
            {t('project.board.new_card')}
          </Button>
          {canEdit && bundle.cards.some((card) => card.isTemplate) && (
            <SelectMenu
              className="w-36"
              value=""
              label={t('project.card.from_template')}
              placeholder={t('project.card.from_template')}
              onChange={(templateId) => {
                if (!templateId) return
                void createCardFromTemplate(boardId, templateId)
                  .then((card) => setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, card.createAt), cards: [...current.cards, card] } : current))
                  .catch((reason: unknown) => { useUi.getState().toast({ title: reason instanceof Error ? reason.message : String(reason), tone: 'danger' }) })
              }}
              options={bundle.cards.filter((card) => card.isTemplate).map((card) => ({ value: card.id, label: card.title }))}
            />
          )}
        </form>
      )}
      <BoardViews
        bundle={bundle}
        canEdit={canEdit}
        onDeleteCard={guardedDeleteCard}
        onCreateView={(type) => guard(() => addView(type))}
        onOpenCard={setOpenCardId}
        onPatchView={patchView}
        onDeleteView={(id) => guard(() => removeView(id))}
        onDuplicateView={(id) => guard(() => copyView(id))}
        onActiveViewChange={setActiveViewId}
        onPatchCard={guardedPatchCard}
        onPatchCardsBatch={guardedPatchCardsBatch}
        onDragCards={dragCards}
        onAddGroupOption={addGroupOption}
        onRenameGroupOption={renameGroupOption}
        onSetGroupOptionColor={setGroupOptionColor}
        onCardCreated={(card) => setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, card.createAt), cards: [...current.cards, card] } : current)}
        onRefresh={refresh}
      />
      </div>
      {assistantDockOpen && (
        <AssistantDock surface="project" pageContext={assistantContext} />
      )}
      {showImport && <ImportDialog onClose={() => setShowImport(false)} />}
      {showProps && (
        <BoardPropertiesDialog
          boardId={boardId}
          properties={bundle.properties}
          onClose={() => setShowProps(false)}
          onSave={saveProps}
        />
      )}
      {showTrash && <TrashDialog boardId={boardId} onClose={() => setShowTrash(false)} onRestored={() => { void refresh() }} />}
      {showShare && <ShareDialog boardId={boardId} properties={bundle.properties} onClose={() => setShowShare(false)} />}
      {showMembers && (
        <MembersDialog
          boardId={boardId}
          boardType={bundle.board.type}
          minimumRole={bundle.board.minimumRole}
          canManageVisibility={isOwner}
          onClose={() => setShowMembers(false)}
          onBoardPatched={(patch) => guard(async () => {
            const result = await patchProjectBoard(boardId, patch)
            setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, result.board.updateAt), board: result.board } : current)
          })}
        />
      )}
      {iconOpen && <BoardIconModal tone={iconTone} onTone={setIconTone} onClose={() => setIconOpen(false)} onPick={(glyph) => { void setIcon(glyph); setIconOpen(false) }} />}
      {showActivity && <BoardActivityModal status={activityStatus} activity={activity} cards={bundle.cards} locale={locale} onClose={() => setShowActivity(false)} onRetry={openActivity} />}
      {showConflicts && (
        <ProjectConflictsDialog items={conflicts} onDiscard={(item) => void discardConflict(item)} onClose={() => setShowConflicts(false)} />
      )}
      {openCard && (
        <CardDialog
          key={openCard.id}
          card={openCard}
          properties={bundle.properties}
          members={bundle.members}
          people={bundle.people}
          contents={bundle.contents.filter((content) => content.cardId === openCard.id)}
          siblings={bundle.cards}
          canEdit={canEdit}
          detailTruncated={Boolean(bundle.contentsTruncated || bundle.commentsTruncated || detailCardId === openCardId)}
          onClose={() => setOpenCardId(null)}
          onDelete={(id) => void removeCard(id)}
          onUpdated={(updated) => setBundle((current) => current ? { ...current, cursor: Math.max(current.cursor, updated.updateAt), cards: current.cards.map((card) => (card.id === updated.id ? updated : card)) } : current)}
          onRefresh={() => { void refresh().catch((reason: unknown) => { useUi.getState().toast({ title: reason instanceof Error ? reason.message : String(reason), tone: 'danger' }) }) }}
          onOpenCard={setOpenCardId}
          onPatchCard={patchCard}
          onCommand={(command) => undoStack.push(command)}
        />
      )}
    </div>
  )
}