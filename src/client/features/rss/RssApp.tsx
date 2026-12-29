/**
 * The RSS container: the app that answers at `/rss`.
 *
 * It owns the frame the placeholder used to draw — same header height, same tokens — and the
 * responsive decision the other containers make too: three panes when there is room for three, one
 * pane and a back button when there is not. The rail is the only pane that can be hidden on a wide
 * screen, because it is the only one whose contents are reachable another way (the channel name in
 * the header opens the same list).
 *
 * Loading is deliberately on mount rather than at boot. A reader who never opens this tab should not
 * pay for a library they will not read, and the Worker should not answer for it either.
 */
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { CircleHelp, PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Rss, Search, Settings, Sparkles } from 'lucide-react'
import { cn } from '../../lib/cn'
import { t } from '../../lib/i18n'
import { IS_DEMO_MODE } from '../../lib/runtime'
import { useSession } from '../../store/session'
import { useNotes } from '../../store/notes'
import { useUi } from '../../store/ui'
import { Button, IconButton } from '../../components/primitives'
import { Modal, Tooltip, hasOpenLayer } from '../../components/overlay'
import { isEditableTarget } from '../../lib/hotkeys'
import { channelEntries, channelKey, findEntry, unreadCounts } from '@shared/rss/reading'
import { RSS_LIMITS } from '@shared/rss/model'
import type { AssistantPageContext } from '@shared/assistant'
import { AssistantDock } from "@/features/chat/AssistantDock"
import { useAssistant } from "@/features/chat/assistant-store"
import { takeRssSection } from './rss-commands'
import { useRss } from './store'
import { RssChannelRail } from './RssChannelRail'
import { RssArticleList } from './RssArticleList'
import { MAX_LIST_WIDTH, MIN_LIST_WIDTH } from './RssListParts'
import { RssReader } from './RssReader'
import { SubscriptionCenter } from './SubscriptionCenter'
import { RssSearchPanel } from './RssSearchPanel'
import { RssKeys } from './RssKeys'
import { RssSettings } from "@/features/settings/RssSettings"

type Pane = 'rail' | 'list' | 'reader'

const RAIL_WIDTH = 224
const MIN_READER_WIDTH = 480

export function RssApp(): ReactElement {
  const status = useRss(state => state.status)
  const offline = useRss(state => state.offline)
  const saveError = useRss(state => state.saveError)
  const library = useRss(state => state.library)
  const articles = useRss(state => state.articles)
  const channel = useRss(state => state.channel)
  const refreshing = useRss(state => state.refreshing)
  const progress = useRss(state => state.progress)
  const refresh = useRss(state => state.refresh)
  const retrySave = useRss(state => state.retrySave)
  const userId = useSession(state => state.user?.id)
  const keyboardShortcuts = useSession(state => state.settings.rss.keyboardShortcuts)
  const listWidth = useSession(state => state.settings.rss.listWidth)
  const [pane, setPane] = useState<Pane>('list')
  const railPanelRef = useRef<HTMLDivElement>(null)
  const railTriggerRef = useRef<HTMLButtonElement>(null)
  const [railHidden, setRailHidden] = useState(false)
  const [center, setCenter] = useState<'manage' | 'add' | 'discover' | null>(null)
  const [addUrl, setAddUrl] = useState('')
  const [deepEntry, setDeepEntry] = useState('')
  const [preferences, setPreferences] = useState(false)
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches)
  const [viewportWidth, setViewportWidth] = useState(() => typeof window !== 'undefined' ? window.innerWidth : 0)
  // The dock needs a third column, not a three-pane rail: 768px is where this app already lets
  // two panes share the screen, so it is where the assistant column stops taking a pane.
  const [dockable, setDockable] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches)
  const assistantDockOpen = useUi(state => state.assistantDockOpen)
  const assistantDockWidth = useUi(state => state.assistantDockWidth)
  const viewKey = channelKey(channel)
  const viewFilter = useRss(state => state.views[viewKey]?.filter ?? 'all')
  const viewQuery = useRss(state => state.views[viewKey]?.query ?? '')
  const viewEntryId = useRss(state => state.views[viewKey]?.entryId ?? '')

  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px)')
    const onChange = (): void => setWide(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    const query = window.matchMedia('(min-width: 768px)')
    const onChange = (): void => setDockable(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    let frame = 0
    const onResize = (): void => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        setViewportWidth(window.innerWidth)
      })
    }
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [])

  // Below the three-pane breakpoint the rail is a pane of its own — a full screen on a phone, a
  // floating drawer on a tablet — so the same gesture has to drive `pane`. Above it the rail is in
  // flow and only `railHidden` means anything. One handler, because the reader presses the same
  // button either way and a control that does nothing on a phone is a control that is broken.
  const railOpen = wide ? !railHidden : pane === 'rail'
  const toggleRail = (): void => {
    if (wide) {
      setRailHidden(hidden => !hidden)
      return
    }
    setPane(current => (current === 'rail' ? 'list' : 'rail'))
  }
  const [focus, setFocus] = useState(false)
  const [search, setSearch] = useState(false)
  const [keys, setKeys] = useState(false)
  const boundedListWidth = Math.min(MAX_LIST_WIDTH, Math.max(MIN_LIST_WIDTH, listWidth))
  const railWidth = wide && !railHidden && !focus ? RAIL_WIDTH : 0
  const railOverlay = !wide && dockable && pane === 'rail' && !railHidden && !focus
  const closeRailOverlay = (): void => {
    setPane('list')
    railTriggerRef.current?.focus()
  }

  useEffect(() => {
    if (!railOverlay) return
    railPanelRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || hasOpenLayer()) return
      event.preventDefault()
      setPane('list')
      railTriggerRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [railOverlay])
  const dockWidth = assistantDockOpen && dockable ? assistantDockWidth : 0
  const listHiddenForDock = assistantDockOpen && dockable && !focus
    && viewportWidth - railWidth - boundedListWidth - dockWidth < MIN_READER_WIDTH

  useEffect(() => {
    void useRss.getState().load()
  }, [userId])

  // A screen asked for from the palette or an automation step. The ask arrives before this
  // container exists — it is a lazy chunk the notebook navigates to — so it is taken here rather
  // than passed down, and taking it is what keeps the back button from reopening the dialog.
  useEffect(() => {
    const section = takeRssSection()
    const params = new URLSearchParams(window.location.search)
    const incomingUrl = params.get('add')?.slice(0, RSS_LIMITS.urlChars) ?? ''
    const incomingEntry = params.get('entry')?.slice(0, 80) ?? ''
    if (incomingUrl || incomingEntry) {
      if (incomingUrl) {
        setAddUrl(incomingUrl)
        setCenter('add')
      }
      if (incomingEntry) setDeepEntry(incomingEntry)
      params.delete('add')
      params.delete('entry')
      window.history.replaceState(null, '', `${window.location.pathname}${params.size ? `?${params}` : ''}`)
    }
    else if (section === 'manage' || section === 'add' || section === 'discover') setCenter(section)
    else if (section === 'health') setPreferences(true)
  }, [])

  // A notification pointing at one article: load its channel, then open the row the notice named.
  useEffect(() => {
    if (!deepEntry || status !== 'ready') return
    let cancelled = false
    void (async () => {
      await useRss.getState().open({ kind: 'all' })
      if (cancelled) return
      const current = useRss.getState()
      if (!findEntry({ library: current.library, articles: current.articles }, deepEntry)) return
      current.openEntry(deepEntry)
      setPane('reader')
    })()
    return () => { cancelled = true }
  }, [deepEntry, status])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!keyboardShortcuts || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || hasOpenLayer()) return
      if (isEditableTarget(event.target)) return
      if (event.key === '[') {
        event.preventDefault()
        toggleRail()
        return
      }
      if (event.key === 'f') {
        event.preventDefault()
        setFocus(on => !on)
        return
      }
      if (event.key === '/') {
        event.preventDefault()
        setSearch(true)
        return
      }
      if (event.key === '?') {
        event.preventDefault()
        setKeys(true)
        return
      }
      // A dialog claims Escape for itself and stops the event before it gets here, so this is
      // only ever the reading surface answering: leave focus mode.
      if (event.key === 'Escape' && focus) {
        event.preventDefault()
        setFocus(false)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [focus, keyboardShortcuts])

  const title = channelTitle(library, channel)

  // What the dock sends with a question. The label is the screen the reader sees; the facts are the
  // filter, the counts and the article under their eyes, so "summarise this" has an id to resolve
  // and "what is unread today" does not need a second round trip to discover the channel.
  const assistantPageContext = useMemo<AssistantPageContext>(() => {
    const read = new Set(library.readIds)
    const hidden = new Set(library.hiddenIds)
    const counts = unreadCounts({ library, articles }, { merged: false })
    const listed = channelEntries({ library, articles }, channel)
    const unreadHere = listed.filter(entry => !read.has(entry.id) && !hidden.has(entry.id)).length
    const open = viewEntryId ? findEntry({ library, articles }, viewEntryId) : undefined
    return {
      surface: 'rss',
      label: title,
      facts: [
        `channel: ${title}`,
        `filter: ${viewFilter}`,
        `feeds: ${library.feeds.length}`,
        `unread in this channel: ${unreadHere}`,
        `unread everywhere: ${counts.total}`,
        ...(viewQuery ? [`search: ${viewQuery}`] : []),
        ...(open ? [`open article: ${open.title.slice(0, 90)} · id ${open.id}`] : []),
        `time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
      ],
    }
  }, [viewEntryId, viewFilter, viewQuery, channel, library, articles, title])

  // The assistant marks articles through the account rows this reader syncs. After a turn beside
  // this page, re-read those rows once so the unread badge moves without a manual refresh. The
  // store keeps its copy when this device still has an unsaved change, which is the honest answer
  // rather than overwriting a mark the reader just made.
  const turnDone = useAssistant(state => state.turn?.done ?? false)
  useEffect(() => {
    if (turnDone && useAssistant.getState().dockSurface === 'rss') void useRss.getState().reloadFromServer()
  }, [turnDone])

  return (
    <section className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]">
      <header data-print="hide" className="rss-tap-target flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3">
        <Tooltip label={railOpen ? t('rss.collapse') : t('rss.expand')}>
          <IconButton
            ref={railTriggerRef}
            label={railOpen ? t('rss.collapse') : t('rss.expand')}
            size="sm"
            onClick={toggleRail}
          >
            {railOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
          </IconButton>
        </Tooltip>
        <Rss size={15} className="shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
        <h1 className="min-w-0 truncate text-[length:var(--text-13-5)] font-semibold text-[var(--text-primary)]">{title}</h1>
        {progress && (
          <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
            {t('rss.refreshing', { done: progress.done, total: progress.total })}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {saveError && (
            <button
              type="button"
              onClick={retrySave}
              className="h-7 rounded-[var(--r-md)] px-2 text-[length:var(--text-11-5)] text-[var(--danger)] hover:bg-[var(--bg-hover)]"
            >
              {t('rss.error.save_pending')}
            </button>
          )}
          <Tooltip label={t('rss.search_all')} side="bottom">
            <IconButton label={t('rss.search_all')} size="sm" onClick={() => setSearch(true)}>
              <Search size={15} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('rss.keys_title')} side="bottom">
            <IconButton label={t('rss.keys_title')} size="sm" onClick={() => setKeys(true)}>
              <CircleHelp size={15} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('rss.refresh_all')} side="bottom">
            <IconButton
              label={t('rss.refresh_all')}
              size="sm"
              disabled={refreshing.length > 0}
              aria-busy={refreshing.length > 0}
              onClick={() => void refresh(undefined, { force: true })}
            >
              <RefreshCw size={15} className={refreshing.length > 0 ? 'animate-spin' : undefined} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('assistant.dock.toggle')} side="bottom">
            <IconButton
              label={t('assistant.dock.toggle')}
              size="sm"
              active={assistantDockOpen}
              onClick={() => useUi.getState().toggleAssistantDock()}
            >
              <Sparkles size={15} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('settings.rss')} side="bottom">
            <IconButton label={t('settings.rss')} size="sm" onClick={() => setPreferences(true)}>
              <Settings size={15} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('rss.add_subscription')} side="bottom">
            <IconButton label={t('rss.add_subscription')} size="sm" onClick={() => setCenter('add')}>
              <Plus size={16} />
            </IconButton>
          </Tooltip>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
      {IS_DEMO_MODE
        ? (
            <div className="flex min-h-0 flex-1 items-center justify-center px-6">
              <div className="max-w-sm text-center">
                <p className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{t('app.tabs.rss')}</p>
                <p className="mt-1.5 text-[length:var(--text-12-5)] leading-relaxed text-[var(--text-tertiary)]">{t('rss.demo_notice')}</p>
              </div>
            </div>
          )
        : status === 'loading' && library.feeds.length === 0 ? (
            <div role="status" className="flex min-h-0 flex-1 items-center justify-center px-6 text-[length:var(--text-13)] text-[var(--text-tertiary)]">
              {t('rss.loading')}
            </div>
          )
        : (
            <div className="relative flex min-h-0 flex-1">
              {railOverlay && (
                <button
                  type="button"
                  aria-label={t('rss.collapse')}
                  tabIndex={-1}
                  onClick={closeRailOverlay}
                  className="absolute inset-0 z-30 cursor-default bg-[var(--scrim)] lg:hidden"
                />
              )}
              {!railHidden && !focus && (
                <div
                  ref={railPanelRef}
                  data-print="hide"
                  role={railOverlay ? 'dialog' : undefined}
                  aria-modal={railOverlay ? true : undefined}
                  aria-label={railOverlay ? t('rss.subscriptions') : undefined}
                  tabIndex={railOverlay ? -1 : undefined}
                  className={cn(
                    'min-h-0 outline-none',
                    pane === 'rail'
                      // A phone gets the rail as its one pane; a tablet gets it laid over the list it
                      // is already showing, because 768px is wide enough for two and not for three.
                      ? 'z-40 block w-full md:absolute md:inset-y-0 md:left-0 md:w-60 md:shadow-[var(--shadow-pop)] lg:static lg:w-auto lg:shadow-none'
                      : 'hidden lg:block',
                  )}
                >
                  <RssChannelRail onPick={() => {
                    setPane('list')
                    if (railOverlay) railTriggerRef.current?.focus()
                  }} />
                </div>
              )}
              {!focus && !listHiddenForDock && (
                <div data-print="hide" className={cn('min-h-0 flex-1 md:flex-none lg:flex-none', pane === 'list' ? 'block' : 'hidden md:block')}>
                  <RssArticleList
                    onOpen={() => setPane('reader')}
                    onManage={() => setCenter('manage')}
                  />
                </div>
              )}
              <div className={cn('min-w-0 flex-1', pane === 'reader' ? 'flex' : 'hidden md:flex')}>
                <RssReader
                  onBack={() => {
                    if (listHiddenForDock) useUi.getState().setAssistantDock(false)
                    else setPane('list')
                  }}
                  forceBack={listHiddenForDock}
                  focus={focus}
                  onToggleFocus={() => setFocus(on => !on)}
                />
              </div>
            </div>
          )}

      {/* The assistant column is this page's, not the notebook's: it is mounted here so its page
          context is the RSS screen and disappears with it. Below the tablet breakpoint the third
          column would leave the article pane a sliver, so the dock is not offered there. */}
      {assistantDockOpen && dockable && <AssistantDock surface="rss" pageContext={assistantPageContext} />}
      </div>

      {preferences && (
        <Modal open onClose={() => setPreferences(false)} title={t('settings.rss')} width={720} bodyClassName="px-4">
          <RssSettings onClose={() => setPreferences(false)} />
        </Modal>
      )}
      {center && (
        <SubscriptionCenter
          adding={center === 'add'}
          initialAddUrl={addUrl}
          tab={center === 'discover' ? 'discover' : 'manage'}
          onClose={() => setCenter(null)}
        />
      )}
      <RssSearchPanel
        open={search}
        onClose={() => setSearch(false)}
        onPick={entry => {
          const state = useRss.getState()
          void state.open({ kind: 'feed', feedId: entry.feedId }).then(() => {
            state.openEntry(entry.id)
            setPane('reader')
          })
        }}
      />
      <RssKeys open={keys} onClose={() => setKeys(false)} enabled={keyboardShortcuts} />
      {offline && status === 'ready' && (
        <div role="status" className="flex items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('rss.error.offline_cache')}</span>
          <Button size="sm" onClick={() => void useRss.getState().reconcile()}>{t('rss.retry')}</Button>
        </div>
      )}
      {status === 'error' && (
        <div role="alert" className="flex items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--danger)]">{saveError ?? t('rss.error.load_failed')}</span>
          <Button size="sm" onClick={() => void useRss.getState().load()}>{t('rss.retry')}</Button>
        </div>
      )}
    </section>
  )
}

function channelTitle(library: ReturnType<typeof useRss.getState>['library'], channel: ReturnType<typeof useRss.getState>['channel']): string {
  const key = channelKey(channel)
  if (key === 'all') return t('rss.channel_all')
  if (key === 'starred') return t('rss.channel_starred')
  if (key === 'later') return t('rss.channel_later')
  if (channel.kind === 'feed') return library.feeds.find(feed => feed.id === channel.feedId)?.title ?? t('rss.subscriptions')
  if (channel.kind === 'group') return library.groups.find(group => group.id === channel.groupId)?.name ?? t('rss.subscriptions')
  if (channel.kind === 'tag') return channel.tag
  if (channel.kind === 'vault') {
    const folder = useNotes.getState().folders.find(item => item.id === channel.folderId)
    return folder?.name ?? t('rss.vault_channels')
  }
  if (channel.kind === 'unread') return t('rss.channel_unread')
  if (channel.kind === 'hidden') return t('rss.channel_hidden')
  if (channel.kind === 'recent') return t('rss.channel_recent')
  if (channel.kind === 'starred') return t('rss.channel_starred')
  if (channel.kind === 'later') return t('rss.channel_later')
  return t('app.tabs.rss')
}
