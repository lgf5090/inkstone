/** Conversation list and single conversation row components. */
import { Z_INDEX } from '../../lib/z-index'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Archive, Check, ListChecks, MoreHorizontal, Plus, Star, Trash2 } from 'lucide-react'
import type { AssistantConversation } from '@shared/assistant'
import { DEBOUNCE } from '@shared/constants'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { relativeTime } from '../../lib/time'
import { SaveFailure, refusalFor } from './assistant-settings-shared'
import { useDebouncedDraft } from '../../lib/hooks'
import { compileQuery } from '../../lib/query-match'
import type { MoveMenuFolder } from '../../lib/tree'
import { Button, IconButton, Spinner } from '../../components/primitives'
import { FilterInput } from '../../components/FilterInput'
import { Input } from '../../components/form'
import { Menu, Modal, confirm, prompt, submenuFor, type MenuItem } from '../../components/overlay'
import { FolderMoveMenu } from "@/features/folders/FolderMoveMenu"
import { ConversationTabStrip, ConversationTaxonomyPanel, moveMenuTree } from './ChatTaxonomy'
import { useAssistant, type WriteFailure } from './assistant-store'
import { saveConversationAsNote } from './save-to-note'
import { writeConversationDrag } from './conversation-drag'
import { ConversationSharePanel } from "@/features/share/ConversationSharePanel"
import { NOTHING_EXCLUDED, exportConversation, exportConversationJson } from './ChatViewSupport'
/**
 * Exported so a test can pin the conversation box to the shared filter box. `ChatView` mounts one copy at a
 * time — the rail on a wide screen, the drawer on a narrow one — because two copies each kept their own row
 * menu and rename dialog out of the other's sight.
 */
export function ConversationList({ activeId, onPick, focusSearch = 0 }: {
  activeId: string | null
  onPick: () => void
  /**
   * How many times the palette has asked for this box, counted rather than flagged.
   *
   * A flag would already be true the second time, and an ask that arrives while the reader is nowhere near
   * the chat app has to be spent when the list is finally drawn rather than lost.
   */
  focusSearch?: number
}) {
  const conversations = useAssistant((state) => state.conversations)
  const query = useAssistant((state) => state.conversationQuery)
  const setQuery = useAssistant((state) => state.setConversationQuery)
  const openConversation = useAssistant((state) => state.openConversation)
  const newConversation = useAssistant((state) => state.newConversation)
  const renameConversation = useAssistant((state) => state.renameConversation)
  const loadTaxonomy = useAssistant((state) => state.loadTaxonomy)
  const hasMore = useAssistant((state) => state.conversationsHasMore)
  const loadingMore = useAssistant((state) => state.conversationsLoadingMore)
  const loadingConversations = useAssistant((state) => state.conversationsLoading)
  const conversationsError = useAssistant((state) => state.conversationsError)
  const loadMore = useAssistant((state) => state.loadMoreConversations)
  const picks = useAssistant((state) => state.conversationPicks)
  const startPicking = useAssistant((state) => state.startPickingConversations)
  const togglePick = useAssistant((state) => state.toggleConversationPick)
  const cancelPicking = useAssistant((state) => state.cancelConversationPicks)
  const archivePicked = useAssistant((state) => state.archivePickedConversations)
  const deletePicked = useAssistant((state) => state.deletePickedConversations)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<AssistantConversation | null>(null)
  const [draft, setDraft] = useState('')
  const [renameSaving, setRenameSaving] = useState(false)
  const [renameFailure, setRenameFailure] = useState<WriteFailure | null>(null)
  const commitRename = async () => {
    if (!renaming || !draft.trim() || renameSaving) return
    const title = draft.trim()
    setRenameSaving(true)
    setRenameFailure(null)
    try {
      await renameConversation(renaming.id, title)
      if (useAssistant.getState().conversations.some((entry) => entry.id === renaming.id && entry.title === title)) {
        setRenaming(null)
      } else {
        setRenameFailure(refusalFor(null))
      }
    } catch (error) {
      setRenameFailure({ headline: t('assistant.toast.failed'), detail: error instanceof Error ? error.message : null })
    } finally {
      setRenameSaving(false)
    }
  }
  // The box stops typing for `DEBOUNCE.search` before the settled text reaches the store, because a
  // keystroke that commits it there asks the server for the whole list again.
  const { draft: searchDraft, setDraft: setSearchDraft } = useDebouncedDraft(query, (next) => {
    void setQuery(next)
  }, DEBOUNCE.search)
  // The shared box's own grammar check. Matching is the server's, so what the box can answer here is
  // whether what was typed is a pattern at all — see the note on `FilterInput` below.
  const searchQuery = useMemo(() => compileQuery(searchDraft), [searchDraft])
  const searchRef = useRef<HTMLInputElement>(null)
  // The palette's ask, taken by the copy of this list the reader can actually see: the rail on a wide
  // screen, the drawer on a narrow one. Zero is "nothing was asked", so a fresh mount never steals focus.
  useEffect(() => {
    if (!focusSearch) return
    searchRef.current?.focus()
  }, [focusSearch])

  // Counts move whenever a conversation is filed or a turn adds one, so the tree rides along with it.
  useEffect(() => {
    void loadTaxonomy()
  }, [loadTaxonomy, conversations.length])

  // A restored flag tab is already drawing its shortlist, and `setListTab` only asks for one when the
  // reader clicks, so the list they left open has to be fetched here, once, on the way in.
  useEffect(() => {
    const state = useAssistant.getState()
    if (state.listTab === 'starred' || state.listTab === 'pinned') void state.loadFlagged()
  }, [])

  // The list is sorted by the server; a pinned row would reappear on every page of a keyset cursor,
  // so the order is applied here where the whole set is in hand.
  const ordered = useMemo(
    () => query.trim() ? conversations : conversations.toSorted((left, right) => Number(right.pinned) - Number(left.pinned) || right.updatedAt - left.updatedAt),
    [conversations, query],
  )

  return (
    // min-w-0 is not decoration: as a flex item this column would otherwise grow to its content's
    // min-content width and paint the search box and the row menus across the thread.
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col">
      {/* The reference project puts a start-a-chat button at the head of the list as well as in the
          thread header, and a reader scanning the list looks for it there. */}
      <div className="flex flex-col gap-2 p-2 pt-1">
        <div className="flex gap-1.5">
          <Button size="sm" variant="secondary" block icon={<Plus size={14} />} onClick={() => { newConversation(); onPick() }}>
            {t('assistant.chat.new')}
          </Button>
          {/* Picking is a mode the reader enters on purpose: a tick on every row all the time is
              furniture, and the one action it enables is not one anybody reaches for daily. */}
          <IconButton
            label={picks ? t('assistant.chat.pick_cancel') : t('assistant.chat.pick_start')}
            size="sm"
            variant={picks ? 'secondary' : 'ghost'}
            active={!!picks}
            onClick={() => (picks ? cancelPicking() : startPicking())}
          >
            <ListChecks size={14} />
          </IconButton>
        </div>
        {/* The same box the notebook's rails draw: search icon, clear control, Escape that takes the text
            back out, and the shared refusal when what was typed is not a pattern. The chrome is shared,
            the matching is not — this list is answered by the server's `LIKE` over the title and the
            message bodies (`src/worker/assistant/store.ts`). The vault's Omnisearch asks the very same
            endpoint (`features/omnisearch/conversation-results.ts`) rather than indexing a thread
            anywhere new, and this box stays because it filters the list the reader is already looking at.
            The settled text is handed on verbatim, exactly as the bare `Input` did: `/expression/` is a
            promise the conversation endpoint has yet to keep, and the grammar check is the part a box
            with a server behind it can honestly offer. */}
        <FilterInput
          size="sidebar"
          className="mt-0"
          value={searchDraft}
          onChange={setSearchDraft}
          query={searchQuery}
          inputRef={searchRef}
          label={t('assistant.chat.search')}
          placeholder={t('assistant.chat.search')}
        />
      </div>
      <ConversationTabStrip />
      <ConversationTaxonomyPanel onOpen={onPick} />
      {conversationsError && (
        <div role="alert" className="mx-2 mb-1 flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--danger)] bg-[var(--bg-surface)] px-2 py-1.5 text-[length:var(--text-11)] text-[var(--danger)]">
          <span className="min-w-0 flex-1 break-words">{t('assistant.chat.load_failed')}{conversationsError ? `: ${conversationsError}` : ''}</span>
          <Button size="sm" variant="secondary" loading={loadingConversations} onClick={() => { void useAssistant.getState().loadConversations() }}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      <nav
        aria-label={t('assistant.chat.list')}
        // The list is paged, so reaching the bottom is what asks for the next page. The margin is a
        // screenful short of the end, which is when a reader is close enough to need it.
        onScroll={(event) => {
          const el = event.currentTarget
          if (hasMore && !loadingMore && el.scrollHeight - el.scrollTop - el.clientHeight < 240) void loadMore()
        }}
        className="no-scrollbar min-h-0 w-full min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-1.5 pb-2"
      >
        {!ordered.length ? (
          loadingConversations && query.trim() ? (
            <div role="status" className="flex justify-center px-2 py-6 text-[length:var(--text-12)] text-[var(--text-quaternary)]">
              <Spinner />
              <span className="sr-only">{t('common.loading')}</span>
            </div>
          ) : (
            <p className="px-2 py-6 text-center text-[length:var(--text-12)] text-[var(--text-quaternary)]">
              {query.trim() ? t('assistant.chat.no_matches') : t('assistant.chat.empty')}
            </p>
          )
        ) : (
          <ul className="flex flex-col gap-px">
            {ordered.map((conversation) => (
              <ConversationRow
                key={conversation.id}
                conversation={conversation}
                active={conversation.id === activeId}
                menuOpen={menuFor === conversation.id}
                onToggleMenu={() => setMenuFor(menuFor === conversation.id ? null : conversation.id)}
                onCloseMenu={() => setMenuFor(null)}
                picking={!!picks}
                picked={!!picks?.has(conversation.id)}
                onTogglePick={() => togglePick(conversation.id)}
                onOpen={() => {
                  // A search row carries the turn its words were found in; opening the thread lands there.
                  void openConversation(conversation.id, conversation.match ? { focusMessageId: conversation.match.messageId } : undefined)
                  onPick()
                }}
                onRename={() => {
                  setDraft(conversation.title)
                  setRenaming(conversation)
                }}
              />
            ))}
          </ul>
        )}
        {loadingMore && (
          <div className="flex justify-center py-3">
            <Spinner />
          </div>
        )}
      </nav>
      {picks && (
        <div className="flex shrink-0 items-center gap-1 border-t border-[var(--border-subtle)] px-2 py-1.5">
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('assistant.chat.picked', { count: picks.size })}
          </span>
          <IconButton
            label={t('assistant.chat.archive')}
            size="sm"
            disabled={!picks.size}
            onClick={() => void archivePicked()}
          >
            <Archive size={13} />
          </IconButton>
          <IconButton
            label={t('assistant.chat.delete')}
            size="sm"
            disabled={!picks.size}
            onClick={() => {
              void confirm({
                title: t('assistant.chat.pick_delete_title'),
                description: t('assistant.chat.pick_delete_hint', { count: picks.size }),
                confirmLabel: t('common.delete'),
                tone: 'danger',
              }).then((agreed) => {
                if (agreed) void deletePicked()
              })
            }}
          >
            <Trash2 size={13} />
          </IconButton>
        </div>
      )}

      <Modal
        open={!!renaming}
        onClose={() => { if (!renameSaving) setRenaming(null) }}
        title={t('assistant.chat.rename')}
        width={380}
        footer={(
          <>
            <Button variant="ghost" disabled={renameSaving} onClick={() => setRenaming(null)}>{t('common.cancel')}</Button>
            <Button disabled={renameSaving || !draft.trim()} onClick={() => void commitRename()}>
              {t('common.save')}
            </Button>
          </>
        )}
      >
        <div className="space-y-2">
          {renameFailure && <SaveFailure failure={renameFailure} />}
          <Input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={200}
            autoFocus
            disabled={renameSaving}
            invalid={!!renameFailure}
            aria-label={t('assistant.chat.rename')}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void commitRename()
              }
            }}
          />
        </div>
      </Modal>
    </div>
  )
}

/**
 * One row of the list, with the menu anchor of its own.
 *
 * The anchor has to live here: a single ref shared by every row ends up pointing at whichever row
 * rendered last, so the menu of the first conversation opens beside the last one.
 */
export function ConversationRow({
  conversation,
  active,
  menuOpen,
  onToggleMenu,
  onCloseMenu,
  onOpen,
  onRename,
  picking = false,
  picked = false,
  onTogglePick,
}: {
  conversation: AssistantConversation
  active: boolean
  menuOpen: boolean
  onToggleMenu: () => void
  onCloseMenu: () => void
  onOpen: () => void
  onRename: () => void
  /** The list is in picking mode: a press ticks the row instead of opening it. */
  picking?: boolean
  picked?: boolean
  onTogglePick?: () => void
}) {
  const pinConversation = useAssistant((state) => state.pinConversation)
  const deleteConversation = useAssistant((state) => state.deleteConversation)
  const folderNodes = useAssistant((state) => state.folderNodes)
  const tagNodes = useAssistant((state) => state.tagNodes)
  const moveConversation = useAssistant((state) => state.moveConversation)
  const toggleConversationTag = useAssistant((state) => state.toggleConversationTag)
  const starConversation = useAssistant((state) => state.starConversation)
  const archiveConversation = useAssistant((state) => state.archiveConversation)
  const attachNewTag = useAssistant((state) => state.attachNewTag)
  const projects = useAssistant((state) => state.projects)
  const setConversationProject = useAssistant((state) => state.setConversationProject)
  const anchor = useRef<HTMLSpanElement>(null)
  const [sharing, setSharing] = useState(false)
  const title = conversation.title || t('assistant.chat.untitled')
  const assigned = new Set((conversation.tags ?? []).map((tag) => tag.id))

  // The picker names the thing being moved. A conversation carries no folder mark of its own, and it
  // moves whole, so — unlike a folder being moved into its own descendant — no branch is off-limits.
  const moveSubject: MoveMenuFolder = { id: conversation.id, name: title, children: [], directNotes: 0 }

  const tagItems = [
    ...tagNodes.map((tag) => ({
      id: `tag-${tag.id}`,
      label: tag.name,
      checked: assigned.has(tag.id),
      onSelect: () => void toggleConversationTag(conversation.id, tag.id, !assigned.has(tag.id)),
    })),
    {
      id: 'tag-new',
      label: t('assistant.chat.new_tag'),
      separatorBefore: tagNodes.length > 0,
      onSelect: () => {
        void prompt({ title: t('assistant.chat.new_tag'), placeholder: t('assistant.chat.tag_name') })
          .then(async (name) => {
            if (!name?.trim()) return
            // Brought in on the click rather than with the row: the tags module's own graph reaches the
            // note store and the drawing editors, and none of that is something this menu needs to draw.
            const { createTag } = await import("@/features/tags/tagMutations")
            // The tags feature's own entry point, which is the part that can say what went wrong: it
            // refuses a name a tag cannot be called, answers a name already taken with the tag that
            // exists, and toasts either way. Nothing here catches the server's answer and hides it.
            const tagId = createTag(name)
            if (tagId) void attachNewTag(conversation.id, tagId)
          })
      },
    },
  ]

  // A conversation answers under one project's brief at a time, so the picker is a flat list with the
  // current one ticked and a way back out. An empty list says why rather than opening onto nothing.
  const projectItems: MenuItem[] = projects.length
    ? [
        ...(conversation.projectId
          ? [{ id: 'project-out', label: t('assistant.projects.remove_conversation'), onSelect: () => void setConversationProject(conversation.id, null) }]
          : []),
        ...projects.map((project) => ({
          id: `project-${project.id}`,
          label: project.name,
          checked: conversation.projectId === project.id,
          onSelect: () => void setConversationProject(conversation.id, project.id),
        })),
      ]
    : [{ id: 'project-empty', label: t('assistant.projects.move_needs_project'), disabled: true }]

  return (
    <li
      className="group relative"
      draggable
      title={t('assistant.chat.drop_into_folder')}
      onDragStart={(event) => writeConversationDrag(event, conversation.id)}
      onContextMenu={(event) => { event.preventDefault(); onToggleMenu() }}
    >
      <button
        type="button"
        onClick={picking ? onTogglePick : onOpen}
        aria-pressed={picking ? picked : undefined}
        className={cn(
          'flex w-full flex-col items-start gap-0.5 rounded-[var(--r-sm)] px-2 py-1.5 pr-7 text-left',
          'transition-colors duration-[var(--dur-fast)]',
          active
            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
          picking && picked && 'bg-[var(--accent-soft)] text-[var(--text-primary)]',
        )}
      >
        <span className="flex w-full min-w-0 items-center gap-1">
          {picking && (
            <span
              aria-hidden
              className={cn(
                'flex size-3.5 shrink-0 items-center justify-center rounded-[var(--r-xs)] border',
                picked ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]' : 'border-[var(--border-strong)]',
              )}
            >
              {picked && <Check size={9} />}
            </span>
          )}
          {conversation.pinned && <span role="img" aria-label={t('assistant.chat.pin')} className="text-[length:var(--text-9)] text-[var(--accent)]">●</span>}
          {conversation.starred && (
            <span aria-label={t('assistant.chat.tab.starred')} role="img" className="shrink-0 text-[var(--warning)]">
              <Star size={10} className="fill-current" />
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)]">{title}</span>
        </span>
        {conversation.match && (
          // The excerpt is why a row was a hit: a thread titled "untitled" that contains the word two
          // hundred turns in is otherwise indistinguishable from every other row in the list.
          <span className="line-clamp-2 w-full text-[length:var(--text-10-5)] leading-snug text-[var(--text-tertiary)]">
            {conversation.match.snippet}
          </span>
        )}
        <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{relativeTime(conversation.updatedAt)}</span>
      </button>
      <span ref={anchor} className="absolute right-1 top-1.5">
        <IconButton
          label={t('assistant.chat.options', { title })}
          size="xs"
          onClick={onToggleMenu}
        >
          <MoreHorizontal size={14} />
        </IconButton>
      </span>
      {sharing && (
        <ConversationSharePanel conversationId={conversation.id} title={title} onClose={() => setSharing(false)} />
      )}
      <Menu
        anchor={anchor}
        open={menuOpen}
        onClose={onCloseMenu}
        zIndex={Z_INDEX.pinnedMenu}
        items={[
          {
            id: 'pin',
            label: conversation.pinned ? t('assistant.chat.unpin') : t('assistant.chat.pin'),
            onSelect: () => void pinConversation(conversation.id, !conversation.pinned),
          },
          {
            id: 'star',
            label: conversation.starred ? t('assistant.chat.unstar') : t('assistant.chat.star'),
            onSelect: () => void starConversation(conversation.id, !conversation.starred),
          },
          { id: 'rename', label: t('assistant.chat.rename'), onSelect: onRename },
          {
            id: 'archive',
            label: conversation.archived ? t('assistant.chat.unarchive') : t('assistant.chat.archive'),
            // Not a delete and not a star: the thread stays whole and searchable, and the archive tab is
            // where it can be read — or taken back out — again.
            onSelect: () => void archiveConversation(conversation.id, !conversation.archived),
          },
          {
            id: 'folder',
            label: t('assistant.chat.move_to'),
            separatorBefore: true,
            // The notes rail's own picker: a cascade that puts each level beside the row that opens it,
            // walks it with the arrows, marks where the conversation already sits and refuses to choose
            // it again. The submenu used to be one flat list with the depth written into the label, which
            // looked like a tree and was not one.
            submenu: ({ closeMenu }) => (
              <FolderMoveMenu
                tree={moveMenuTree(folderNodes)}
                subject={moveSubject}
                currentParentId={conversation.folderId ?? null}
                excludedIds={NOTHING_EXCLUDED}
                onSelect={(parentId) => {
                  void moveConversation(conversation.id, parentId)
                  closeMenu()
                }}
              />
            ),
          },
          {
            id: 'project',
            label: t('assistant.chat.move_to_project'),
            submenu: submenuFor(projectItems),
            subItems: projectItems,
          },
          {
            id: 'tags',
            label: t('assistant.chat.tags'),
            submenu: submenuFor(tagItems),
            subItems: tagItems,
          },
          {
            id: 'share',
            label: t('assistant.share.title'),
            separatorBefore: true,
            onSelect: () => {
              onCloseMenu()
              setSharing(true)
            },
          },
          {
            id: 'export',
            label: t('assistant.chat.export_markdown'),
            separatorBefore: true,
            onSelect: () => {
              void exportConversation(conversation.id, title)
            },
          },
          {
            id: 'export-json',
            label: t('assistant.chat.export_json'),
            onSelect: () => {
              void exportConversationJson(conversation.id, title)
            },
          },
          {
            id: 'save-note',
            label: t('assistant.note.save_conversation'),
            onSelect: () => {
              // Saved from the row rather than from the open thread: the note is the conversation the
              // reader picked here, which need not be the one they left behind.
              void saveConversationAsNote(conversation.id)
            },
          },
          {
            id: 'delete',
            label: t('assistant.chat.delete'),
            tone: 'danger',
            onSelect: () => {
              void confirm({
                title: t('assistant.chat.delete'),
                description: t('assistant.chat.delete_hint', { title }),
                confirmLabel: t('assistant.chat.delete'),
                tone: 'danger',
              }).then((yes) => {
                if (yes) void deleteConversation(conversation.id)
              })
            },
          },
        ]}
      />
    </li>
  )
}
