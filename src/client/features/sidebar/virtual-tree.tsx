import { useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronRight, Inbox } from 'lucide-react';
import type { NoteSummary } from '@shared/types';
import { cn } from '../../lib/cn';
import { IconButton } from '../../components/primitives';
import { Menu, Tooltip, useContextMenu, type MenuItem } from '../../components/overlay';
import { t } from '../../lib/i18n';
import { useLocale } from '../../lib/i18n';
import {
    CALENDAR_TREE,
    TODO_TREE,
    buildVirtualTreeCached,
    resolveTodoTag,
    splitTodoTags,
    virtualAncestorIds,
    virtualPathSegments,
    virtualPeriodKeyRange,
    virtualTreeRootLabel,
    type CalendarNode,
    type VirtualTreeNamespace,
} from '../../lib/calendar-tree';
import { saveCalendarPrefs, useCalendarTreePreferences } from '../../lib/calendar-prefs';
import { useNotes } from '../../store/notes';
import { isUnfiled } from '../../lib/folders';
import { isNoteDrag } from '../../lib/note-drag';
import { useSession } from '../../store/session';
import { useUi } from '../../store/ui';
import { ExplorerNote } from './ExplorerNote';
import { WindowedNoteRows } from './windowed-note-rows';
import { FolderMotionIcon } from '../../components/FolderMotionIcon';
import { treeIndent, treeItemProps, useTreeChildrenMount, useTreeKeyboard, useTreeRovingTabIndex } from '../../lib/tree';
import { useCanHover } from '../../lib/hooks';
import { useSidebarDensity } from './sidebar-density';

export function isDropBlockedTarget(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest('[data-drop-blocked]') !== null;
}

const VIRTUAL_DRAG_BLOCK = (event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
};
const INBOX_NOTE_DRAG_OVER = (event: React.DragEvent) => {
    if (!isNoteDrag(event)) {
        event.stopPropagation();
        return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
};
const INBOX_NOTE_DROP = (event: React.DragEvent) => {
    if (!isNoteDrag(event)) {
        event.preventDefault();
        event.stopPropagation();
    }
};

function useVirtualNotes(ns: VirtualTreeNamespace): { notes: Record<string, NoteSummary>; todoTags: string[] } {
    const notes = useNotes((s) => s.notes);
    const todoTag = useSession((s) => s.settings.notes?.todoTag ?? '');
    return useMemo(() => ({
        notes,
        todoTags: ns === TODO_TREE ? splitTodoTags(resolveTodoTag(todoTag)) : [],
    }), [notes, ns, todoTag]);
}

function descendantIds(nodes: CalendarNode[]): string[] {
    const ids: string[] = [];
    const walk = (list: CalendarNode[]) => {
        for (const node of list) {
            ids.push(node.id);
            walk(node.children);
        }
    };
    walk(nodes);
    return ids;
}

export function CalendarTree() {
    const { calendarVisible } = useCalendarTreePreferences();
    return calendarVisible
        ? <VirtualTree ns={CALENDAR_TREE} rootIcon={<CalendarDays size={14}/>} periodTree/>
        : null;
}

function VirtualTree({ ns, rootIcon, periodTree }: {
    ns: VirtualTreeNamespace;
    rootIcon: React.ReactNode;
    periodTree: boolean;
}) {
    const { showEmptyPeriods } = useCalendarTreePreferences();
    const { notes, todoTags } = useVirtualNotes(ns);
    const children = useMemo(
        () => buildVirtualTreeCached(notes, ns, showEmptyPeriods, ns === TODO_TREE ? todoTags : null),
        [ns, notes, showEmptyPeriods, todoTags],
    );
    const rootCount = useMemo(() => children.reduce((sum, child) => sum + child.count, 0), [children]);
    const root: CalendarNode = { id: ns.rootId, name: '', depth: -1, count: rootCount, children };
    const treeRef = useTreeRovingTabIndex();
    return (<div ref={treeRef} role="tree" data-drop-blocked aria-label={virtualTreeRootLabel(ns)} className="mt-0.5 space-y-px" onDragOver={VIRTUAL_DRAG_BLOCK} onDrop={VIRTUAL_DRAG_BLOCK}>
      <VirtualRow ns={ns} rootIcon={rootIcon} node={root} allIds={periodTree ? descendantIds(children) : []} showEmptyToggle={periodTree}/>
    </div>);
}

function VirtualRow({ ns, rootIcon, node, allIds, showEmptyToggle }: {
    ns: VirtualTreeNamespace;
    rootIcon: React.ReactNode;
    node: CalendarNode;
    allIds: string[];
    showEmptyToggle: boolean;
}) {
    const view = useUi((s) => s.view);
    const touch = useSidebarDensity() === 'touch';
    const canHover = useCanHover();
    const activeFolderId = useUi((s) => s.folderId);
    const expanded = useUi((s) => s.expandedFolders.includes(node.id));
    const toggleFolder = useUi((s) => s.toggleFolder);
    const hasChildren = node.children.length > 0;
    const isRoot = node.depth < 0;
    const active = view === 'folder' && activeFolderId === node.id;
    const { childrenMounted, childrenVisible } = useTreeChildrenMount(expanded, hasChildren);
    const { showEmptyPeriods } = useCalendarTreePreferences();
    const menu = useContextMenu();
    const anchor = useRef<HTMLDivElement>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const open = () => {
        const ancestors = virtualAncestorIds(node.id, ns);
        if (ancestors.length) {
            useUi.setState((state) => ({ expandedFolders: [...new Set([...state.expandedFolders, ...ancestors])] }));
        }
        useUi.getState().openView('folder', { folderId: node.id });
    };
    const segments = virtualPathSegments(node.id, ns);
    const rootLabel = virtualTreeRootLabel(ns);
    const pathLabel = segments ? [rootLabel, ...segments].join(' / ') : rootLabel;
    const range = virtualPeriodKeyRange(node.id, ns);
    const tooltip = range ? `${pathLabel} · ${range.start} ~ ${range.end}` : pathLabel;
    const hint = ns === TODO_TREE
        ? t("sidebar.todo_hint_value0", { value0: resolveTodoTag(useSession.getState().settings.notes?.todoTag) })
        : ns === CALENDAR_TREE ? t("sidebar.calendar_hint") : '';
    const menuItems: MenuItem[] = [
        {
            id: 'toggle',
            label: expanded ? t("sidebar.collapse") : t("sidebar.expand"),
            icon: <ChevronRight size={13}/>,
            disabled: !hasChildren,
            onSelect: () => toggleFolder(node.id),
        },
        {
            id: 'expand-all',
            label: t("sidebar.expand_branch"),
            disabled: allIds.length === 0,
            onSelect: () => useUi.setState((state) => ({ expandedFolders: [...new Set([...state.expandedFolders, node.id, ...allIds])] })),
        },
        {
            id: 'collapse-all',
            label: t("sidebar.collapse_branch"),
            disabled: allIds.length === 0,
            onSelect: () => useUi.setState((state) => ({ expandedFolders: state.expandedFolders.filter((id) => id !== node.id && !allIds.includes(id)) })),
        },
        { id: 'open', label: t("sidebar.open_in_list"), icon: <Inbox size={13}/>, separatorBefore: true, onSelect: open },
    ];
    if (showEmptyToggle) {
        menuItems.push({
            id: 'empty',
            label: showEmptyPeriods ? t("sidebar.hide_empty_periods") : t("sidebar.show_empty_periods"),
            separatorBefore: true,
            onSelect: () => saveCalendarPrefs({ showEmptyPeriods: !showEmptyPeriods }),
        });
    }
    const onKeyDown = useTreeKeyboard();
    // The synthetic tree root is built at `depth: -1` (see `VirtualTree`), so every row steps one
    // past its own depth: `node.depth + 1` for the indent and `node.depth + 2` for `aria-level`.
    // That is what lines the calendar/todo root up with the folder root, whose top-level nodes start
    // at `depth: 0` and so render at the same `treeIndent(0)` column and `aria-level: 1`. The `+1` is
    // not an off-by-one to remove — dropping it would push the folder tree's root one step left.
    return (<div {...treeItemProps({ level: node.depth + 2, expanded: hasChildren ? expanded : undefined, selected: active })} style={{ contentVisibility: 'auto', containIntrinsicSize: touch ? 'auto 40px' : 'auto 30px' }}>
      <div ref={anchor} onContextMenu={(event) => {
            setMenuOpen(false);
            menu.onContextMenu(event);
        }} className={cn('group relative flex items-center gap-1 rounded-[var(--r-md)] pr-1', touch ? 'h-10' : 'h-11 md:h-[30px]', 'transition-colors duration-[var(--dur-fast)]', active
            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]', node.count === 0 && !isRoot && 'opacity-60')} style={{ paddingLeft: treeIndent(node.depth + 1) }}>
        <Tooltip label={expanded ? t("sidebar.collapse") : t("sidebar.expand")} side="right">
          <button type="button" disabled={!hasChildren} aria-hidden={!hasChildren || undefined} tabIndex={hasChildren ? undefined : -1} data-tree-toggle aria-expanded={hasChildren ? expanded : undefined} onClick={(event) => {
                event.stopPropagation();
                toggleFolder(node.id);
            }} aria-label={expanded ? t("sidebar.collapse") : t("sidebar.expand")} className={cn('flex shrink-0 items-center justify-center rounded text-[var(--text-quaternary)]', touch ? 'size-9' : 'size-8 md:size-4', 'transition-transform duration-[var(--dur-base)] ease-[var(--ease-out)]', expanded && 'rotate-90', !hasChildren && 'invisible')}>
            <ChevronRight size={12}/>
          </button>
        </Tooltip>
        <span className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}>
          {isRoot ? rootIcon : <FolderMotionIcon open={expanded && hasChildren} drawing={false}/>}
        </span>
        <Tooltip label={hint ? `${tooltip} · ${hint}` : tooltip} side="right">
          <button data-tree-row tabIndex={-1} type="button" aria-current={active ? 'page' : undefined} onClick={open} onKeyDown={onKeyDown} className="min-w-0 flex-1 truncate py-1 pl-1 text-left text-[length:var(--text-12-5)] font-medium">
            {isRoot ? rootLabel : node.name}
          </button>
        </Tooltip>
        {node.count > 0 && (<span className={cn('shrink-0 text-[length:var(--text-11)] tabular text-[var(--text-quaternary)] transition-opacity', canHover && !touch && 'group-hover:opacity-0')}>
          {node.count}
        </span>)}
        <Tooltip label={t("common.more_actions")} side="left">
          <IconButton label={t("common.more_actions")} size="sm" density={touch ? 'touch' : undefined} onClick={(event) => {
                event.stopPropagation();
                menu.close();
                setMenuOpen(true);
            }} className={cn('shrink-0 transition-opacity', canHover ? 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100' : 'opacity-100', !touch && 'md:absolute md:right-1')}>
            <ChevronRight size={13} className="rotate-90"/>
          </IconButton>
        </Tooltip>
      </div>
      {childrenMounted && (<div role="group" aria-hidden={!childrenVisible} inert={!childrenVisible} className={cn('folder-children-grid', childrenVisible && 'is-expanded')}>
        <div className="min-h-0 space-y-px overflow-hidden">
          {node.children.map((child) => (<VirtualRow key={child.id} ns={ns} rootIcon={rootIcon} node={child} allIds={descendantIds(child.children)} showEmptyToggle={false}/>))}
        </div>
      </div>)}
      <Menu anchor={anchor} open={menuOpen} onClose={() => setMenuOpen(false)} items={menuItems}/>
      {menu.point && (<Menu anchor={menu.point} open onClose={menu.close} items={menuItems}/>)}
    </div>);
}

export function InboxTree() {
    const touch = useSidebarDensity() === 'touch';
    const canHover = useCanHover();
    const { inboxVisible } = useCalendarTreePreferences();
    const notes = useNotes((s) => s.notes);
    const locale = useLocale();
    const folders = useNotes((s) => s.folders);
    const unfiled = useMemo(() => {
        const folderIds = new Set(folders.map((folder) => folder.id));
        return Object.values(notes)
            .filter((note) => !note.deletedAt && !note.isArchived && isUnfiled(note, folderIds))
            .sort((a, b) => a.title.localeCompare(b.title, locale));
    }, [folders, locale, notes]);
    const expanded = useUi((s) => s.expandedFolders.includes('inbox'));
    const view = useUi((s) => s.view);
    const active = view === 'unfiled';
    const hasUnfiled = unfiled.length > 0;
    const { childrenMounted, childrenVisible } = useTreeChildrenMount(expanded, hasUnfiled);
    const onKeyDown = useTreeKeyboard();
    const menu = useContextMenu();
    const anchor = useRef<HTMLDivElement>(null);
    const treeRef = useTreeRovingTabIndex();
    const [menuOpen, setMenuOpen] = useState(false);
    const open = () => useUi.getState().openView('unfiled');
    if (!inboxVisible)
        return null;
    const menuItems: MenuItem[] = [
        {
            id: 'toggle',
            label: expanded ? t("sidebar.collapse") : t("sidebar.expand"),
            icon: <ChevronRight size={13}/>,
            disabled: unfiled.length === 0,
            onSelect: () => useUi.getState().toggleFolder('inbox'),
        },
        { id: 'open', label: t("sidebar.open_in_list"), separatorBefore: true, onSelect: open },
    ];
    return (<div ref={treeRef} role="tree" aria-label={t("sidebar.inbox_folder")} className="mt-0.5 space-y-px" onDragOver={INBOX_NOTE_DRAG_OVER} onDrop={INBOX_NOTE_DROP}>
      <div {...treeItemProps({ level: 1, expanded: unfiled.length > 0 ? expanded : undefined, selected: active })}>
      <div ref={anchor} onContextMenu={(event) => {
            setMenuOpen(false);
            menu.onContextMenu(event);
        }} className={cn('group relative flex items-center gap-1 rounded-[var(--r-md)] pr-1', touch ? 'h-10' : 'h-11 md:h-[30px]', 'transition-colors duration-[var(--dur-fast)]', active
            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]')} style={{ paddingLeft: treeIndent(0) }}>
        <Tooltip label={expanded ? t("sidebar.collapse") : t("sidebar.expand")} side="right">
          <button type="button" disabled={!hasUnfiled} aria-hidden={!hasUnfiled || undefined} tabIndex={hasUnfiled ? undefined : -1} data-tree-toggle aria-expanded={hasUnfiled ? expanded : undefined} onClick={(event) => {
                event.stopPropagation();
                useUi.getState().toggleFolder('inbox');
            }} aria-label={expanded ? t("sidebar.collapse") : t("sidebar.expand")} className={cn('flex shrink-0 items-center justify-center rounded text-[var(--text-quaternary)]', touch ? 'size-9' : 'size-8 md:size-4', 'transition-transform duration-[var(--dur-base)] ease-[var(--ease-out)]', expanded && 'rotate-90', !hasUnfiled && 'invisible')}>
            <ChevronRight size={12}/>
          </button>
        </Tooltip>
        <span className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}>
          <Inbox size={14}/>
        </span>
        <Tooltip label={t("sidebar.inbox_hint")} side="right">
          <button data-tree-row tabIndex={-1} type="button" aria-current={active ? 'page' : undefined} onClick={open} onKeyDown={onKeyDown} className="min-w-0 flex-1 truncate py-1 pl-1 text-left text-[length:var(--text-12-5)] font-medium">
            {t("sidebar.inbox_folder")}
          </button>
        </Tooltip>
        {unfiled.length > 0 && (<span className={cn('shrink-0 text-[length:var(--text-11)] tabular text-[var(--text-quaternary)] transition-opacity', canHover && !touch && 'group-hover:opacity-0')}>
          {unfiled.length}
        </span>)}
        <Tooltip label={t("common.more_actions")} side="left">
          <IconButton label={t("common.more_actions")} size="sm" density={touch ? 'touch' : undefined} onClick={(event) => {
                event.stopPropagation();
                menu.close();
                setMenuOpen(true);
            }} className={cn('shrink-0 transition-opacity', canHover ? 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100' : 'opacity-100', !touch && 'md:absolute md:right-1')}>
            <ChevronRight size={13} className="rotate-90"/>
          </IconButton>
        </Tooltip>
      </div>
      {childrenMounted && (<div role="group" aria-hidden={!childrenVisible} inert={!childrenVisible} className={cn('folder-children-grid', childrenVisible && 'is-expanded')}>
        <div className="min-h-0 space-y-px overflow-hidden">
          {unfiled.length > 0 && (<WindowedNoteRows notes={unfiled} resetKey={unfiled.map((note) => note.id).join('|')} renderNote={(note, index) => <ExplorerNote key={note.id} note={note} depth={1} canOpenToSide={false} setSize={unfiled.length} posInSet={index + 1}/>}/>)}
        </div>
      </div>)}
      </div>
      <Menu anchor={anchor} open={menuOpen} onClose={() => setMenuOpen(false)} items={menuItems}/>
      {menu.point && (<Menu anchor={menu.point} open onClose={menu.close} items={menuItems}/>)}
    </div>);
}
