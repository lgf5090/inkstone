import { useRef, useState } from 'react';
import { Archive, ArrowDown, Bookmark, ArrowUp, ArrowUpDown, Brush, ChevronRight, CornerUpLeft, Download, FilePlus2, FolderInput, FolderPlus, Inbox, KeyRound, Lock, MoreHorizontal, Network, Palette, Pencil, PenLine, Settings2, Smile, SortAsc, Sparkles, Trash2, WandSparkles } from 'lucide-react';
import { LIMITS } from '@shared/constants';
import type { NoteSummary } from '@shared/types';
import { cn } from '../../lib/cn';
import { commitOnEnter } from '../../components/form';
import { IconButton } from '../../components/primitives';
import { Menu, MenuSubmenuList, Tooltip, confirm, useContextMenu, type MenuItem } from '../../components/overlay';
import { useUi } from '../../store/ui';
import { useDropState } from '../../lib/drop-state';
import { useNotes, type FolderNode } from '../../store/notes';
import { folderMoveExclusions, folderPathLabel, openFolderView } from '../../lib/folders';
import { splitByRanges } from '../../lib/fuzzy';
import { queryMatches, type Query } from '../../lib/query-match';
import { isImeComposing } from '../../lib/ime';
import { useFolderPreferences } from '../../lib/folder-prefs';
import { FOLDER_DRAG_TYPE, isNoteDrag, leftDropTarget, readDraggedNoteIds } from '../../lib/note-drag';
import { FolderColorMenu, FolderIconMenu } from "@/features/folders/FolderAppearanceMenus";
import { FolderMoveMenu } from "@/features/folders/FolderMoveMenu";
import { openTemplaterPickerForFolder } from "@/features/templater/picker-request";
import { useLintFolderMenuItems } from "@/features/linter/useLintMenuItems";
import { treeIndent, treeItemProps, useTreeChildrenMount, useTreeKeyboard } from '../../lib/tree';
import { t } from "../../lib/i18n";
import { ExplorerNote } from './ExplorerNote';
import { WindowedNoteRows } from './windowed-note-rows';
import { FolderMotionIcon } from '../../components/FolderMotionIcon';
import { startChatAboutFolder } from "@/features/chat/start-chat";
import { summarizeFolder } from "@/features/chat/folder-summary";
import { decryptFolderFromMenu, lockFolderFromMenu } from "@/features/notes/note-lock-actions";
import { IS_DEMO_MODE } from '../../lib/runtime';
import { offlineGateMenuItem, useOfflineGate } from "@/features/notes/offline-notes";
import { useCanHover } from '../../lib/hooks';
import { useSidebarDensity } from './sidebar-density';
import { folderBookmarkRef } from '@shared/bookmarks';
import { createBookmarkWithFeedback } from '../../lib/bookmark-actions';

/**
 * The folder's own name, with the letters the query reached underlined.
 *
 * A reading-based hit (the pinyin initials of a Chinese name) has no letters in the label to
 * mark, so it renders as plain text rather than underlining the wrong characters.
 */
/** What the folder filter leaves on screen, in the shape every row of the tree reads. */
export interface FolderRowSearch {
    open: boolean;
    matched: ReadonlySet<string>;
    whole: ReadonlySet<string>;
    notes: ReadonlySet<string>;
    query: Query;
}
function FolderNameText({ name, search }: { name: string; search: FolderRowSearch }) {
    if (!search.open)
        return name;
    const match = queryMatches(search.query, name);
    if (!match)
        return name;
    return splitByRanges(name, match.ranges).map((part, index) => part.hit
        ? <span key={index} className="font-semibold text-[var(--accent)]">{part.text}</span>
        : <span key={index}>{part.text}</span>);
}
export function FolderRow({ node, notesByFolder, mobile, canOpenToSide, siblings, index, parentNode, parentSiblings, onCreateChild, onMove, onChooseParent, rootTree, onSortSiblings, onExportZip, onDropNotes, onToggleInbox, createdFolderId, renamingId, onStartRename, onFinishRename, search, }: {
    node: FolderNode;
    notesByFolder: Map<string | null, NoteSummary[]>;
    mobile: boolean;
    canOpenToSide: boolean;
    siblings: FolderNode[];
    index: number;
    parentNode: FolderNode | null;
    parentSiblings: FolderNode[];
    onCreateChild: (parentId: string | null) => void;
    onMove: (id: string, parentId: string | null, beforeId: string | null) => boolean;
    onChooseParent: (id: string) => void;
    rootTree: FolderNode[];
    onSortSiblings: (siblings: FolderNode[]) => void;
    onExportZip: (node: FolderNode) => void;
    onDropNotes: (noteIds: string[], folderId: string | null) => void;
    onToggleInbox: (node: FolderNode) => void;
    createdFolderId: string | null;
    renamingId: string | null;
    onStartRename: (id: string) => void;
    onFinishRename: () => void;
    search: FolderRowSearch;
}) {
    const view = useUi((s) => s.view);
    const touch = useSidebarDensity() === 'touch';
    const canHover = useCanHover();
    const activeFolderId = useUi((s) => s.folderId);
    const storedExpanded = useUi((s) => s.expandedFolders.includes(node.id));
    const expanded = search.open || storedExpanded;
    const toggleFolder = useUi((s) => s.toggleFolder);
    const folders = useNotes((s) => s.folders ?? []);
    const patchFolder = useNotes((s) => s.patchFolder);
    const deleteFolder = useNotes((s) => s.deleteFolder);
    const { inboxFolderId } = useFolderPreferences();
    const isInbox = inboxFolderId === node.id;
    const directNoteCount = node.directNotes;
    const [dropState, setDropState] = useDropState<'none' | 'before' | 'inside' | 'after'>('none');
    const menu = useContextMenu();
    const { offline, reason: offlineReason } = useOfflineGate();
    const offlineGate = offlineGateMenuItem(offline, offlineReason);
    const lintItems = useLintFolderMenuItems(node.id);
    const buttonRef = useRef<HTMLDivElement>(null);
    const removingRef = useRef(false);
    const renamingRef = useRef(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const active = view === 'folder' && activeFolderId === node.id;
    // A folder the query named shows what it holds; one the query only walks through shows the note
    // it walked through, and nothing else.
    const folderNotes = notesByFolder.get(node.id) ?? [];
    const visibleNotes = search.open && !search.whole.has(node.id)
        ? folderNotes.filter((note) => search.notes.has(note.id))
        : folderNotes;
    const hasChildren = node.children.length > 0 || visibleNotes.length > 0;
    const justCreated = createdFolderId === node.id;
    const renaming = renamingId === node.id;
    const canCreateChild = node.depth + 1 < LIMITS.folderDepthMax;
    const { childrenMounted, childrenVisible } = useTreeChildrenMount(expanded, hasChildren);
    const rename = (name: string) => {
        if (offline) {
            onFinishRename();
            return;
        }
        const trimmed = name.trim();
        if (!trimmed || trimmed === node.name) {
            onFinishRename();
            return;
        }
        if (renamingRef.current)
            return;
        renamingRef.current = true;
        onFinishRename();
        patchFolder(node.id, { name: trimmed });
        queueMicrotask(() => {
            renamingRef.current = false;
        });
    };
    const remove = async () => {
        if (offline || removingRef.current)
            return;
        removingRef.current = true;
        try {
            const hasContent = directNoteCount > 0 || hasChildren;
            const ok = await confirm({
                title: t("sidebar.delete_folder_value0", { value0: node.name }),
                description: hasContent
                    ? t("folders.delete_contents_move_up", { value0: directNoteCount, value1: node.children.length }) : t("sidebar.this_folder_is_empty"),
                confirmLabel: t("common.delete"),
                tone: 'danger',
            });
            if (!ok)
                return;
            deleteFolder(node.id);
        }
        finally {
            removingRef.current = false;
        }
    };
    const moveEarlier = () => {
        const previous = siblings[index - 1];
        if (previous)
            void onMove(node.id, node.parentId, previous.id);
    };
    const moveLater = () => {
        if (index >= siblings.length - 1)
            return;
        void onMove(node.id, node.parentId, siblings[index + 2]?.id ?? null);
    };
    const moveOut = () => {
        if (!parentNode)
            return;
        const parentIndex = parentSiblings.findIndex((folder) => folder.id === parentNode.id);
        if (parentIndex < 0)
            return;
        void onMove(node.id, parentNode.parentId, parentSiblings[parentIndex + 1]?.id ?? null);
    };
    const menuItems: MenuItem[] = [
        { id: 'rename', label: t("sidebar.rename"), icon: <Pencil size={13}/>, ...offlineGate, onSelect: () => onStartRename(node.id) },
        { id: 'bookmark', label: t('notes.add_bookmark'), icon: <Bookmark size={13}/>, ...offlineGate, onSelect: () => void createBookmarkWithFeedback({ kind: 'folder', ref: folderBookmarkRef(node.id), title: node.name }) },
        { id: 'new-note', label: t("sidebar.create_new_note_here"), icon: <FilePlus2 size={13}/>, onSelect: () => {
            useUi.getState().openExplorer(node.id);
            useUi.getState().expandFolder(node.id);
            void useNotes.getState().createNote({ folderId: node.id });
        } },
        { id: 'new-from-template', label: t("templater.cmd.create"), icon: <FilePlus2 size={13}/>, onSelect: () => openTemplaterPickerForFolder('create', node.id) },
        { id: 'new-drawing', label: t("sidebar.create_new_drawing_here"), icon: <Brush size={13}/>, onSelect: () => {
            useUi.getState().openExplorer(node.id);
            useUi.getState().expandFolder(node.id);
            void useNotes.getState().createExcalidrawNote(node.id);
        } },
        { id: 'new-ink', label: t("sidebar.create_new_ink_here"), icon: <PenLine size={13}/>, onSelect: () => {
            useUi.getState().openExplorer(node.id);
            useUi.getState().expandFolder(node.id);
            void useNotes.getState().createInkNote(node.id);
        } },
        { id: 'new-mindmap', label: t("sidebar.create_new_mindmap_here"), icon: <Network size={13}/>, onSelect: () => {
            useUi.getState().openExplorer(node.id);
            useUi.getState().expandFolder(node.id);
            void useNotes.getState().createMindmapNote(node.id);
        } },
        { id: 'new-child', label: t("sidebar.new_subfolder"), icon: <FolderPlus size={13}/>, disabled: !canCreateChild, ...offlineGate, onSelect: () => onCreateChild(node.id) },
        { id: 'color', label: t("folders.color"), icon: <Palette size={13}/>, separatorBefore: true, ...offlineGate, submenu: ({ closeMenu }) => (<FolderColorMenu color={node.color} onSelectColor={(color) => {
                if (!offline) patchFolder(node.id, { color });
                closeMenu();
            }} onManageFolders={() => {
                closeMenu();
                useUi.getState().openPanel('folders');
            }}/>) },
        { id: 'icon', label: t("folders.icon"), icon: <Smile size={13}/>, ...offlineGate, submenu: ({ closeMenu }) => (<FolderIconMenu icon={node.icon} onSelectIcon={(icon) => {
                if (!offline) patchFolder(node.id, { icon });
                closeMenu();
            }}/>) },
        { id: 'inbox', label: isInbox ? t("folders.unset_inbox") : t("folders.set_as_inbox"), icon: <Inbox size={13}/>, onSelect: () => onToggleInbox(node) },
        {
            id: 'move-to', label: t("folders.move_to"), icon: <FolderInput size={13}/>, separatorBefore: true, ...offlineGate,
            ...(mobile
                ? { onSelect: () => onChooseParent(node.id) }
                : {
                    submenu: ({ closeMenu }) => (<FolderMoveMenu
                        tree={rootTree} subject={node} currentParentId={node.parentId}
                        excludedIds={folderMoveExclusions(folders, node.id)} inboxFolderId={inboxFolderId}
                        onSelect={(parentId) => {
                            void onMove(node.id, parentId, null);
                            closeMenu();
                        }}/>),
                }),
        },
        { id: 'arrange', label: t("folders.group_arrange"), icon: <ArrowUpDown size={13}/>, separatorBefore: true, ...offlineGate, submenu: ({ closeMenu }) => (<MenuSubmenuList label={t("folders.group_arrange")} items={[
                { id: 'move-earlier', label: t("sidebar.move_earlier"), icon: <ArrowUp size={13}/>, disabled: index === 0, onSelect: () => {
                    moveEarlier();
                    closeMenu();
                } },
                { id: 'move-later', label: t("sidebar.move_later"), icon: <ArrowDown size={13}/>, disabled: index === siblings.length - 1, onSelect: () => {
                    moveLater();
                    closeMenu();
                } },
                { id: 'move-out', label: t("sidebar.move_out_one_level"), icon: <CornerUpLeft size={13}/>, disabled: !parentNode, onSelect: () => {
                    moveOut();
                    closeMenu();
                } },
                { id: 'sort', label: t("folders.sort_by_name"), icon: <SortAsc size={13}/>, disabled: siblings.length < 2, separatorBefore: true, onSelect: () => {
                    onSortSiblings(siblings);
                    closeMenu();
                } },
            ]}/>) },
        { id: 'archive', label: t("folders.group_archive"), icon: <Archive size={13}/>, submenu: ({ closeMenu }) => (<MenuSubmenuList label={t("folders.group_archive")} items={[
                { id: 'export-zip', label: t("folders.export_zip"), icon: <Download size={13}/>, onSelect: () => {
                    onExportZip(node);
                    closeMenu();
                } },
                { id: 'manage', label: t("folders.manage_folders"), icon: <Settings2 size={13}/>, onSelect: () => {
                    useUi.getState().openPanel('folders');
                    closeMenu();
                } },
            ]}/>) },
        ...lintItems,
        {
            id: 'ask-about',
            label: t("assistant.scope.about_folder"),
            icon: <Sparkles size={13}/>,
            separatorBefore: true,
            onSelect: () => startChatAboutFolder(node.id),
        },
        {
            id: 'summarize',
            label: t("assistant.folder_summary.command"),
            icon: <WandSparkles size={13}/>,
            onSelect: () => void summarizeFolder(node.id),
        },
        ...(IS_DEMO_MODE ? [] : [
            {
                id: 'lock-folder',
                label: t('notelock.menu_folder_lock'),
                icon: <Lock size={13}/>,
                separatorBefore: true,
                onSelect: () => void lockFolderFromMenu(node.id, node.name),
            },
            {
                id: 'unlock-folder',
                label: t('notelock.menu_folder_remove'),
                icon: <KeyRound size={13}/>,
                onSelect: () => void decryptFolderFromMenu(node.id, node.name),
            },
        ]),
        { id: 'delete', label: t("sidebar.delete_folder"), icon: <Trash2 size={13}/>, tone: 'danger', separatorBefore: true, ...offlineGate, onSelect: () => void remove() },
    ];
    const onKeyDown = useTreeKeyboard({
        onKey: (event) => {
            if (offline)
                return false;
            if (event.key === 'F2') {
                onStartRename(node.id);
                return true;
            }
            if (event.key === 'Delete') {
                void remove();
                return true;
            }
            return false;
        },
    });
    return (<div {...treeItemProps({ level: node.depth + 1, expanded: hasChildren ? expanded : undefined, selected: active, setSize: siblings.length, posInSet: index + 1 })} className={cn(justCreated && 'anim-tree-item-enter')} data-new-folder={justCreated || undefined}>
      <div ref={buttonRef} data-folder-drop-target onContextMenu={(event) => {
            setMenuOpen(false);
            menu.onContextMenu(event);
        }} onDragOver={(e) => {
            if (offline || !isNoteDrag(e) && !e.dataTransfer.types.includes(FOLDER_DRAG_TYPE))
                return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'move';
            if (isNoteDrag(e)) {
                setDropState('inside');
                return;
            }
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = rect.height ? (e.clientY - rect.top) / rect.height : 0.5;
            setDropState(ratio < 0.28 ? 'before' : ratio > 0.72 ? 'after' : 'inside');
        }} onDragLeave={(e) => {
            if (leftDropTarget(e))
                setDropState('none');
        }} onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDropState('none');
            if (offline)
                return;
            const noteIds = readDraggedNoteIds(e);
            if (noteIds.length > 0) {
                onDropNotes(noteIds, node.id);
                return;
            }
            const folderId = e.dataTransfer.getData(FOLDER_DRAG_TYPE);
            if (folderId && folderId !== node.id) {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = rect.height ? (e.clientY - rect.top) / rect.height : 0.5;
                const placement = dropState === 'none'
                    ? ratio < 0.28 ? 'before' : ratio > 0.72 ? 'after' : 'inside'
                    : dropState;
                if (placement === 'before')
                    void onMove(folderId, node.parentId, node.id);
                else if (placement === 'after')
                    void onMove(folderId, node.parentId, siblings[index + 1]?.id ?? null);
                else
                    void onMove(folderId, node.id, null);
            }
        }} draggable={!renaming && !offline} onDragStart={(e) => {
            if (offline) {
                e.preventDefault();
                return;
            }
            e.dataTransfer.setData(FOLDER_DRAG_TYPE, node.id);
            e.dataTransfer.effectAllowed = 'move';
        }} className={cn('group relative flex items-center gap-1 rounded-[var(--r-md)] pr-1', touch ? 'h-10' : 'h-11 md:h-[30px]', 'transition-colors duration-[var(--dur-fast)]', active
            ? 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]', dropState === 'inside' && 'ring-1 ring-[var(--accent)]')} style={{ paddingLeft: treeIndent(node.depth) }}>
        {dropState === 'before' && <span aria-hidden="true" className="pointer-events-none absolute top-0 right-1 left-1 h-px bg-[var(--accent)]"/>}
        {dropState === 'after' && <span aria-hidden="true" className="pointer-events-none absolute right-1 bottom-0 left-1 h-px bg-[var(--accent)]"/>}
        <Tooltip label={expanded ? t("sidebar.collapse") : t("sidebar.expand")} side="right">
          <button type="button" disabled={!hasChildren} aria-label={expanded ? t("sidebar.collapse") : t("sidebar.expand")} tabIndex={-1} data-tree-toggle onClick={(e) => {
                e.stopPropagation();
                toggleFolder(node.id);
            }}
            className={cn('flex shrink-0 items-center justify-center rounded text-[var(--text-quaternary)]', touch ? 'size-9' : 'size-8 md:size-6', 'transition-transform duration-[var(--dur-base)] ease-[var(--ease-out)]', expanded && 'rotate-90', !hasChildren && 'invisible')}>
            <ChevronRight size={12}/>
          </button>
        </Tooltip>

        <span className={cn('shrink-0', active && !node.color ? 'text-[var(--accent)]' : !node.color && 'text-[var(--text-tertiary)]')} style={{ color: node.color ?? undefined }}>
          {node.icon ? (<span className={cn('text-[length:var(--text-13)] leading-none', justCreated && 'anim-mark-enter')}>{node.icon}</span>) : (<FolderMotionIcon open={expanded && hasChildren} drawing={justCreated}/>)}
        </span>

        {renaming ? (<input aria-label={t("sidebar.rename")} autoFocus defaultValue={node.name} onBlur={(e) => void rename(e.target.value)} onKeyDown={(e) => {
                if (isImeComposing(e))
                    return;
                commitOnEnter(e, () => void rename(e.currentTarget.value));
                if (e.key === 'Escape') {
                    e.currentTarget.value = node.name;
                    onFinishRename();
                }
                e.stopPropagation();
            }} className="min-w-0 flex-1 rounded-[var(--r-xs)] border border-[var(--accent)] bg-[var(--bg-surface)] px-1 py-px text-[length:var(--text-12-5)] outline-none"/>) : (<Tooltip label={folderPathLabel(folders, node.id)} side="right">
            <button data-navigation-item={mobile || undefined} data-tree-row tabIndex={-1} type="button" aria-label={node.name} aria-current={active ? 'page' : undefined} onClick={() => {
                if (mobile) openFolderView(folders, node.id);
                else {
                    useUi.getState().openExplorer(node.id);
                    toggleFolder(node.id);
                }
            }} onDoubleClick={() => { if (!offline) onStartRename(node.id); }} onKeyDown={onKeyDown} className="flex min-w-0 flex-1 items-center gap-1.5 truncate py-1 pl-1 text-left text-[length:var(--text-12-5)] font-medium">
              <span className="min-w-0 truncate"><FolderNameText name={node.name} search={search}/></span>
              {isInbox && (<Tooltip label={t("folders.inbox")} side="right">
                <Inbox size={11} role="img" aria-label={t("folders.inbox")} className="shrink-0 text-[var(--accent)]"/>
              </Tooltip>)}
            </button>
          </Tooltip>)}

        {!renaming && (<>
            <span className={cn('shrink-0 text-[length:var(--text-11)] tabular text-[var(--text-quaternary)] transition-opacity', canHover && !touch && 'group-hover:opacity-0')}>
              {node.totalNotes > 0 ? node.totalNotes : ''}
            </span>
            <Tooltip label={t("common.more_actions")} side="left">
              <IconButton label={t("common.more_actions")} size="sm" density={touch ? 'touch' : undefined} onClick={(e) => {
                    e.stopPropagation();
                    menu.close();
                    setMenuOpen(true);
                }} className={cn('shrink-0 transition-opacity', canHover ? 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100' : 'opacity-100', !touch && 'md:absolute md:right-1')}>
                <MoreHorizontal size={13}/>
              </IconButton>
            </Tooltip>
          </>)}
      </div>

      {childrenMounted && (<div role="group" aria-hidden={!childrenVisible} inert={!childrenVisible} className={cn('folder-children-grid', childrenVisible && 'is-expanded')}>
          <div className="min-h-0 space-y-px overflow-hidden">
            {node.children.map((child, childIndex) => (<FolderRow
              key={child.id} node={child} notesByFolder={notesByFolder} mobile={mobile} canOpenToSide={canOpenToSide}
              siblings={node.children} index={childIndex} parentNode={node} parentSiblings={siblings}
              onCreateChild={onCreateChild} onMove={onMove} onChooseParent={onChooseParent} rootTree={rootTree}
              onSortSiblings={onSortSiblings} onExportZip={onExportZip} onDropNotes={onDropNotes} onToggleInbox={onToggleInbox}
              createdFolderId={createdFolderId} renamingId={renamingId} onStartRename={onStartRename}
              onFinishRename={onFinishRename} search={search}
            />))}
            {visibleNotes.length > 0 && (<WindowedNoteRows
              notes={visibleNotes} resetKey={visibleNotes.map((note) => note.id).join('|')}
              renderNote={(note) => <ExplorerNote key={note.id} note={note} depth={node.depth + 1} canOpenToSide={canOpenToSide} highlight={search.open ? search.query : undefined}/>}
            />)}
          </div>
        </div>)}

      <Menu anchor={buttonRef} open={menuOpen} onClose={() => setMenuOpen(false)} items={menuItems}/>
      {menu.point && (<Menu anchor={menu.point} open onClose={menu.close} items={menuItems}/>)}
    </div>);
}
