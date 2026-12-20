import { APP_SHORTCUTS, NOTE_LIST_SHORTCUTS } from '../../lib/shortcuts';
import { PenLine } from 'lucide-react';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArrowDownWideNarrow, BookOpen, Brush, CalendarDays, CheckSquare2, Columns2, Copy, FileCode, FileDown, FileText, FolderInput, Link2, Lock, Merge, MoreHorizontal, Network, Newspaper, Pin, PictureInPicture2, PinOff, PanelLeft, Plus, RotateCcw, Sparkles, Star, StarOff, Tag, Trash2, Undo2, X, Zap, } from 'lucide-react';
import { isMindmapDocumentTitle } from '../../lib/markdown/mindmap/document';
import { isInkNoteTitle } from '../../lib/inkpad/document';
import type { NoteSummary, SearchHit, SortKey, ViewKind } from '@shared/types';
import { cn } from '../../lib/cn';
import { isImeComposing } from '../../lib/ime';
import { groupLabel, parseDateKey } from '../../lib/time';
import { useDebounced, useNow } from '../../lib/hooks';
import { noteData } from '../notes/note-data';
import { splitByRanges } from '../../lib/fuzzy';
import { compileQuery, queryKeepsRows, queryMatches } from '../../lib/query-match';
import { useBreakpoint } from '../../lib/hooks';
import { matches, prettyCombo } from '../../lib/hotkeys';
import { exportNoteAsHtml, exportNoteAsMarkdown, exportNoteAsPdf } from '../../lib/export-note';
import { Button, IconButton, Logo } from '../../components/primitives';
import { FilterInput } from '../../components/FilterInput';
import { Menu, Tooltip, confirm, prompt, useContextMenu, type MenuItem } from '../../components/overlay';
import { Empty, NoteListSkeleton } from '../../components/feedback';
import { useUi } from '../../store/ui';
import { startChatAboutNote } from '../chat/start-chat';
import { useQuickAdd } from '../../store/quickadd';
import { createContextualNote, useNotes, useVisibleNotes } from '../../store/notes';
import { useNoteLocks } from '../../store/note-locks';
import { useSession } from '../../store/session';
import { folderPathLabel } from '../../lib/folders';
import { writeNoteDrag } from '../../lib/note-drag';
import { isVirtualFolderId, virtualFolderLabel } from '../../lib/calendar-tree';
import { openNoteFloatingWindow } from './note-floating-window';
import { FolderPicker } from '../folders/FolderPicker';
import { useLongPress } from '../workspace/context-menu/use-long-press';
import { useLintNoteMenuItems } from '../linter/useLintMenuItems';
import { noteLockMenuItems } from '../notes/note-lock-menu';
import { offlineGateMenuItem, offlineNoteMenuItems, useOfflineGate } from '../notes/offline-notes';
import { TemplateQuickActions } from '../templates/quick-actions';
import { SavedSearchMenu } from './SavedSearchMenu';
import { OmnisearchEntry } from '../omnisearch/OmnisearchEntry';
import { t, useLocale, type MessageKey } from "../../lib/i18n";
import { MobileLibraryFilters } from '../shell/MobileLibraryFilters';
import { removeTagFromNote } from '../tags/tagMutations';
import { addTagToNoteContent } from '../tags/bulk-tag';
import { blogStatusKey, useBlogNoteStatus } from '../blog/status';
import { pinyinIsLoaded, usePinyinVersion, warmPinyinKeys } from '../../lib/pinyin'
import { useVirtualList } from './virtual-list'

const searchKeyCache = new Map<string, { rev: number; title: string; body: string; tags: string; text: string }>();
/** The concatenated key is the only copied string; bound it by characters, not entries. */
const SEARCH_KEY_CACHE_MAX_CHARS = 4_000_000;
let searchKeyCacheChars = 0;
function searchKeyOfNote(n: NoteSummary, contents: Record<string, string> | null): string {
    const body = contents ? contents[n.id] ?? n.excerpt : n.excerpt;
    const tags = n.tags.join(' ');
    const cached = searchKeyCache.get(n.id);
    if (cached && cached.rev === n.rev && cached.title === n.title && cached.body === body && cached.tags === tags) return cached.text;
    // One field per line: the matcher reads the first line of a haystack too long to have initials of
    // its own, and that line has to be the title, not the title plus the beginning of the excerpt.
    const text = `${n.title}\n${body}\n${tags}`;
    const previous = searchKeyCache.get(n.id);
    if (previous)
        searchKeyCacheChars -= previous.text.length;
    searchKeyCache.set(n.id, { rev: n.rev, title: n.title, body, tags, text });
    searchKeyCacheChars += text.length;
    if (searchKeyCacheChars > SEARCH_KEY_CACHE_MAX_CHARS) {
        searchKeyCache.clear();
        searchKeyCacheChars = 0;
    }
    return text;
}
const VIEW_MESSAGE_KEYS: Record<ViewKind, MessageKey> = {
    all: 'navigation.all_notes',
    blog: 'navigation.blog',
    recent: 'navigation.recently_edited',
    starred: 'navigation.favorites',
    pinned: 'navigation.pinned',
    unfiled: 'navigation.unfiled',
  untagged: 'navigation.untagged',
    archived: 'navigation.archive',
    trash: 'navigation.trash',
    folder: 'navigation.folder',
    tag: 'navigation.tag',
};
const EMPTY_HIGHLIGHT: [
    number,
    number
][] = [];
/** The most local rows the filter keeps before the remote layer fills in; matches the old `fuzzyFilter` limit. */
const SEARCH_FILTER_LIMIT = 200;
export function NoteList() {
    const locale = useLocale();
    const breakpoint = useBreakpoint();
    const quickAddOn = useQuickAdd((s) => s.settings.enabled);
    const view = useUi((s) => s.view);
    const searchList = useUi((s) => s.searchList);
    const searchRequest = useUi((s) => s.searchRequest);
    const folderId = useUi((s) => s.folderId);
    const tagFilters = useUi((s) => s.tags);
    const dateFilter = useUi((s) => s.dateFilter);
    const setDateFilter = useUi((s) => s.setDateFilter);
    const sort = useUi((s) => s.sort);
    const order = useUi((s) => s.order);
    const density = useUi((s) => s.density);
    const setSort = useUi((s) => s.setSort);
    const activeNoteId = useUi((s) => s.activeNoteId);
    const toggleNavDrawer = useUi((s) => s.toggleNavDrawer);
    const notes = useVisibleNotes();
    useEffect(() => { void useBlogNoteStatus.getState().load(); }, []);
    const allNotes = useNotes((s) => s.notes);
    // Body text only ever reaches the search key through this record, so the memo has to
    // depend on it; reading it imperatively left freshly-opened notes unsearchable.
    const contents = useNotes((s) => (searchList ? s.contents : null));
    const folders = useNotes((s) => s.folders);
    const tags = useNotes((s) => s.tags);
    const loading = useNotes((s) => s.loading);
    const hydrated = useNotes((s) => s.hydrated);
    const loadError = useNotes((s) => s.loadError);
    const retryLoad = useNotes((s) => s.bootstrap);
    const openNote = useNotes((s) => s.openNote);
    const { offline, reason: offlineReason } = useOfflineGate();
    const { emptyTrash, emptyingTrash } = useEmptyTrash();
    const filter = useUi((s) => s.searchQuery);
    const setFilter = useUi((s) => s.setSearchQuery);
    const deferredFilter = useDeferredValue(filter);
    const debouncedFilter = useDebounced(filter.trim(), 180);
    const filterRef = useRef<HTMLInputElement>(null);
    const [remote, setRemote] = useState<{ query: string; results: SearchHit[]; failed?: boolean } | null>(null);
    const [sortMenuOpen, setSortMenuOpen] = useState(false);
    const sortButtonRef = useRef<HTMLButtonElement>(null);
    const [createMenuOpen, setCreateMenuOpen] = useState(false);
    const createButtonRef = useRef<HTMLButtonElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const nowMinute = useNow();
    const tagColors = useMemo(() => new Map((tags ?? []).map((item) => [item.name, item.color])), [tags]);

    // Crossing the tablet/desktop width is a layout change, not a new context: wiping the
    // query there loses a search the user is still typing.
    // Leaving a folder or a tag view changes what the box means, so the query goes with it.
    // Entering global search does not: a menu writes an expression there and flips the flag in
    // the same action, and clearing it one effect later would drop what was just asked for.
    useEffect(() => { if (!searchList) setFilter('') }, [view, folderId, tagFilters, searchList]);
    useEffect(() => {
        if (searchList) filterRef.current?.focus();
    }, [searchList, searchRequest]);
    useEffect(() => {
        if (!searchList || !debouncedFilter) {
            setRemote(null);
            return;
        }
        const controller = new AbortController();
        noteData.search(debouncedFilter, 100, controller.signal).then((response) => {
            if (!controller.signal.aborted) setRemote({ query: debouncedFilter, results: response.results });
        }).catch(() => {
            if (!controller.signal.aborted) setRemote({ query: debouncedFilter, results: [], failed: true });
        });
        return () => controller.abort();
    }, [searchList, debouncedFilter]);
    const title = useMemo(() => {
        if (searchList) return t('shell.search_all_notes');
        if (view === 'folder')
            return virtualFolderLabel(folderId) ?? ((folderId ? folderPathLabel(folders, folderId) : '') || t("navigation.folder"));
        if (view === 'tag')
            return tagFilters.map((name) => `#${name}`).join(' + ');
        return t(VIEW_MESSAGE_KEYS[view]);
    }, [view, folderId, tagFilters, folders, locale, searchList]);
    const dayFilterText = useMemo(() => {
        if (!dateFilter) return '';
        const format = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' });
        const start = format.format(parseDateKey(dateFilter.start));
        if (dateFilter.start === dateFilter.end)
            return t('notes.filtering_by_day_value0', { value0: start });
        return t('notes.filtering_by_day_range_value0', { value0: start, value1: format.format(parseDateKey(dateFilter.end)) });
    }, [dateFilter, locale]);
    const dayFilterChip = dateFilter ? (<div data-day-filter-chip className="mt-1 flex min-w-0 items-center gap-1 self-start rounded-full border border-[var(--border-subtle)] py-0.5 pr-0.5 pl-1.5 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
      <CalendarDays size={11} className="shrink-0 text-[var(--text-quaternary)]"/>
      <span className="min-w-0 truncate">{dayFilterText}</span>
      <IconButton label={t('notes.clear_day_filter')} size="sm" className="size-5" onClick={() => setDateFilter(null)}>
        <X size={10}/>
      </IconButton>
    </div>) : null;
    // Browsing the search panel shows the same collection as the sidebar, but typing into it
    // means "find the note", and the server layer already answers that including archived
    // notes; scoping the local layer to the view made archived notes findable online and
    // invisible offline.
    const searchScope = useMemo(
        () => (searchList ? Object.values(allNotes).filter((item) => !item.deletedAt) : notes),
        [searchList, allNotes, notes]);
    const pinyinVersion = usePinyinVersion()
    const deferredQuery = useMemo(() => compileQuery(deferredFilter), [deferredFilter, pinyinVersion]);
    const unlockedNotes = useNoteLocks((s) => s.unlocked);
    const filtered = useMemo(() => {
        // An empty box or a refused expression keeps every row: the box is the only thing that speaks,
        // exactly as the other `FilterInput` listings do (a query that would not compile is not a
        // search that found nothing).
        if (queryKeepsRows(deferredQuery))
            return notes.map((note) => ({ note, ranges: EMPTY_HIGHLIGHT }));
        const scored: { note: NoteSummary; ranges: [number, number][]; score: number }[] = [];
        for (const note of searchScope) {
            // A sealed note has no searchable text until this session opens it: its title and body
            // are envelopes, and matching an envelope would only produce noise.
            if (note.isEncrypted && !unlockedNotes[note.id])
                continue;
            const plain = unlockedNotes[note.id];
            const key = plain ? `${plain.title}\n${plain.content}\n${note.tags.join(' ')}` : searchKeyOfNote(note, contents);
            const match = queryMatches(deferredQuery, key);
            if (!match) continue;
            const titleLength = plain?.title.length ?? note.title.length;
            scored.push({ note, score: match.score, ranges: match.ranges.filter(([s]) => s < titleLength) });
        }
        scored.sort((a, b) => b.score - a.score);
        const local = scored.slice(0, SEARCH_FILTER_LIMIT).map(({ note, ranges }) => ({ note, ranges }));
        if (!searchList || remote?.query !== deferredFilter.trim()) return local;
        const seen = new Set(local.map(({ note }) => note.id));
        return [...local, ...remote.results.flatMap((hit) => {
            const note = allNotes[hit.note.id] ?? hit.note;
            if (seen.has(note.id) || note.deletedAt) return [];
            seen.add(note.id);
            return [{ note, ranges: EMPTY_HIGHLIGHT }];
        })];
    }, [notes, searchScope, deferredQuery, deferredFilter, searchList, remote, allNotes, contents, pinyinVersion, unlockedNotes]);
    useEffect(() => {
        // Deriving the whole vault's readings costs about 0.06ms a title, so on the first keystroke it
        // is one 120ms task for 2000 notes. Idle spreads the same work into a few milliseconds per
        // tick; a search typed before the walk finishes is not wrong, because the matcher derives
        // whatever the warm-up has not reached yet.
        if (!pinyinIsLoaded())
            return;
        return warmPinyinKeys(searchScope.map((note) => note.title));
    }, [searchScope, pinyinVersion]);
    const filteredIds = useMemo(() => filtered.map((item) => item.note.id), [filtered]);
    const filteredIdsRef = useRef(filteredIds);
    filteredIdsRef.current = filteredIds;
        const groups = useMemo(() => groupNotes(filtered, sort, view === 'trash', nowMinute, filtered.some((i) => i.note.isPinned)), [filtered, sort, view, locale, nowMinute]);
    const virtualItems = useMemo<VirtualItem[]>(() => groups.flatMap((group) => [
        ...(group.label ? [{ kind: 'header' as const, key: `group:${group.key}`, label: group.label }] : []),
        ...group.items.map(({ note, ranges }) => ({
            kind: 'row' as const,
            key: `note:${note.id}`,
            groupKey: `group:${group.key}`,
            groupLabel: group.label ?? title,
            note,
            ranges,
        })),
    ]).map((item, index) => ({ ...item, index })), [groups, title]);
    const virtualNotePositions = useMemo(() => new Map(virtualItems.flatMap((item, index) =>
        item.kind === 'row' ? [[item.note.id, index] as const] : [])), [virtualItems]);
    const virtualNotePositionsRef = useRef(virtualNotePositions);
    virtualNotePositionsRef.current = virtualNotePositions;
    const listKey = useMemo(() => filteredIds.join('|'), [filteredIds]);
    const virtual = useVirtualList(virtualItems.length, 64, `${view}:${folderId ?? ''}:${tagFilters.join('+')}:${sort}:${order}:${density}:${deferredFilter}:${listKey}`);
    const virtualScrollRef = useRef(virtual.scrollToIndex);
    virtualScrollRef.current = virtual.scrollToIndex;
    const visibleSegments = useMemo(() => {
        const segments: Array<{ key: string; label: string | null; headerIndex: number | null; rows: Array<Extract<VirtualItem, { kind: 'row' }>> }> = [];
        for (const item of virtualItems.slice(virtual.start, virtual.end)) {
            if (item.kind === 'header') {
                segments.push({ key: item.key, label: item.label, headerIndex: item.index, rows: [] });
                continue;
            }
            let segment = segments[segments.length - 1];
            if (!segment || segment.key !== item.groupKey) {
                segment = { key: item.groupKey, label: item.groupLabel, headerIndex: null, rows: [] };
                segments.push(segment);
            }
            segment.rows.push(item);
        }
        return segments;
    }, [virtual.end, virtual.start, virtualItems]);
    useEffect(() => {
        listRef.current?.scrollTo?.({ top: 0 });
    }, [view, folderId, tagFilters, deferredFilter, sort, order, density]);
    useEffect(() => {
        if (!activeNoteId) return;
        const index = virtualNotePositionsRef.current.get(activeNoteId);
        if (index !== undefined) virtualScrollRef.current(index);
    }, [activeNoteId, view, folderId, tagFilters, listKey]);
    const onKeyDown = (event: React.KeyboardEvent) => {
        if (event.target !== event.currentTarget || event.nativeEvent.isComposing)
            return;
        if (matches(event.nativeEvent, NOTE_LIST_SHORTCUTS.delete) && view !== 'trash') {
            event.preventDefault();
            if (event.repeat) return;
            if (offline) {
                useUi.getState().toast({ title: offlineReason ?? '' });
                return;
            }
            const ui = useUi.getState();
            const ids = ui.selectedIds.length ? ui.selectedIds : activeNoteId ? [activeNoteId] : [];
            const targets = ids.filter((id) => filteredIds.includes(id));
            void (async () => {
                if (targets.length > 1 && !await confirm({
                    title: t('notes.move_value0_notes_to_trash', { value0: targets.length }),
                    description: t('notes.restore_it_from_trash_at_any_time'),
                    confirmLabel: t('common.move_to_trash'), tone: 'danger',
                })) return;
                for (const id of targets) await useNotes.getState().deleteNote(id);
            })();
            return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        if (event.key === 'Escape') {
            useUi.getState().setSelected(activeNoteId ? [activeNoteId] : []);
            return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key))
            return;
        event.preventDefault();
        const index = filteredIds.indexOf(activeNoteId ?? '');
        const next = event.key === 'Home'
            ? 0
            : event.key === 'End'
                ? filteredIds.length - 1
                : event.key === 'ArrowDown'
                    ? index + 1
                    : index - 1;
        const targetIndex = Math.max(0, Math.min(filteredIds.length - 1, next));
        const target = filteredIds[targetIndex];
        if (target) {
            const virtualIndex = virtualNotePositionsRef.current.get(target);
            if (virtualIndex !== undefined) virtual.scrollToIndex(virtualIndex);
            void openNote(target);
        }
    };
    const selectRange = useCallback((targetId: string) => {
        const ids = filteredIdsRef.current;
        const ui = useUi.getState();
        const anchor = ui.selectedIds[0] ?? ui.activeNoteId;
        const from = ids.indexOf(anchor ?? '');
        const to = ids.indexOf(targetId);
        if (from < 0 || to < 0) {
            ui.setSelected([targetId]);
            return;
        }
        const [lo, hi] = from <= to ? [from, to] : [to, from];
        ui.setSelected(ids.slice(lo, hi + 1));
    }, []);
    const sortItems: MenuItem[] = view === 'recent' || view === 'trash' ? [
        {
            id: 'fixed-order',
            label: view === 'trash' ? t("notes.recently_deleted_first") : t("notes.recently_edited_first"),
            checked: true,
            disabled: true,
        },
        {
            id: 'density',
            label: density === 'comfortable' ? t("notes.compact_list") : t("notes.comfortable_list"),
            separatorBefore: true,
            onSelect: () => useUi.getState().setDensity(density === 'comfortable' ? 'compact' : 'comfortable'),
        },
    ] : [
        { id: 'updated', label: t("notes.modified"), checked: sort === 'updated', onSelect: () => setSort('updated') },
        { id: 'created', label: t("notes.created"), checked: sort === 'created', onSelect: () => setSort('created') },
        { id: 'title', label: t("notes.title"), checked: sort === 'title', onSelect: () => setSort('title', 'asc') },
        {
            id: 'order',
            label: order === 'desc' ? t("notes.sort_ascending") : t("notes.sort_descending"),
            separatorBefore: true,
            onSelect: () => setSort(sort, order === 'desc' ? 'asc' : 'desc'),
        },
        {
            id: 'density',
            label: density === 'comfortable' ? t("notes.compact_list") : t("notes.comfortable_list"),
            onSelect: () => useUi.getState().setDensity(density === 'comfortable' ? 'compact' : 'comfortable'),
        },
    ];
    const createItems: MenuItem[] = [
        { id: 'drawing', label: t("common.new_drawing"), icon: <Brush size={13}/>, onSelect: () => void useNotes.getState().createExcalidrawNote(folderId ?? undefined) },
        { id: 'ink', label: t("common.new_ink"), icon: <PenLine size={13}/>, onSelect: () => void useNotes.getState().createInkNote(folderId ?? undefined) },
        { id: 'mindmap', label: t("common.new_mindmap"), icon: <Network size={13}/>, onSelect: () => void useNotes.getState().createMindmapNote(folderId ?? undefined) },
    ];
    return (<section className={cn('relative flex h-full min-h-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-base)]', breakpoint === 'mobile' && 'mobile-note-list')}>
      <header className="shrink-0 px-3 pt-3 pb-2">
        {breakpoint === 'mobile' && <div className="mobile-library-brand"><Logo size={22}/><span>{t('common.product_name')}</span></div>}
        {breakpoint === 'mobile' && dayFilterChip}
        {breakpoint !== 'mobile' && <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-[length:var(--text-14-5)] font-semibold tracking-[-0.016em] text-[var(--text-primary)]">{title}</h2>
            {view === 'folder' && !isVirtualFolderId(folderId) && <p className="mt-0.5 truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t("folders.includes_subfolders")}</p>}
            {dayFilterChip}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {breakpoint === 'tablet' && (<Tooltip label={t("notes.open_navigation")}>
                <IconButton label={t("notes.open_navigation")} size="sm" onClick={() => toggleNavDrawer(true)}>
                  <PanelLeft size={14}/>
                </IconButton>
              </Tooltip>)}
            <Tooltip label={t("notes.sort_and_display")}>
              <IconButton label={t("notes.sort_and_display")} size="sm" ref={sortButtonRef} onClick={() => setSortMenuOpen(true)}>
                <ArrowDownWideNarrow size={14}/>
              </IconButton>
            </Tooltip>
            {view !== 'trash' && view !== 'archived' && <TemplateQuickActions/>}
            {view !== 'trash' && view !== 'archived' && (<Tooltip label={t("common.new_note")} combo={APP_SHORTCUTS.newNote}>
                <IconButton label={t("common.new_note")} size="sm" onClick={() => void createContextualNote()}>
                  <Plus size={15}/>
                </IconButton>
              </Tooltip>)}
            {view !== 'trash' && view !== 'archived' && (<Tooltip label={t("notes.new_other_types")}>
                <IconButton label={t("notes.new_other_types")} size="sm" ref={createButtonRef} onClick={() => setCreateMenuOpen(true)}>
                  <MoreHorizontal size={14}/>
                </IconButton>
              </Tooltip>)}
            <Tooltip label={t('navigation.close_list')} combo={APP_SHORTCUTS.toggleList}>
              <IconButton label={t('navigation.close_list')} size="sm" onClick={() => useUi.getState().toggleList()}><X size={14}/></IconButton>
            </Tooltip>
          </div>
        </div>}

        {(breakpoint === 'mobile' || searchList) && <div className={breakpoint === 'mobile' ? 'mobile-library-toolbar' : undefined}>
          <FilterInput
            value={filter}
            onChange={setFilter}
            query={compileQuery(filter)}
            label={searchList ? t('shell.search_all_notes') : t("notes.filter_in_this_view")}
            placeholder={searchList ? t('shell.search_all_notes') : t("notes.filter_in_this_view")}
            inputRef={filterRef}
            size="sidebar"
            className={breakpoint === 'mobile' ? 'mobile-note-search' : undefined}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key !== 'ArrowDown') return;
              event.preventDefault();
              const first = filtered[0]?.note.id;
              if (first) void openNote(first);
              listRef.current?.focus();
            }}
          />
          {searchList && <SavedSearchMenu/>}
          {breakpoint === 'mobile' && <><OmnisearchEntry mobile className="mobile-library-omnisearch"/><Tooltip label={t("notes.sort_and_display")}>
            <IconButton label={t("notes.sort_and_display")} size="sm" className="mobile-library-sort" ref={sortButtonRef} onClick={() => setSortMenuOpen(true)}>
              <ArrowDownWideNarrow size={17}/>
            </IconButton>
          </Tooltip>
          {quickAddOn && (<Tooltip label={t('quickadd.launcher_title')}>
              <IconButton label={t('quickadd.launcher_title')} size="sm" className="mobile-library-quickadd" onClick={() => useUi.getState().togglePanel('quickadd')}>
                <Zap size={17}/>
              </IconButton>
            </Tooltip>)}
          {view !== 'trash' && view !== 'archived' && <TemplateQuickActions iconSize={17} className="mobile-library-templates"/>}
          {view !== 'trash' && view !== 'archived' && (<Tooltip label={t("common.new_note")} combo={APP_SHORTCUTS.newNote}>
              <IconButton label={t("common.new_note")} size="sm" className="mobile-library-compose" onClick={() => void createContextualNote()}>
                <Plus size={19}/>
              </IconButton>
            </Tooltip>)}
          </>}
        </div>}

        {searchList && filter.trim() && (remote?.query !== filter.trim() || remote.failed) && <p role="status" className="mt-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{remote?.query === filter.trim() && remote.failed ? t('navigation.local_search_only') : t('navigation.searching')}</p>}

        {breakpoint === 'mobile' && <MobileLibraryFilters />}

        {view === 'trash' && notes.length > 0 && (<button type="button" disabled={emptyingTrash || offline} title={offline ? offlineReason : undefined} aria-busy={emptyingTrash} onClick={() => void emptyTrash()} className="mt-2 w-full rounded-[var(--r-md)] border border-[var(--border-subtle)] py-1.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)] transition-colors hover:border-[var(--danger)] hover:text-[var(--danger)] disabled:pointer-events-none disabled:opacity-50">{t("notes.empty_trash")}{notes.length}{t("notes.notes_93aeb9")}</button>)}
      </header>

      <div key={`${view}:${folderId ?? ''}:${tagFilters.join('+')}`} ref={(node) => { listRef.current = node; virtual.containerRef.current = node; }} data-note-list role="list" aria-label={title} tabIndex={0} onKeyDown={onKeyDown} onScroll={virtual.onScroll} className="anim-view-content min-h-0 flex-1 overflow-y-auto px-2 pb-4 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent)]">
        {loadError ? (<div role="alert" className="m-2 rounded-[var(--r-md)] border border-[var(--danger)] p-3 text-[length:var(--text-12)] text-[var(--text-secondary)]">
          <p>{loadError}</p>
          <Button size="sm" variant="ghost" className="mt-2" onClick={() => void retryLoad()}>{t('common.retry')}</Button>
        </div>) : !hydrated && loading ? (<NoteListSkeleton />) : filtered.length === 0 ? (<ListEmpty view={view} filtering={Boolean(filter)} dayFiltering={Boolean(dateFilter)}/>) : (<>
          {virtual.offset > 0 && <div aria-hidden="true" style={{ height: virtual.offset }}/>}
          {visibleSegments.map((segment) => (<div key={segment.key} role="group" aria-label={segment.label ?? title}>
              {segment.headerIndex !== null && (<div data-virtual-index={segment.headerIndex} className="px-2 pt-3 pb-1 text-[length:var(--text-10-5)] font-semibold tracking-[0.06em] text-[var(--text-quaternary)]">
                  {segment.label}
                </div>)}
              <div role="presentation">
                {segment.rows.map((item) => (<div key={item.key} data-virtual-index={item.index} className="pb-px">
                  <NoteRow note={item.note} highlight={item.ranges} density={density} tagColors={tagColors} onRangeSelect={selectRange}/>
                </div>))}
              </div>
            </div>))}
          {virtual.bottom > 0 && <div aria-hidden="true" style={{ height: virtual.bottom }}/>}
        </>)}
      </div>

      <BulkBar />

      <Menu anchor={sortButtonRef} open={sortMenuOpen} onClose={() => setSortMenuOpen(false)} items={sortItems} align="end"/>
      <Menu anchor={createButtonRef} open={createMenuOpen} onClose={() => setCreateMenuOpen(false)} items={createItems} align="end"/>
    </section>);
}
const NoteRow = memo(function NoteRow({ note, highlight, density, tagColors, onRangeSelect, }: {
    note: NoteSummary;
    highlight: [
        number,
        number
    ][];
    density: 'comfortable' | 'compact';
    tagColors: Map<string, string | null>;
    onRangeSelect: (noteId: string) => void;
}) {
    const breakpoint = useBreakpoint();
    const locale = useLocale();
    const toast = useUi((s) => s.toast);
    const active = useUi((s) => s.activeNoteId === note.id);
    const openInSecondary = useUi((s) => s.workspaceSecondaryNoteId === note.id);
    const selectedIds = useUi((s) => s.selectedIds);
    const selected = selectedIds.includes(note.id);
    const selectionHighlighted = selected && (selectedIds.length > 1 || !active);
    const toggleSelected = useUi((s) => s.toggleSelected);
    const openView = useUi((s) => s.openView);
    const openNote = useNotes((s) => s.openNote);
    const blogStatus = useBlogNoteStatus((s) => s.byNote[note.id]);
    const patchNote = useNotes((s) => s.patchNote);
    const deleteNote = useNotes((s) => s.deleteNote);
    const restoreNote = useNotes((s) => s.restoreNote);
    const purgeNote = useNotes((s) => s.purgeNote);
    const duplicateNote = useNotes((s) => s.duplicateNote);
    const folders = useNotes((s) => s.folders);
    const role = useSession((s) => s.user?.role);
    const unlockedTitle = useNoteLocks((s) => s.unlocked[note.id]?.title ?? null);
    const locked = note.isEncrypted && unlockedTitle === null;
    const publishBlog = async (publish: boolean) => {
        if (locked) {
            toast({ title: t('notelock.share_blocked'), tone: 'warning' });
            return;
        }
        const { publishNoteToBlog } = await import('../blog/publish');
        await publishNoteToBlog(note.id, publish);
    };
    const menu = useContextMenu();
    const longPress = useLongPress((point) => {
        setMenuOpen(false);
        menu.openAt(point);
    });
    const { offline, reason: offlineReason } = useOfflineGate();
    const offlineGate = offlineGateMenuItem(offline, offlineReason);
    const lintItems = useLintNoteMenuItems(note.id);
    const menuButtonRef = useRef<HTMLButtonElement>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [moveOpen, setMoveOpen] = useState(false);
    const purgeRef = useRef(false);
    const [purging, setPurging] = useState(false);
    const inTrash = Boolean(note.deletedAt);
    const purge = async () => {
        if (purgeRef.current)
            return;
        purgeRef.current = true;
        setPurging(true);
        try {
            const ok = await confirm({
                title: t("notes.permanently_delete_this_note"),
                description: t("notes.this_operation_cannot_be_undone"),
                confirmLabel: t("notes.delete_permanently"),
                tone: 'danger',
            });
            if (ok)
                await purgeNote(note.id);
        }
        finally {
            purgeRef.current = false;
            setPurging(false);
        }
    };
    const exportNote = async (format: 'md' | 'html' | 'pdf') => {
        if (locked) {
            toast({ title: t('notelock.export_blocked'), tone: 'warning' });
            return;
        }
        const state = useNotes.getState();
        let content = state.contents[note.id];
        if (content === undefined) {
            await state.openNote(note.id);
            content = useNotes.getState().contents[note.id];
            if (content === undefined) {
                toast({ title: t("common.export_failed"), tone: 'danger' });
                return;
            }
        }
        const payload = { title: note.title, content };
        if (format === 'md') {
            exportNoteAsMarkdown(payload);
            return;
        }
        try {
            if (format === 'html')
                await exportNoteAsHtml(payload, locale);
            else
                await exportNoteAsPdf(payload, locale);
        }
        catch (err) {
            toast({
                title: t("common.export_failed"),
                description: err instanceof Error ? err.message : String(err),
                tone: 'danger',
            });
        }
    };
    const copyText = async (value: string, successMessage: 'notes.title_copied' | 'notes.id_copied' | 'notes.direct_link_copied') => {
        try {
            await navigator.clipboard.writeText(value);
            toast({ title: t(successMessage), tone: 'success' });
        }
        catch {
            toast({ title: t('preview.could_not_copy'), tone: 'danger' });
        }
    };
    const noteActions: MenuItem[] = inTrash
        ? [
            { id: 'restore', label: t("common.restore"), icon: <RotateCcw size={13}/>, separatorBefore: true, ...offlineGate, onSelect: () => void restoreNote(note.id) },
            {
                id: 'purge',
                label: t("notes.delete_permanently"),
                icon: <Trash2 size={13}/>,
                tone: 'danger',
                separatorBefore: true,
                disabled: purging || offline,
                ...(offline ? { reason: offlineReason } : {}),
                onSelect: () => void purge(),
            },
        ]
        : [
            ...noteLockMenuItems(note, unlockedTitle !== null),
            ...offlineNoteMenuItems(note),
            ...(breakpoint === 'desktop' ? [{
                id: 'open-side',
                label: t("notes.open_to_side"),
                icon: <Columns2 size={13}/>,
                separatorBefore: true,
                onSelect: () => void openNote(note.id, { pane: 'secondary' }),
            } satisfies MenuItem] : []),
            ...(breakpoint !== 'desktop' ? [{
                id: 'multi-select',
                label: t("notes.add_to_selection"),
                icon: <CheckSquare2 size={13}/>,
                separatorBefore: true,
                disabled: selectedIds.includes(note.id),
                onSelect: () => toggleSelected(note.id, true),
            } satisfies MenuItem] : []),
            {
                id: 'pin',
                label: note.isPinned ? t("notes.unpin") : t("notes.pin"),
                icon: note.isPinned ? <PinOff size={13}/> : <Pin size={13}/>,
                ...offlineGate,
                onSelect: () => void patchNote(note.id, { isPinned: !note.isPinned }),
            },
            {
                id: 'star',
                label: note.isStarred ? t("common.remove_from_favorites") : t("navigation.favorites"),
                icon: note.isStarred ? <StarOff size={13}/> : <Star size={13}/>,
                combo: active ? APP_SHORTCUTS.star : undefined,
                ...offlineGate,
                onSelect: () => void patchNote(note.id, { isStarred: !note.isStarred }),
            },
            ...(role === 'owner' ? [
                {
                    id: 'blog-publish',
                    label: t("notes.publish_to_blog"),
                    icon: <Newspaper size={13}/>,
                    separatorBefore: true,
                    ...offlineGate,
                    onSelect: () => void publishBlog(true),
                },
                {
                    id: 'blog-unpublish',
                    label: t("notes.unpublish_from_blog"),
                    icon: <Undo2 size={13}/>,
                    ...offlineGate,
                    onSelect: () => void publishBlog(false),
                },
            ] : []),
            {
                id: 'ask-about',
                label: t("assistant.scope.about_note"),
                icon: <Sparkles size={13}/>,
                separatorBefore: true,
                disabled: locked,
                onSelect: () => startChatAboutNote(note.id),
            },
            { id: 'duplicate', label: t("notes.create_a_copy"), icon: <Copy size={13}/>, disabled: locked || offline, ...(offline ? { reason: offlineReason } : {}), onSelect: () => void duplicateNote(note.id) },
            { id: 'new-drawing', label: t("common.new_drawing"), icon: <Brush size={13}/>, onSelect: () => void useNotes.getState().createExcalidrawNote(note.folderId) },
            { id: 'new-ink', label: t("common.new_ink"), icon: <PenLine size={13}/>, onSelect: () => void useNotes.getState().createInkNote(note.folderId) },
            { id: 'new-mindmap', label: t("common.new_mindmap"), icon: <Network size={13}/>, onSelect: () => void useNotes.getState().createMindmapNote(note.folderId) },
            {
                id: 'archive',
                label: note.isArchived ? t("common.unarchive") : t("navigation.archive"),
                icon: <Archive size={13}/>,
                ...offlineGate,
                onSelect: () => void patchNote(note.id, { isArchived: !note.isArchived }),
            },
            {
                id: 'move',
                label: t("notes.move_to_folder"),
                icon: <FolderInput size={13}/>,
                separatorBefore: true,
                ...offlineGate,
                onSelect: () => setMoveOpen(true),
            },
            { id: 'export-md', label: t("workspace.export_markdown"), icon: <FileText size={13}/>, separatorBefore: true, onSelect: () => void exportNote('md') },
            { id: 'export-html', label: t("workspace.export_html"), icon: <FileCode size={13}/>, onSelect: () => void exportNote('html') },
            { id: 'export-pdf', label: t("workspace.export_pdf"), icon: <FileDown size={13}/>, onSelect: () => void exportNote('pdf') },
            {
                id: 'delete',
                label: t("common.move_to_trash"),
                icon: <Trash2 size={13}/>,
                tone: 'danger',
                separatorBefore: true,
                ...offlineGate,
                onSelect: () => void deleteNote(note.id),
            },
        ];
    const items: MenuItem[] = [
        { id: 'copy-title', label: t('notes.copy_title'), icon: <Copy size={13}/>, disabled: locked, onSelect: () => void copyText((unlockedTitle ?? note.title) || t('common.untitled_note'), 'notes.title_copied') },
        { id: 'copy-id', label: t('notes.copy_id'), icon: <Copy size={13}/>, onSelect: () => void copyText(note.id, 'notes.id_copied') },
        { id: 'copy-direct-link', label: t('notes.copy_direct_link'), icon: <Link2 size={13}/>, onSelect: () => void copyText(new URL(`/n/${encodeURIComponent(note.id)}`, window.location.origin).href, 'notes.direct_link_copied') },
        ...(inTrash ? [] : lintItems),
        ...noteActions,
    ];
    const titleParts = locked ? [] : splitByRanges((unlockedTitle ?? note.title) || t("common.untitled_note"), highlight);
    // The browser's placeholder height for an off-screen row. It mirrors the measured row
    // (40 / 79 / 62 / 101px in comfortable density) so the scrollbar does not jump as rows
    // enter the viewport, without making the row itself a fixed height.
    const intrinsicHeight = density === 'compact'
        ? 36
        : 40 + (!locked && note.excerpt ? 39 : 0) + (!locked && note.tags.length ? 22 : 0);
    return (<>
      <div role="listitem" aria-current={active ? 'true' : undefined} data-note-id={note.id} draggable {...longPress.handlers} style={{ contentVisibility: 'auto', containIntrinsicSize: `auto ${intrinsicHeight}px` }} onDragStart={(e) => {
            writeNoteDrag(e, selectedIds.length > 1 && selectedIds.includes(note.id) ? selectedIds : [note.id]);
        }} onClick={(event) => {
            if (longPress.justLongPressed())
                return;
            if (event.altKey && breakpoint === 'desktop') {
                event.preventDefault();
                void openNote(note.id, { pane: 'secondary' });
                return;
            }
            if (event.metaKey || event.ctrlKey) {
                toggleSelected(note.id, true);
                return;
            }
            if (event.shiftKey) {
                event.preventDefault();
                onRangeSelect(note.id);
                return;
            }
            void openNote(note.id);
        }} onContextMenu={(event) => {
            // A desktop browser answers a held touch with its own contextmenu event too; the row
            // that already opened its menu at the finger must not be asked to open it a second time.
            if (longPress.justLongPressed())
                return;
            setMenuOpen(false);
            menu.onContextMenu(event);
        }} className={cn('motion-note-row group relative cursor-default rounded-[var(--r-md)] border border-transparent px-2.5 transition-[background-color,border-color,box-shadow,transform] duration-[var(--dur-fast)]', breakpoint === 'desktop' ? 'pr-[68px]' : 'pr-11', density === 'compact' ? 'py-[7px]' : 'py-2.5', selectionHighlighted
            ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/40'
            : active
                ? 'border-[var(--border-default)] bg-[var(--bg-surface)] shadow-[var(--shadow-sm)]'
                : openInSecondary
                    ? 'border-[var(--accent)]/35 bg-[var(--accent-soft)]/45'
                : 'hover:bg-[var(--bg-hover)]')}>
        <div className="flex items-start gap-1.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              {locked && <Lock size={12} className="shrink-0 text-[var(--accent)]"/>}
              {!locked && note.title.endsWith('.excalidraw') && <Brush size={12} className="shrink-0 text-[var(--accent)]"/>}
              {isInkNoteTitle(note.title) && <PenLine size={12} className="shrink-0 text-[var(--accent)]"/>}
              {isMindmapDocumentTitle(note.title) && <Network size={12} className="shrink-0 text-[var(--accent)]"/>}
              {note.isPinned && <Pin size={10} className="anim-mark-enter shrink-0 text-[var(--accent)]"/>}
              <h3 className={cn('min-w-0 flex-1 truncate text-[length:var(--text-13)] leading-snug', active
            ? 'font-semibold text-[var(--accent)]'
            : 'font-medium text-[var(--text-primary)]')}>
                {locked
                    ? <span className="note-lock-mosaic" role="img" aria-label={t('notelock.masked')}/>
                    : titleParts.map((part, i) => part.hit ? (<mark key={i} className="ink-hit">
                      {part.text}
                    </mark>) : (<span key={i}>{part.text}</span>))}
              </h3>
              {note.isStarred && <Star size={10} className="anim-mark-enter shrink-0 fill-current text-[var(--warning)]"/>}
              {blogStatus && <BlogOpenIcon status={blogStatus}/>}
            </div>

            {density === 'comfortable' && !locked && note.excerpt && (<p className="truncate-2 mt-1 text-[length:var(--text-12)] leading-[var(--ui-line)] text-[var(--text-tertiary)]">
                {note.excerpt}
              </p>)}

            {note.tags.length > 0 && !locked && density === 'comfortable' && (<div className="group/tags mt-1.5 flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
                {note.tags.map((tag) => (<span key={tag} className="flex max-w-[70%] shrink-0 items-center gap-px truncate">
                    <button type="button" onClick={(event) => {
                            event.stopPropagation();
                            openView('tag', { tag });
                        }} className="truncate hover:underline" style={{ color: tagColors.get(tag) ?? undefined }}>
                      #{tag}
                    </button>
                    <button type="button" aria-label={t("notes.remove_tag_value0", { value0: tag })} disabled={offline} onClick={(event) => {
                            event.stopPropagation();
                            void removeTagFromNote(note.id, tag);
                        }} className="shrink-0 text-[var(--text-quaternary)] opacity-0 transition-opacity hover:text-[var(--danger)] focus-visible:opacity-100 group-hover/tags:opacity-100 disabled:hidden">
                      <X size={9}/>
                    </button>
                  </span>))}
              </div>)}
          </div>
        </div>
        {breakpoint === 'desktop' && (<div className="absolute top-1.5 right-1.5 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            <Tooltip label={t("notes.open_to_side")} side="left">
              <IconButton label={t("notes.open_to_side")} size="sm" active={openInSecondary} onClick={(event) => {
                  event.stopPropagation();
                  void openNote(note.id, { pane: 'secondary' });
              }}>
                <Columns2 size={14}/>
              </IconButton>
            </Tooltip>
            <Tooltip label={t("notes.open_in_floating_window")} side="left">
              <IconButton label={t("notes.open_in_floating_window")} size="sm" onClick={(event) => {
                  event.stopPropagation();
                  openNoteFloatingWindow(note, event.currentTarget.closest('[data-note-id]')?.getBoundingClientRect() ?? null);
              }}>
                <PictureInPicture2 size={14}/>
              </IconButton>
            </Tooltip>
          </div>)}
        {breakpoint !== 'desktop' && (<Tooltip label={t("common.more_actions")} side="left">
            <IconButton ref={menuButtonRef} label={t("common.more_actions")} size="sm" onClick={(event) => {
                  event.stopPropagation();
                  menu.close();
                  setMenuOpen(true);
              }} className="absolute top-1.5 right-1.5">
              <MoreHorizontal size={16}/>
            </IconButton>
          </Tooltip>)}
      </div>

      {menu.point && <Menu anchor={menu.point} open onClose={menu.close} items={items}/>}
      <Menu anchor={menuButtonRef} open={menuOpen} onClose={() => setMenuOpen(false)} items={items} align="end" width={240}/>
      {moveOpen && <FolderPicker open title={t("notes.move_to_folder")} folders={folders} currentId={note.folderId} rootLabel={t("notes.remove_from_folder")} onSelect={(folderId) => void patchNote(note.id, { folderId })} onClose={() => setMoveOpen(false)}/>}
    </>);
});
/** How many notes a bulk action writes at once: enough to hide the per-request latency, small enough
 *  that the worker's per-note batches do not all collide on the same account cursor. */
const BULK_CONCURRENCY = 4;
function BulkBar() {
    const selectedIds = useUi((s) => s.selectedIds);
    const setSelected = useUi((s) => s.setSelected);
    const patchNote = useNotes((s) => s.patchNote);
    const deleteNote = useNotes((s) => s.deleteNote);
    const folders = useNotes((s) => s.folders);
    const notes = useNotes((s) => s.notes);
    const tags = useNotes((s) => s.tags);
    const editRemoteContent = useNotes((s) => s.editRemoteContent);
    const mergeNotes = useNotes((s) => s.mergeNotes);
    const { offline, reason: offlineReason } = useOfflineGate();
    const offlineTooltip = offline ? offlineReason : null;
    const activeNoteId = useUi((s) => s.activeNoteId);
    const toast = useUi((s) => s.toast);
    const [folderPickerOpen, setFolderPickerOpen] = useState(false);
    const [tagMenuOpen, setTagMenuOpen] = useState(false);
    const tagButtonRef = useRef<HTMLButtonElement>(null);
    const busyRef = useRef(false);
    const [busy, setBusy] = useState(false);
    const ids = selectedIds.filter((id) => notes[id]);
    if (ids.length < 2)
        return null;
    const allStarred = ids.every((id) => notes[id]?.isStarred);
    const firstFolderId = notes[ids[0]!]?.folderId ?? null;
    const commonFolderId = ids.every((id) => notes[id]?.folderId === firstFolderId) ? firstFolderId : undefined;
    const clear = () => {
        const currentActiveId = useUi.getState().activeNoteId;
        setSelected(currentActiveId ? [currentActiveId] : []);
    };
    const performAll = async (fn: (id: string) => Promise<void>, label: string) => {
        // A hundred selected notes used to be a hundred serial round trips. Four at a time keeps
        // the editor responsive and still finishes in a quarter of the wall time.
        for (let offset = 0; offset < ids.length; offset += BULK_CONCURRENCY)
            await Promise.all(ids.slice(offset, offset + BULK_CONCURRENCY).map(fn));
        toast({ title: t("notes.value0_value1_notes", { value0: label, value1: ids.length }), tone: 'success' });
        clear();
    };
    const runAll = async (task: () => Promise<void>) => {
        if (busyRef.current)
            return;
        busyRef.current = true;
        setBusy(true);
        try {
            await task();
        }
        catch (err) {
            toast({ title: t("common.action_failed"), description: err instanceof Error ? err.message : String(err), tone: 'danger' });
        }
        finally {
            busyRef.current = false;
            setBusy(false);
        }
    };
    const applyTag = (rawTag: string) => {
        const tag = rawTag.trim().replace(/^#/, '').trim();
        if (!tag) return;
        void runAll(async () => {
            let written = 0;
            let skipped = 0;
            for (let offset = 0; offset < ids.length; offset += BULK_CONCURRENCY) {
                const outcomes = await Promise.all(ids.slice(offset, offset + BULK_CONCURRENCY).map((id) =>
                    editRemoteContent(id, (content) => {
                        const next = addTagToNoteContent(content, tag);
                        return next === content ? null : next;
                    })));
                written += outcomes.filter((outcome) => outcome === 'written').length;
                skipped += outcomes.filter((outcome) => outcome !== 'written').length;
            }
            toast({
                title: t('notes.bulk_tag_result', { value0: written, value1: skipped }),
                tone: skipped ? 'warning' : 'success',
            });
            clear();
        });
    };
    const mergeSelected = () => {
        const targetId = activeNoteId && ids.includes(activeNoteId) ? activeNoteId : ids[0]!;
        const sources = ids.filter((id) => id !== targetId);
        void runAll(async () => {
            const accepted = await confirm({
                title: t('notes.merge_confirm', { value0: ids.length }),
                description: t('notes.merge_desc', { value0: notes[targetId]?.title ?? '' }),
                confirmLabel: t('notes.merge_notes'),
                tone: 'danger',
            });
            if (!accepted) return;
            const merged = await mergeNotes(targetId, sources);
            toast({ title: t('notes.merge_result', { value0: merged }), tone: 'success' });
            clear();
        });
    };
    const tagItems: MenuItem[] = [
        ...[...tags].sort((left, right) => left.name.localeCompare(right.name)).map((tag) => ({
            id: `tag:${tag.id}`,
            label: tag.name,
            icon: <Tag size={13}/>,
            onSelect: () => applyTag(tag.name),
        })),
        {
            id: 'new-tag',
            label: t('notes.bulk_tag_new'),
            icon: <Plus size={13}/>,
            separatorBefore: true,
            onSelect: () => void prompt({ title: t('notes.bulk_tag_new'), placeholder: t('tags.new_placeholder') })
                .then((name) => { if (name) applyTag(name) }),
        },
    ];
    return (<div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center pb-3">
      <div className="anim-rise pointer-events-auto flex max-w-[calc(100%-1rem)] items-center gap-1 overflow-x-auto rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-overlay)] p-1 pl-3 shadow-[var(--shadow-pop)]">
        <span className="mr-1 text-[length:var(--text-11-5)] whitespace-nowrap text-[var(--text-secondary)]">{t("notes.selected")}<span className="tabular font-medium">{ids.length}</span>{t("notes.notes")}</span>
        <Tooltip label={offlineTooltip ?? (allStarred ? t("common.remove_from_favorites") : t("navigation.favorites"))}>
          <IconButton label={t("navigation.favorites")} size="sm" disabled={busy || offline} onClick={() => void runAll(() => performAll((id) => patchNote(id, { isStarred: !allStarred }), allStarred ? t("notes.removed_from_favorites") : t("notes.added_to_favorites")))}>
            <Star size={13} className={allStarred ? 'fill-current' : undefined}/>
          </IconButton>
        </Tooltip>
        <Tooltip label={offlineTooltip ?? t("notes.move_to_folder")}>
          <IconButton label={t("notes.move_to_folder")} size="sm" disabled={busy || offline} onClick={() => setFolderPickerOpen(true)}>
            <FolderInput size={13}/>
          </IconButton>
        </Tooltip>
        <Tooltip label={offlineTooltip ?? t("notes.bulk_tag")}>
          <IconButton ref={tagButtonRef} label={t("notes.bulk_tag")} size="sm" disabled={busy || offline} onClick={() => setTagMenuOpen(true)}>
            <Tag size={13}/>
          </IconButton>
        </Tooltip>
        <Tooltip label={offlineTooltip ?? t("notes.merge_notes")}>
          <IconButton label={t("notes.merge_notes")} size="sm" disabled={busy || offline} onClick={mergeSelected}>
            <Merge size={13}/>
          </IconButton>
        </Tooltip>
        <Tooltip label={offlineTooltip ?? t("navigation.archive")}>
          <IconButton label={t("navigation.archive")} size="sm" disabled={busy || offline} onClick={() => void runAll(() => performAll((id) => patchNote(id, { isArchived: true }), t("notes.archived")))}>
            <Archive size={13}/>
          </IconButton>
        </Tooltip>
        <Tooltip label={offlineTooltip ?? t("common.move_to_trash")}>
          <IconButton label={t("common.move_to_trash")} size="sm" disabled={busy || offline} className="text-[var(--text-tertiary)] hover:text-[var(--danger)]" onClick={() => void runAll(async () => {
            const ok = await confirm({
                title: t("notes.move_value0_notes_to_trash", { value0: ids.length }),
                description: t("notes.restore_it_from_trash_at_any_time"),
                confirmLabel: t("common.move_to_trash"),
                tone: 'danger',
            });
            if (ok)
                await performAll((id) => deleteNote(id), t("notes.deleted"));
        })}>
            <Trash2 size={13}/>
          </IconButton>
        </Tooltip>
        <span className="mx-0.5 h-4 w-px bg-[var(--border-subtle)]"/>
        <Tooltip label={t("notes.deselect")}>
          <IconButton label={t("notes.deselect")} size="sm" disabled={busy} onClick={clear}>
            <X size={13}/>
          </IconButton>
        </Tooltip>
      </div>

      <Menu anchor={tagButtonRef} open={tagMenuOpen} onClose={() => setTagMenuOpen(false)} items={tagItems} align="end" width={220}/>
      {folderPickerOpen && <FolderPicker open title={t("notes.move_to_folder")} folders={folders} currentId={commonFolderId} rootLabel={t("notes.remove_from_folder")} onSelect={(folderId) => void runAll(() => performAll((id) => patchNote(id, { folderId }), folderId ? t("notes.moved") : t("notes.moved_out")))} onClose={() => setFolderPickerOpen(false)}/>}
    </div>);
}
function BlogOpenIcon({ status }: { status: import('@shared/blog/model').BlogPostStatus }) {
    const key = blogStatusKey(status);
    return <BookOpen size={10} role="img" aria-label={t(key)} className={cn('anim-mark-enter shrink-0', status === 'published' || status === 'scheduled' ? 'text-[var(--accent)]' : status === 'pending_snapshot' ? 'text-[var(--warning)]' : 'text-[var(--text-quaternary)]')}/>;
}

function ListEmpty({ view, filtering, dayFiltering }: {
    view: string;
    filtering: boolean;
    dayFiltering: boolean;
}) {
    const shortcut = (combo: string) => prettyCombo(combo).join('+');
    if (filtering) {
        return <Empty art="search" title={t("notes.no_matching_notes")} description={t("notes.try_another_search_or_press_shortcut_to_search_everywhere", { shortcut: shortcut(APP_SHORTCUTS.search) })}/>;
    }
    if (dayFiltering) {
        return (<Empty art="search" title={t("notes.no_notes_on_this_day")} description={t("notes.no_notes_on_this_day_desc")} action={<button type="button" onClick={() => useUi.getState().setDateFilter(null)} className="inline-flex h-8 items-center gap-1.5 rounded-[var(--r-md)] border border-[var(--border-default)] px-3 text-[length:var(--text-12-5)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]">
            <X size={13}/>{t("notes.clear_day_filter")}</button>}/>);
    }
    const config: Record<string, {
        art: 'notes' | 'starred' | 'trash' | 'archive' | 'folder' | 'tag';
        title: string;
        desc: string;
    }> = {
        all: { art: 'notes', title: t("notes.no_notes_yet"), desc: t("notes.press_shortcut_or_the_plus_button_to_write_your_first_note", { shortcut: shortcut(APP_SHORTCUTS.newNote) }) },
        recent: { art: 'notes', title: t("notes.nothing_has_been_edited_recently"), desc: t("notes.write_something_and_it_will_appear_here") },
        blog: { art: 'notes', title: t("notes.no_blog_notes"), desc: t("notes.no_blog_notes_desc") },
        starred: { art: 'starred', title: t("notes.no_favorites_yet"), desc: t("notes.right_click_a_note_or_press_shortcut_to_favorite_it", { shortcut: shortcut(APP_SHORTCUTS.star) }) },
        pinned: { art: 'starred', title: t("notes.no_pinned_yet"), desc: t("notes.right_click_a_note_or_use_its_menu_to_pin_it") },
        unfiled: { art: 'folder', title: t("notes.every_note_is_filed"), desc: t("notes.everything_is_neatly_organized") },
        archived: { art: 'archive', title: t("notes.archive_is_empty"), desc: t("notes.keep_notes_here_when_you_want_them_out_of_the_way_but_not_deleted") },
        trash: { art: 'trash', title: t("notes.trash_is_empty"), desc: t("notes.deleted_notes_remain_until_you_restore_or_clear_them") },
        folder: { art: 'folder', title: t("notes.this_folder_is_still_empty"), desc: t("notes.drag_notes_in_or_create_new_ones_here") },
        untagged: { art: 'tag', title: t("notes.every_note_has_a_tag"), desc: t("notes.write_tags_in_the_note_to_link_them_automatically") },
        tag: { art: 'tag', title: t("notes.there_are_no_notes_with_this_tag"), desc: t("notes.write_tags_in_the_note_to_link_them_automatically") },
    };
    const item = config[view] ?? config.all!;
    return (<Empty art={item.art} title={item.title} description={item.desc} action={view !== 'trash' && view !== 'archived' ? (<button type="button" onClick={() => void createContextualNote()} className="inline-flex h-8 items-center gap-1.5 rounded-[var(--r-md)] border border-[var(--border-default)] px-3 text-[length:var(--text-12-5)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]">
            <Plus size={13}/>{t("common.new_note")}</button>) : undefined}/>);
}
interface Group {
    key: string;
    label: string | null;
    items: {
        note: NoteSummary;
        ranges: [
            number,
            number
        ][];
    }[];
}
type VirtualItem =
    | { kind: 'header'; key: string; label: string; index: number }
    | { kind: 'row'; key: string; groupKey: string; groupLabel: string; note: NoteSummary; ranges: [number, number][]; index: number }
function groupNotes(items: {
    note: NoteSummary;
    ranges: [
        number,
        number
    ][];
}[], sort: SortKey, isTrash: boolean, now: number, hasPinnedInFullList?: boolean): Group[] {
    const pinned = isTrash ? [] : items.filter((i) => i.note.isPinned);
    const rest = isTrash ? items : items.filter((i) => !i.note.isPinned);
    const groups: Group[] = [];
    if (pinned.length)
        groups.push({ key: 'pinned', label: t("notes.pin"), items: pinned });
    if (sort === 'updated' || sort === 'created' || isTrash) {
        let currentKey: string | null = null;
        let bucket: Group | null = null;
        for (const item of rest) {
            const stamp = isTrash
                ? (item.note.deletedAt ?? item.note.updatedAt)
                : sort === 'created'
                    ? item.note.createdAt
                    : item.note.updatedAt;
            const label = groupLabel(stamp, now);
            if (label !== currentKey) {
                currentKey = label;
                bucket = { key: `${label}-${groups.length}`, label, items: [] };
                groups.push(bucket);
            }
            bucket?.items.push(item);
        }
    }
    else if (rest.length) {
        const hasPinned = hasPinnedInFullList ?? Boolean(pinned.length);
        groups.push({ key: 'rest', label: hasPinned ? t("notes.other") : null, items: rest });
    }
    return groups.filter((g) => g.items.length);
}
function useEmptyTrash() {
    const emptyTrashAction = useNotes((s) => s.emptyTrash);
    const toast = useUi((s) => s.toast);
    const [emptyingTrash, setEmptyingTrash] = useState(false);
    const busyRef = useRef(false);
    const emptyTrash = async () => {
        if (busyRef.current)
            return;
        busyRef.current = true;
        setEmptyingTrash(true);
        try {
            const ok = await confirm({
                title: t("common.empty_trash"),
                description: t("notes.every_note_inside_will_be_permanently_deleted_and_cannot_be_recovered"),
                confirmLabel: t("common.clear"),
                tone: 'danger',
            });
            if (!ok)
                return;
            const purged = await emptyTrashAction();
            if (purged === null)
                return;
            toast({
                title: t("common.permanently_deleted_value0_notes", { value0: purged }),
                tone: 'success',
            });
        }
        catch (err) {
            toast({ title: t("notes.clearing_failed"), description: err instanceof Error ? err.message : String(err), tone: 'danger' });
        }
        finally {
            busyRef.current = false;
            setEmptyingTrash(false);
        }
    };
    return { emptyTrash, emptyingTrash };
}
