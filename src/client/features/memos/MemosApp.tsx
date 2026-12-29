import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Menu as MenuIcon, Paperclip, Plus, RefreshCw, Sparkles, StickyNote } from 'lucide-react'
import { DEFAULT_LAYOUT, PANEL_WIDTHS, useUi } from '../../store/ui'
import { Resizer } from "@/features/shell/Resizer"
import { MEMOS_APP_PATH } from '@shared/memos/constants'
import { MEMOS_MESSAGE_KEYS } from '@shared/memos/keys'
import type { Memo, MemoDisplayPreferences, MemoState } from '@shared/memos/types'
import { TooltipIconButton } from '../../components/tooltip-icon-button'
import { Drawer } from '../../components/overlay'
import { useBreakpoint, useMediaQuery } from '../../lib/hooks'
import { navigateToPath, usePathname } from '../../lib/app-history'
import { t, type MessageKey } from '../../lib/i18n'
import { MemoDetail } from './components/MemoDetail'
import { AssistantDock } from "@/features/chat/index"
import { buildMemoPageContext } from './assistant-context'
import { useRevision } from './events'
import { MemoFeedPage } from './pages/MemoFeedPage'
import { MemoAttachmentsPage } from './pages/MemoAttachmentsPage'
import { MemoCalendarPage } from './pages/MemoCalendarPage'
import { MemoExplorePage } from './pages/MemoExplorePage'
import { MemoInboxPage } from './pages/MemoInboxPage'
import { MemoMapPage } from './pages/MemoMapPage'
import { MemoSettingsPage } from './pages/MemoSettingsPage'
import { MemoTrashPage } from './pages/MemoTrashPage'
import { MemoTagsPage } from './pages/MemoTagsPage'
import { MemoReviewPage } from './pages/MemoReviewPage'
import { MemoPlaceholderPage } from './pages/MemoPlaceholderPage'
import { MemoViewsPage } from './pages/MemoViewsPage'
import { parseMemoPath, type MemoRoute } from './route'
import { MemoSidebar } from './sidebar/MemoSidebar'
import {
  loadMemoDisplayPrefs,
  saveMemoDisplayPrefs,
  useMemoSync,
  useMemos,
  type MemoQuery,
} from './state'
import { useMemoSpaces } from './use-memo-spaces'
import { useMemoPreferences } from './use-memo-preferences'
import { useMemoLock } from './memo-lock'
import { useMemoOutbox } from './outbox'
import { useSession } from '../../store/session'
import {
  buildMemoSearch,
  memoFilterExpression,
  navigateMemoUrl,
  readMemoUrlState,
  useMemoSearch,
  type MemoUrlState,
} from './url-state'

const SECTION_KEYS: Partial<Record<MemoRoute['kind'], MessageKey>> = {
  home: 'memos.nav.home',
  explore: 'memos.nav.explore',
  archived: 'memos.nav.archived',
  trash: 'memos.nav.trash',
  tags: 'memos.nav.manage_tags',
  review: 'memos.review.title',
  calendar: 'memos.nav.calendar',
  attachments: 'memos.nav.attachments',
  map: 'memos.nav.map',
  views: 'memos.nav.views',
  inbox: 'memos.nav.inbox',
  setting: 'memos.nav.settings',
  memo: 'memos.detail.title',
}

function sameDisplay(first: MemoDisplayPreferences, second: MemoDisplayPreferences): boolean {
  return first.columns === second.columns
    && first.compact === second.compact
    && first.linkPreview === second.linkPreview
    && first.timeBasis === second.timeBasis
    && first.order === second.order
}

function displayFromUrl(base: MemoDisplayPreferences, url: MemoUrlState): MemoDisplayPreferences {
  return {
    columns: url.columns ?? base.columns,
    compact: url.compact ?? base.compact,
    linkPreview: url.linkPreview ?? base.linkPreview,
    timeBasis: url.orderBy ?? base.timeBasis,
    order: url.order ?? base.order,
  }
}

function sameQuery(current: MemoQuery, next: MemoQuery): boolean {
  return current.state === next.state
    && current.spaceId === next.spaceId
    && current.tag === next.tag
    && current.filter === next.filter
    && current.orderBy === next.orderBy
    && current.order === next.order
}

function initialDisplay(): MemoDisplayPreferences {
  const search = typeof window === 'undefined' ? '' : window.location.search
  return displayFromUrl(loadMemoDisplayPrefs(), readMemoUrlState(search))
}

export function MemosApp(): ReactElement {
  useMemoSync()
  const pathname = usePathname()
  const search = useMemoSearch()
  const userId = useSession((state) => state.user?.id ?? null)
  const outboxCount = useMemoOutbox(userId)
  const preferences = useMemoPreferences()
  const urlState = useMemo(() => readMemoUrlState(search), [search])
  const route = parseMemoPath(pathname)
  const breakpoint = useBreakpoint()
  const desktop = breakpoint === 'desktop'
  const wideDesktop = useMediaQuery('(min-width: 1440px)')
  // A tablet has the room for a 380px column beside the feed, which is the same rule the subscriptions
  // app uses. Only a phone keeps the assistant in its own tab, because there is no honest room for both.
  const dockAvailable = breakpoint !== 'mobile'
  const memoSidebarWidth = useUi((state) => state.memoSidebarWidth)
  const memoDetailWidth = useUi((state) => state.memoDetailWidth)
  const setLayout = useUi((state) => state.setLayout)
  const [display, setDisplay] = useState<MemoDisplayPreferences>(initialDisplay)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [newMemoId, setNewMemoId] = useState<string | null>(null)
  const spaces = useMemoSpaces()
  const listRevision = useRevision('list')
  const detail = useMemos((state) => state.detail)
  const items = useMemos((state) => state.items)
  const assistantDockOpen = useUi((state) => state.assistantDockOpen)
  const detailReturnRef = useRef<{ pathname: string; search: string } | null>(null)
  const revisionRef = useRef(listRevision)
  const spaceTitles = useMemo(
    () => new Map((spaces.data ?? []).map((space) => [space.id, space.title])),
    [spaces.data],
  )

  useEffect(() => {
    useMemoLock.getState().hydrate(userId)
  }, [userId])

  useEffect(() => {
    // Reveals expire even when nothing else on the page moves: a card left open on a desk should not
    // stay legible forever just because the reader stopped interacting with it.
    const timer = window.setInterval(() => useMemoLock.getState().expire(), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const lockPathRef = useRef(pathname)
  useEffect(() => {
    if (lockPathRef.current === pathname) return
    lockPathRef.current = pathname
    if (preferences.preferences.relockOnNavigate) useMemoLock.getState().lockAll()
  }, [pathname, preferences.preferences.relockOnNavigate])

  useEffect(() => {
    setDisplay((current) => {
      const next = displayFromUrl(loadMemoDisplayPrefs(), urlState)
      return sameDisplay(current, next) ? current : next
    })
  }, [urlState])

  const feedState: MemoState = route.kind === 'archived' ? 'archived' : 'normal'
  const routeSpaceId = route.kind === 'space' ? route.spaceId : null
  const feedActive = route.kind === 'home'
    || route.kind === 'archived'
    || route.kind === 'space'
    || (route.kind === 'memo' && desktop)
  const desiredQuery: MemoQuery = {
    state: feedState,
    spaceId: routeSpaceId ?? urlState.spaceId,
    tag: urlState.tag,
    filter: memoFilterExpression(urlState.q, urlState.filter, urlState.quick),
    orderBy: display.timeBasis,
    order: display.order,
  }
  const desiredKey = JSON.stringify(desiredQuery)

  useEffect(() => {
    if (!feedActive) return
    const state = useMemos.getState()
    if (!sameQuery(state.query, desiredQuery)) {
      state.setQuery(desiredQuery)
      void state.load()
      return
    }
    if (state.status === 'idle') void state.load()
  }, [feedActive, desiredKey])

  useEffect(() => {
    if (!feedActive || revisionRef.current === listRevision) return
    revisionRef.current = listRevision
    if (useMemos.getState().status !== 'idle') void useMemos.getState().refresh()
  }, [feedActive, listRevision])

  const applyDisplay = (next: MemoDisplayPreferences, push: boolean): void => {
    setDisplay(next)
    saveMemoDisplayPrefs(next)
    const nextSearch = buildMemoSearch({
      q: urlState.q,
      tag: urlState.tag,
      filter: urlState.filter,
      quick: urlState.quick,
      spaceId: urlState.spaceId,
      orderBy: next.timeBasis,
      order: next.order,
      display: next,
    })
    navigateMemoUrl(pathname, nextSearch, { replace: !push })
  }

  const updateSearch = (patch: Partial<MemoUrlState>): void => {
    const next = { ...urlState, ...patch }
    navigateMemoUrl(pathname, buildMemoSearch({
      q: next.q,
      tag: next.tag,
      filter: next.filter,
      quick: next.quick,
      spaceId: next.spaceId,
      orderBy: display.timeBasis,
      order: display.order,
      display,
    }))
  }

  const openMemo = (id: string): void => {
    if (route.kind !== 'memo') {
      detailReturnRef.current = { pathname, search: window.location.search }
    }
    navigateMemoUrl(`${MEMOS_APP_PATH}/m/${encodeURIComponent(id)}`, window.location.search)
  }

  const closeDetail = (): void => {
    const back = detailReturnRef.current ?? { pathname: MEMOS_APP_PATH, search: '' }
    detailReturnRef.current = null
    navigateMemoUrl(back.pathname, back.search)
  }

  const openTag = (tag: string): void => {
    navigateMemoUrl(MEMOS_APP_PATH, buildMemoSearch({
      tag,
      orderBy: display.timeBasis,
      order: display.order,
      display,
    }))
  }

  const missingSpace = route.kind === 'space' && spaces.status === 'ready' && !spaceTitles.has(route.spaceId)
  const detailId = route.kind === 'memo' ? route.id : null
  const detailSpaceName = detail && detailId && detail.id === detailId && detail.spaceId
    ? spaceTitles.get(detail.spaceId) ?? null
    : null
  const sectionKey = route.kind === 'space' ? null : SECTION_KEYS[route.kind] ?? null
  const sectionLabel = route.kind === 'space'
    ? spaceTitles.get(route.spaceId) ?? t('memos.nav.spaces')
    : sectionKey
      ? t(sectionKey)
      : null

  // The dock's facts follow the same state the feed reads: moving to another space, typing a search, or
  // opening a memo changes what "this page" means, so the chip below the composer must move with it.
  const assistantPageContext = useMemo(() => {
    const querySpaceId = routeSpaceId ?? urlState.spaceId
    const openMemo = route.kind === 'memo' && detail?.id === route.id ? detail : null
    return buildMemoPageContext({
      sectionLabel: openMemo?.title || sectionLabel || t('memos.nav.home'),
      spaceId: querySpaceId,
      spaceName: querySpaceId ? spaceTitles.get(querySpaceId) ?? null : null,
      state: feedState,
      search: urlState.q,
      tag: urlState.tag,
      filterExpression: desiredQuery.filter,
      quick: urlState.quick,
      visible: items.length,
      memos: items,
      openMemo,
    })
  }, [
    route.kind,
    route.kind === 'memo' ? route.id : null,
    detail,
    sectionLabel,
    routeSpaceId,
    urlState,
    spaceTitles,
    feedState,
    desiredQuery.filter,
    items,
  ])

  const sidebar = (
    <MemoSidebar
      pathname={pathname}
      search={search}
      spaces={spaces.data ?? []}
      spacesStatus={spaces.status}
      spacesError={spaces.error}
      onRetrySpaces={spaces.reload}
      onNavigate={() => setSidebarOpen(false)}
    />
  )

  const feed = (
    <MemoFeedPage
      kind={route.kind === 'archived' ? 'archived' : 'home'}
      spaceId={routeSpaceId}
      spaceTitles={spaceTitles}
      newMemoId={newMemoId}
      display={display}
      urlState={urlState}
      onCreated={(memo: Memo) => setNewMemoId(memo.id)}
      onOpen={openMemo}
      onTagPress={openTag}
      onSearch={(q) => updateSearch({ q })}
      onRemoveTag={() => updateSearch({ tag: null })}
      onRemoveFilter={() => updateSearch({ filter: '' })}
      onToggleQuick={(quick) => updateSearch({
        quick: urlState.quick.includes(quick)
          ? urlState.quick.filter((entry) => entry !== quick)
          : [...urlState.quick, quick],
      })}
      onRemoveQuick={(quick) => updateSearch({ quick: urlState.quick.filter((entry) => entry !== quick) })}
      onClearFilters={() => updateSearch({ q: '', tag: null, filter: '', quick: [] })}
      onSortChange={(orderBy, order) => applyDisplay({ ...display, timeBasis: orderBy, order }, true)}
      onDisplayChange={(patch) => applyDisplay({ ...display, ...patch }, false)}
    />
  )

  let content: ReactElement
  if (route.kind === 'home' || route.kind === 'archived' || route.kind === 'space') {
    content = missingSpace ? <MemoPlaceholderPage kind="spaceMissing" /> : feed
  } else if (route.kind === 'trash') {
    content = <MemoTrashPage />
  } else if (route.kind === 'tags') {
    content = <MemoTagsPage />
  } else if (route.kind === 'review') {
    content = <MemoReviewPage relatedId={route.relatedId} />
  } else if (route.kind === 'memo') {
    content = desktop && wideDesktop ? feed : (
      <MemoDetail
        memoId={route.id}
        spaceName={detailSpaceName}
        isNew={newMemoId === route.id}
        onClose={closeDetail}
        onOpen={openMemo}
        onTagPress={openTag}
      />
    )
  } else if (route.kind === 'views') {
    content = <MemoViewsPage />
  } else if (route.kind === 'attachments') {
    content = <MemoAttachmentsPage onOpenMemo={openMemo} />
  } else if (route.kind === 'explore') {
    content = <MemoExplorePage />
  } else if (route.kind === 'setting') {
    content = <MemoSettingsPage />
  } else if (route.kind === 'inbox') {
    content = <MemoInboxPage />
  } else if (route.kind === 'calendar') {
    content = <MemoCalendarPage onOpenMemo={openMemo} />
  } else if (route.kind === 'map') {
    content = <MemoMapPage onOpenMemo={openMemo} />
  } else {
    content = <MemoPlaceholderPage kind="notFound" />
  }

  const showRefresh = route.kind === 'home' || route.kind === 'archived' || route.kind === 'space' || route.kind === 'memo'

  return (
    <section className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]" data-memos-app="">
      <header
        data-print="hide"
        className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2"
      >
        {!desktop ? (
          <TooltipIconButton label={t('memos.header.open_sidebar')} size="sm" onClick={() => setSidebarOpen(true)}>
            <MenuIcon size={16} />
          </TooltipIconButton>
        ) : null}
        <StickyNote size={15} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
        <h1 className="min-w-0 shrink-0 truncate text-[length:var(--text-13-5)] font-semibold text-[var(--text-primary)]">
          {t(MEMOS_MESSAGE_KEYS.appTab)}
        </h1>
        {sectionLabel ? (
          <span className="hidden min-w-0 truncate text-[length:var(--text-11-5)] text-[var(--text-quaternary)] sm:inline">
            {sectionLabel}
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {outboxCount > 0 ? (
            <span role="status" className="rounded-full bg-[var(--warning-soft)] px-2 py-0.5 text-[length:var(--text-11)] text-[var(--warning)]">
              {t('memos.outbox.pending', { count: outboxCount })}
            </span>
          ) : null}
          {dockAvailable ? (
            <TooltipIconButton
              label={t('assistant.dock.toggle')}
              size="sm"
              active={assistantDockOpen}
              onClick={() => useUi.getState().setAssistantDock(!assistantDockOpen)}
            >
              <Sparkles size={14} />
            </TooltipIconButton>
          ) : null}
          <TooltipIconButton
            label={t('attachments.manage')}
            size="sm"
            onClick={() => useUi.getState().setAttachmentHub('memos')}
          >
            <Paperclip size={14} />
          </TooltipIconButton>
          {showRefresh ? (
            <TooltipIconButton
              label={t('memos.header.refresh')}
              size="sm"
              onClick={() => {
                if (route.kind === 'memo') {
                  void useMemos.getState().openDetail(route.id)
                  return
                }
                void useMemos.getState().refresh()
              }}
            >
              <RefreshCw size={14} />
            </TooltipIconButton>
          ) : null}
          {route.kind !== 'home' && route.kind !== 'space' ? (
            <TooltipIconButton
              label={t('memos.header.new')}
              size="sm"
              onClick={() => navigateToPath(MEMOS_APP_PATH)}
            >
              <Plus size={16} />
            </TooltipIconButton>
          ) : null}
        </div>
      </header>
      <div className="relative flex min-h-0 flex-1">
        {desktop ? (
          <>
            <aside style={{ width: memoSidebarWidth }} className="shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
              {sidebar}
            </aside>
            <Resizer
              label={t('memos.resize_sidebar')}
              value={memoSidebarWidth}
              min={PANEL_WIDTHS.memoSidebar.min}
              max={PANEL_WIDTHS.memoSidebar.max}
              onChange={(memoSidebarWidth) => setLayout({ memoSidebarWidth })}
              onReset={() => setLayout({ memoSidebarWidth: DEFAULT_LAYOUT.memoSidebarWidth })}
            />
          </>
        ) : null}
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-memos-page={route.kind}>
          {content}
        </main>
        {desktop && wideDesktop && route.kind === 'memo' ? (
          <>
          <Resizer
            label={t('memos.resize_detail')}
            value={memoDetailWidth}
            min={PANEL_WIDTHS.memoDetail.min}
            max={PANEL_WIDTHS.memoDetail.max}
            invert
            onChange={(memoDetailWidth) => setLayout({ memoDetailWidth })}
            onReset={() => setLayout({ memoDetailWidth: DEFAULT_LAYOUT.memoDetailWidth })}
          />
          <aside
            style={{ width: memoDetailWidth }}
            className="shrink-0 border-l border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            aria-label={t('memos.detail.title')}
            data-memos-detail-panel=""
          >
            <MemoDetail
              memoId={route.id}
              spaceName={detailSpaceName}
              isNew={newMemoId === route.id}
              embedded
              onClose={closeDetail}
              onOpen={openMemo}
              onTagPress={openTag}
            />
          </aside>
          </>
        ) : null}
        {/* The same dock the notebook mounts, under the same conditions: one conversation, and the
            page chip says which Memos screen this turn is about. A phone keeps chat in its own tab. */}
        {assistantDockOpen && dockAvailable ? (
          <AssistantDock surface="memos" pageContext={assistantPageContext} />
        ) : null}
      </div>
      {!desktop ? (
        <Drawer
          open={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          side="left"
          width={280}
          ariaLabel={t('memos.sidebar.product')}
        >
          {sidebar}
        </Drawer>
      ) : null}
    </section>
  )
}
