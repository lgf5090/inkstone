/**
 * The channel rail: where the reader is, and the whole subscription library that can be reached.
 *
 * It used to be a list of buttons and nothing else, on the theory that every other question about a
 * subscription belongs to the management dialog. That theory cost the reader two round trips for
 * every ordinary act — move a feed, rename a folder, pause a source — and the dialog has no more
 * room for a folder's colour than the rail does. So the rail now carries the three things a reader
 * does with a subscription without leaving the list of them: a right-click, a drag onto a folder,
 * and a name that can be typed in place.
 *
 * Folders nest, and the nesting is the note folders' own: `RssGroup` is shaped like `Folder` so
 * `buildFolderTree` can arrange both trees, and the colour and icon pickers are the same panels the
 * sidebar uses. Two implementations of "which folder can this not go into" is how a subscription
 * ends up inside its own descendant.
 *
 * An unread badge only appears for a feed this device has actually read from. A zero would be a
 * claim about the world the rail has no way to make.
 */
import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/shallow'
import { Bookmark, Clock, FolderMinus, FolderOpen, FolderPlus, Hash, Layers, MailOpen, Star } from 'lucide-react'

import { t } from '../../lib/i18n'
import { Tooltip } from '../../components/overlay'
import { useTreeRovingTabIndex } from '../../lib/tree'

import { buildFolderTree } from '../../store/notes'

import { tagKey } from '@shared/markdown-utils'
import { channelKey, feedShelfOrder, tagCounts, unreadCounts, type RssChannel } from '@shared/rss/reading'

import { type RssFeed } from '@shared/rss/model'

import { RssContextMenu } from './rssMenus'
import { useLongPress } from "@/features/workspace/context-menu/use-long-press"
import { useNotes } from '../../store/notes'
import { vaultChannels } from './vault'

import { useRss } from './store'

import type { MenuTarget, MenuState, RssRailState } from './rss-channel-rail-parts'
import { newFolder, FolderBranch, FeedRow, Row, buildMenuItems } from './rss-channel-rail-parts'
export * from './rss-channel-rail-parts'

export function RssChannelRail({ onPick }: { onPick?: () => void }) {
  const state = useRss(useShallow((current): RssRailState => ({
    library: current.library,
    articles: current.articles,
    channel: current.channel,
    cache: current.cache,
    open: current.open,
    addGroup: current.addGroup,
    toggleGroupCollapsed: current.toggleGroupCollapsed,
    moveFeedTo: current.moveFeedTo,
    moveGroupTo: current.moveGroupTo,
    refresh: current.refresh,
    renameFeed: current.renameFeed,
    setFeedTags: current.setFeedTags,
    setPinned: current.setPinned,
    setPaused: current.setPaused,
    removeFeed: current.removeFeed,
    renameGroup: current.renameGroup,
    setGroupAppearance: current.setGroupAppearance,
    removeGroup: current.removeGroup,
    hideEntries: current.hideEntries,
    markReadBefore: current.markReadBefore,
  })))
  const library = state.library
  const rovingTreeRef = useTreeRovingTabIndex()
  const counts = useMemo(() => unreadCounts({ library, articles: state.articles }), [library, state.articles])
  const active = channelKey(state.channel)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)

  const go = (next: RssChannel): void => {
    void state.open(next)
    onPick?.()
  }

  const feedsByGroup = new Map<string, number>()
  for (const feed of library.feeds) feedsByGroup.set(feed.groupId, (feedsByGroup.get(feed.groupId) ?? 0) + 1)
  const tree = buildFolderTree(library.groups, feedsByGroup)
  const shelfFeeds = (groupId: string): RssFeed[] =>
    library.feeds.filter(feed => feed.groupId === groupId).sort(feedShelfOrder)
  // Root folders and unfiled feeds are one sibling set: the tree reads them as one level, so their
  // `aria-setsize`/`aria-posinset` have to count both.
  const rootFeeds = shelfFeeds('')
  const rootSetSize = tree.length + rootFeeds.length
  const tagDisplay = new Map<string, string>()
  for (const feed of library.feeds) {
    for (const tag of feed.tags) if (!tagDisplay.has(tagKey(tag))) tagDisplay.set(tagKey(tag), tag)
  }
  const tags = [...tagCounts(library).entries()].sort((a, b) => a[0].localeCompare(b[0]))
  // The reader's own notes, as channels. Derived from the notebook's store rather than synced: the
  // folder tree is the same one the sidebar shows, and a second copy of it would drift.
  const noteFolders = useNotes(state => state.folders)
  const noteList = useNotes(state => state.notes)
  const vault = useMemo(() => vaultChannels(noteFolders, Object.values(noteList)), [noteFolders, noteList])
  const hiddenCount = library.hiddenIds.length

  // One gesture for the whole rail: a phone has no right button, and every row carries the target it
  // is about in `data-menu-target`, so the held press is read from the row under the finger.
  const { handlers: longPress, justLongPressed } = useLongPress((point, node) => {
    const raw = node.closest('[data-menu-target]')?.getAttribute('data-menu-target') ?? ''
    const separator = raw.indexOf(':')
    if (separator < 0) return
    const kind = raw.slice(0, separator)
    const id = raw.slice(separator + 1)
    if (kind === 'feed' || kind === 'group' || kind === 'tag') setMenu({ point, target: { kind, id } })
  })

  const openMenu = (event: React.MouseEvent, target: MenuTarget): void => {
    // A held finger already opened this menu; the contextmenu event a desktop browser sends for the
    // same gesture must not open it a second time.
    if (justLongPressed()) return
    event.preventDefault()
    event.stopPropagation()
    setMenu({ point: { x: event.clientX, y: event.clientY }, target })
  }

  const items = menu ? buildMenuItems(menu.target, state, library) : []

  return (
    <nav
      aria-label={t('rss.subscriptions')}
      onContextMenu={event => openMenu(event, { kind: 'blank' })}
      {...longPress}
      className="rss-tap-target flex h-full w-full min-w-0 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] lg:w-56"
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        <Row label={t('rss.channel_all')} icon={Layers} count={library.feeds.length} countKind="feeds" active={active === 'all'} onSelect={() => go({ kind: 'all' })} />
        <Row label={t('rss.channel_unread')} icon={MailOpen} count={counts.total} countKind="unread" active={active === 'unread'} onSelect={() => go({ kind: 'unread' })} />
        <Row label={t('rss.channel_starred')} icon={Star} count={library.favorites.length} countKind="articles" active={active === 'starred'} onSelect={() => go({ kind: 'starred' })} />
        <Row label={t('rss.channel_later')} icon={Bookmark} count={library.readLater.length} countKind="articles" active={active === 'later'} onSelect={() => go({ kind: 'later' })} />
        <Row label={t('rss.channel_recent')} icon={Clock} count={Object.keys(library.opened).length} countKind="opened" active={active === 'recent'} onSelect={() => go({ kind: 'recent' })} />
        {hiddenCount > 0 && (
          <Row label={t('rss.channel_hidden')} icon={FolderMinus} count={hiddenCount} countKind="articles" active={active === 'hidden'} onSelect={() => go({ kind: 'hidden' })} onContextMenu={event => openMenu(event, { kind: 'blank' })} />
        )}

        <div className="mt-4 mb-1 flex items-center gap-1 px-2">
          <span className="min-w-0 flex-1 text-[length:var(--text-10-5)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)] uppercase">
            {t('rss.subscriptions')}
          </span>
          <Tooltip label={t('rss.new_folder')}>
            <button
              type="button"
              aria-label={t('rss.new_folder')}
              className="relative ink-tap-pad grid size-5 place-items-center rounded-[var(--r-sm)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
              onClick={() => void newFolder(state, null)}
            >
              <FolderPlus size={13} />
            </button>
          </Tooltip>
        </div>

        {/* The shelf is a tree, not a list of buttons: folders nest feeds, and a screen reader has
            to be told which level each row sits at and which branch it is inside. Everything under
            this heading is one tree, so `useTreeKeyboard` walks the unfiled feeds and the folders
            with the same arrow keys. */}
        <div ref={rovingTreeRef} role="tree" aria-label={t('rss.subscriptions')}>
          {tree.map((node, index) => (
            <FolderBranch
              key={node.id}
              node={node}
              depth={0}
              setSize={rootSetSize}
              posInSet={index + 1}
              counts={counts}
              articles={state.articles}
              active={active}
              dropTarget={dropTarget}
              go={go}
              openMenu={openMenu}
              setDropTarget={setDropTarget}
              shelfFeeds={shelfFeeds}
            />
          ))}
          {rootFeeds.map((feed, index) => (
            <FeedRow
              key={feed.id}
              feed={feed}
              unread={counts.feeds.get(feed.id) ?? 0}
              loaded={!!state.articles[feed.id]}
              active={active === `feed:${feed.id}`}
              go={go}
              openMenu={openMenu}
              setDropTarget={setDropTarget}
              dropTarget={dropTarget}
              depth={0}
              setSize={rootSetSize}
              posInSet={tree.length + index + 1}
            />
          ))}
        </div>

        {vault.length > 0 && (
          <>
            <div className="mt-4 mb-1 px-2 text-[length:var(--text-10-5)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)] uppercase">
              {t('rss.vault_channels')}
            </div>
            {vault.map(folder => (
              <Row
                key={folder.id}
                label={folder.name}
                icon={FolderOpen}
                count={folder.count}
                countKind="items"
                active={active === `vault:${folder.id}`}
                onSelect={() => go({ kind: 'vault', folderId: folder.id })}
              />
            ))}
          </>
        )}

        {tags.length > 0 && (
          <>
            <div className="mt-4 mb-1 px-2 text-[length:var(--text-10-5)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)] uppercase">
              {t('rss.tags')}
            </div>
            {tags.map(([tag, total]) => (
              <Row
                key={tag}
                label={tagDisplay.get(tag) ?? tag}
                icon={Hash}
                count={total}
                countKind="subscriptions"
                active={active === `tag:${tag}`}
                onSelect={() => go({ kind: 'tag', tag })}
                menuTarget={`tag:${tag}`}
                onContextMenu={event => openMenu(event, { kind: 'tag', id: tag })}
              />
            ))}
          </>
        )}
      </div>
      <RssContextMenu point={menu?.point ?? null} items={items} label={t('rss.menu')} onClose={() => setMenu(null)} />
    </nav>
  )
}

