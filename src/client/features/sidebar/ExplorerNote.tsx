import { memo, useRef, useState } from 'react';
import { Archive, Bookmark, Brush, CloudDownload, Columns2, FileText, FolderInput, Lock, MoreHorizontal, Network, PenLine, Star, Trash2 } from 'lucide-react';
import type { Folder, NoteSummary } from '@shared/types';
import { isMindmapDocumentTitle } from '../../lib/markdown/mindmap/document';
import { isInkNoteTitle } from '../../lib/inkpad/document';
import { numericCollator } from '../../lib/collator';
import { cn } from '../../lib/cn';
import { t } from '../../lib/i18n';
import { IconButton } from '../../components/primitives';
import { Menu, useContextMenu, type MenuItem } from '../../components/overlay';
import { useNotes } from '../../store/notes';
import { useNoteLocks } from '../../store/note-locks';
import { useUi } from '../../store/ui';
import { FolderPicker } from "@/features/folders/FolderPicker";
import { useLintNoteMenuItems } from "@/features/linter/useLintMenuItems";
import { noteLockMenuItems } from "@/features/notes/note-lock-menu";
import { offlineGateMenuItem, offlineNoteMenuItems, useOfflineGate } from "@/features/notes/offline-notes";
import { offlineReadiness, useOfflineAttachments } from '../../lib/offline-attachments';
import { useSession } from '../../store/session';
import { writeNoteDrag } from '../../lib/note-drag';
import { treeIndent, treeItemProps, useTreeKeyboard } from '../../lib/tree';
import { noteFolderOwner } from '../../lib/folders';
import { splitByRanges } from '../../lib/fuzzy';
import { queryMatches, type Query } from '../../lib/query-match';
import { useCanHover } from '../../lib/hooks';
import { useSidebarDensity } from './sidebar-density';
import { noteBookmarkRef } from '@shared/bookmarks';
import { createBookmarkWithFeedback } from '../../lib/bookmark-actions';

export function groupExplorerNotes(notes: Record<string, NoteSummary>, folders: Folder[], locale: string): Map<string | null, NoteSummary[]> {
    const folderIds = new Set(folders.map((folder) => folder.id));
    const groups = new Map<string | null, NoteSummary[]>();
    for (const note of Object.values(notes)) {
        if (note.deletedAt || note.isArchived) continue;
        const parent = noteFolderOwner(note, folderIds);
        const siblings = groups.get(parent) ?? [];
        siblings.push(note);
        groups.set(parent, siblings);
    }
    for (const siblings of groups.values()) {
        const collator = numericCollator(locale);
        // A sealed title is an envelope, not a name: sorting it would order notes by ciphertext.
        siblings.sort((a, b) => collator.compare(a.isEncrypted ? '' : a.title, b.isEncrypted ? '' : b.title) || a.id.localeCompare(b.id));
    }
    return groups;
}

export const ExplorerNote = memo(ExplorerNoteRow);

/**
 * The row's title, with the part a filter query reached marked out. A reading-based hit has no
 * letters in the label to mark, so it comes back plain rather than underlining the wrong ones.
 */
function titleWithHighlight(note: NoteSummary, unlockedTitle: string | null, highlight?: Query): React.ReactNode {
    if (note.isEncrypted && unlockedTitle === null)
        return <span className="note-lock-mosaic" role="img" aria-label={t('notelock.masked')}/>;
    const title = unlockedTitle ?? note.title;
    if (!highlight?.text)
        return title;
    const match = queryMatches(highlight, unlockedTitle ?? (note.isEncrypted ? '' : note.title));
    if (!match?.ranges.length)
        return title;
    return splitByRanges(unlockedTitle ?? note.title, match.ranges).map((part, index) => part.hit
        ? <span key={index} className="font-semibold text-[var(--accent)]">{part.text}</span>
        : <span key={index}>{part.text}</span>);
}

// Every explorer row subscribes to several store slices; without memoising the row, a note
// change re-renders every visible row in the explorer.
function ExplorerNoteRow({ note, depth, canOpenToSide, trailing, highlight, setSize, posInSet }: { note: NoteSummary; depth: number; canOpenToSide: boolean; trailing?: React.ReactNode; highlight?: Query; setSize?: number; posInSet?: number }) {
    const active = useUi((s) => s.activeNoteId === note.id);
    const touch = useSidebarDensity() === 'touch';
    const canHover = useCanHover();
    const unlockedTitle = useNoteLocks((s) => s.unlocked[note.id]?.title ?? null);
    const offlinePinned = useSession((s) => (s.settings.notes.offlineNoteIds ?? []).includes(note.id));
    const offlineIndex = useOfflineAttachments((s) => s.index);
    const openNote = useNotes((s) => s.openNote);
    const patchNote = useNotes((s) => s.patchNote);
    const deleteNote = useNotes((s) => s.deleteNote);
    const folders = useNotes((s) => s.folders);
    const lintItems = useLintNoteMenuItems(note.id);
    const { offline, reason: offlineReason } = useOfflineGate();
    const offlineGate = offlineGateMenuItem(offline, offlineReason);
    const anchor = useRef<HTMLDivElement>(null);
    const contextMenu = useContextMenu();
    const [menuOpen, setMenuOpen] = useState(false);
    const [moving, setMoving] = useState(false);
    const onKeyDown = useTreeKeyboard();
    const open = (side = false) => {
        useUi.getState().openExplorer(folders.some((folder) => folder.id === note.folderId) ? note.folderId : null);
        void openNote(note.id, side ? { pane: 'secondary' } : undefined);
    };
    const items: MenuItem[] = [
        ...(canOpenToSide ? [{ id: 'side', label: t('notes.open_to_side'), icon: <Columns2 size={13}/>, onSelect: () => open(true) }] : []),
        { id: 'star', label: note.isStarred ? t('common.remove_from_favorites') : t('navigation.favorites'), icon: <Star size={13}/>, onSelect: () => void patchNote(note.id, { isStarred: !note.isStarred }) },
        { id: 'bookmark', label: t('notes.add_bookmark'), icon: <Bookmark size={13}/>, ...offlineGate, onSelect: () => void createBookmarkWithFeedback({ kind: 'note', ref: noteBookmarkRef(note.id), title: note.title || t('common.untitled_note') }) },
        { id: 'new-drawing', label: t('common.new_drawing'), icon: <Brush size={13}/>, onSelect: () => void useNotes.getState().createExcalidrawNote(note.folderId) },
        { id: 'new-ink', label: t('common.new_ink'), icon: <PenLine size={13}/>, onSelect: () => void useNotes.getState().createInkNote(note.folderId) },
        { id: 'new-mindmap', label: t('common.new_mindmap'), icon: <Network size={13}/>, onSelect: () => void useNotes.getState().createMindmapNote(note.folderId) },
        { id: 'move', label: t('notes.move_to_folder'), icon: <FolderInput size={13}/>, onSelect: () => setMoving(true) },
        { id: 'archive', label: t('navigation.archive'), icon: <Archive size={13}/>, onSelect: () => void patchNote(note.id, { isArchived: true }) },
        ...lintItems,
        ...noteLockMenuItems(note, unlockedTitle !== null),
        ...offlineNoteMenuItems(note),
        { id: 'delete', label: t('common.move_to_trash'), icon: <Trash2 size={13}/>, separatorBefore: true, tone: 'danger', ...offlineGate, onSelect: () => void deleteNote(note.id) },
    ];
    const isDrawing = note.title.endsWith('.excalidraw');
    const isInk = isInkNoteTitle(note.title);
    const isMindmap = isMindmapDocumentTitle(note.title);
    return <div {...treeItemProps({ level: depth + 1, selected: active, setSize, posInSet })} data-tree-note-id={note.id} data-drop-blocked="" style={{ contentVisibility: 'auto', containIntrinsicSize: touch ? 'auto 40px' : 'auto 30px' }}>
        <div ref={anchor} draggable onDragStart={(event) => {
            const selected = useUi.getState().selectedIds;
            writeNoteDrag(event, selected.length > 1 && selected.includes(note.id) ? selected : [note.id]);
        }} onContextMenu={(event) => { setMenuOpen(false); contextMenu.onContextMenu(event); }} className={cn('group relative flex items-center gap-1 rounded-[var(--r-md)] pr-1', touch ? 'h-11' : 'h-11 md:h-[30px]', active ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]')} style={{ paddingLeft: treeIndent(depth) }}>
            <span className="w-8 shrink-0 md:w-4"/>
            {note.isEncrypted && unlockedTitle === null ? (
                <Lock size={14} className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}/>
            ) : isDrawing ? (
                <Brush size={14} className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}/>
            ) : isInk ? (
                <PenLine size={14} className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}/>
            ) : isMindmap ? (
                <Network size={14} className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}/>
            ) : (
                <FileText size={14} className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}/>
            )}
            <button type="button" tabIndex={-1} data-tree-note-open data-tree-row data-navigation-item aria-current={active ? 'page' : undefined} title={unlockedTitle ?? (note.isEncrypted ? t('notelock.masked') : note.title || t('common.untitled_note'))} onClick={() => open()} onKeyDown={onKeyDown} className="h-full min-w-0 flex-1 truncate pl-1 text-left text-[length:var(--text-12-5)]">
                {titleWithHighlight(note, unlockedTitle, highlight)}
            </button>
            {offlinePinned && <CloudDownload role="img" aria-label={t(offlineReadiness(note.id, offlinePinned, offlineIndex) === 'complete' ? 'notes.offline_ready_complete' : 'notes.offline_text_only_badge')} className="shrink-0 text-[var(--text-tertiary)]"/>}
            {trailing}
            <IconButton label={t('common.more_actions')} size="sm" tabIndex={-1} density={touch ? 'touch' : undefined} onClick={() => { contextMenu.close(); setMenuOpen(true); }} className={cn('shrink-0 transition-opacity', canHover ? 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100' : 'opacity-100')}><MoreHorizontal size={13}/></IconButton>
        </div>
        <Menu anchor={anchor} open={menuOpen} onClose={() => setMenuOpen(false)} items={items}/>
        {contextMenu.point && <Menu anchor={contextMenu.point} open onClose={contextMenu.close} items={items}/>}
        <FolderPicker open={moving} title={t('notes.move_to_folder')} folders={folders} currentId={note.folderId} onSelect={(folderId) => void patchNote(note.id, { folderId })} onClose={() => setMoving(false)}/>
    </div>;
}
