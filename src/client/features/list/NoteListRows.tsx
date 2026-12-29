import { APP_SHORTCUTS } from '../../lib/shortcuts';
import { PenLine } from 'lucide-react';
import { memo, useRef, useState } from 'react';
import { Archive, Bookmark, BookOpen, Brush, CheckSquare2, Columns2, Copy, CopyPlus, FileCode, FileDown, FileText, FolderInput, Link2, Lock, Merge, MoreHorizontal, Network, Newspaper, Pin, PictureInPicture2, PinOff, Plus, RotateCcw, Sparkles, Star, StarOff, Tag, Trash2, Undo2, X } from 'lucide-react';
import { isMindmapDocumentTitle } from '../../lib/markdown/mindmap/document';
import { isInkNoteTitle } from '../../lib/inkpad/document';
import type { NoteSummary } from '@shared/types';
import { cn } from '../../lib/cn';
import { splitByRanges } from '../../lib/fuzzy';
import { useBreakpoint, useCanHover } from '../../lib/hooks';
import { exportNoteAsHtml, exportNoteAsMarkdown, exportNoteAsPdf } from '../../lib/export-note';
import { IconButton } from '../../components/primitives';
import { Menu, Tooltip, confirm, prompt, useContextMenu, type MenuItem } from '../../components/overlay';
import { useUi } from '../../store/ui';
import { startChatAboutNote } from "@/features/chat/start-chat";
import { useNotes } from '../../store/notes';
import { useNoteLocks } from '../../store/note-locks';
import { useSession } from '../../store/session';
import { writeNoteDrag } from '../../lib/note-drag';
import { openNoteFloatingWindow } from './note-floating-window';
import { FolderPicker } from "@/features/folders/FolderPicker";
import { useLongPress } from "@/features/workspace/context-menu/use-long-press";
import { useLintNoteMenuItems } from "@/features/linter/useLintMenuItems";
import { noteLockMenuItems } from "@/features/notes/note-lock-menu";
import { offlineGateMenuItem, offlineNoteMenuItems, useOfflineGate } from "@/features/notes/offline-notes";
import { trashRetentionCopy } from './trash-retention-copy';
import { t, useLocale } from "../../lib/i18n";
import { removeTagFromNote } from "@/features/tags/tagMutations";
import { addTagToNoteContent } from "@/features/tags/bulk-tag";
import { noteBookmarkRef } from '@shared/bookmarks';
import { createBookmarkWithFeedback } from '../../lib/bookmark-actions';
import { blogStatusKey, useBlogNoteStatus } from '../../store/blog-note-status';

export const NoteRow = memo(function NoteRow({ note, highlight, density, tagColors, onRangeSelect, }: {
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
    const canHover = useCanHover();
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
        const { publishNoteToBlog } = await import("@/features/blog/publish");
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
    const trashRetentionDays = useSession((s) => s.settings.notes.trashRetentionDays);
    const trashDaysLeft = inTrash && note.deletedAt && trashRetentionDays > 0
        ? Math.max(0, Math.ceil((note.deletedAt + trashRetentionDays * 86_400_000 - Date.now()) / 86_400_000))
        : null;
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
                onSelect: () => void patchNote(note.id, { isPinned: !note.isPinned }),
            },
            {
                id: 'star',
                label: note.isStarred ? t("common.remove_from_favorites") : t("navigation.favorites"),
                icon: note.isStarred ? <StarOff size={13}/> : <Star size={13}/>,
                combo: active ? APP_SHORTCUTS.star : undefined,
                onSelect: () => void patchNote(note.id, { isStarred: !note.isStarred }),
            },
            {
                id: 'bookmark',
                label: t("notes.add_bookmark"),
                icon: <Bookmark size={13}/>,
                ...offlineGate,
                onSelect: () => void createBookmarkWithFeedback({ kind: 'note', ref: noteBookmarkRef(note.id), title: note.title || t('common.untitled_note') }),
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
                onSelect: () => void patchNote(note.id, { isArchived: !note.isArchived }),
            },
            {
                id: 'move',
                label: t("notes.move_to_folder"),
                icon: <FolderInput size={13}/>,
                separatorBefore: true,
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
      <div role="option" id={`note-row-${note.id}`} aria-selected={selected || active} aria-current={active ? 'true' : undefined} data-note-id={note.id} draggable {...longPress.handlers} style={{ contentVisibility: 'auto', containIntrinsicSize: `auto ${intrinsicHeight}px` }} onDragStart={(e) => {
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
        }} className={cn('motion-note-row group relative cursor-default rounded-[var(--r-md)] border border-transparent px-2.5 transition-[background-color,border-color,box-shadow,transform] duration-[var(--dur-fast)]', breakpoint === 'desktop' || inTrash ? 'pr-[68px]' : 'pr-11', density === 'compact' ? 'py-[7px]' : 'py-2.5', selectionHighlighted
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
              {inTrash && (<span data-trash-retention={trashRetentionDays} className="shrink-0 text-[length:var(--text-10-5)] tabular text-[var(--text-tertiary)]">
                  {trashDaysLeft === null ? t("notes.trash_retention_never") : t("notes.trash_retention_days_left", { value0: trashDaysLeft })}
                </span>)}
            </div>

            {density === 'comfortable' && !locked && note.excerpt && (<p className="truncate-2 mt-1 text-[length:var(--text-12)] leading-[var(--ui-line)] text-[var(--text-tertiary)]">
                {note.excerpt}
              </p>)}

            {note.tags.length > 0 && !locked && density === 'comfortable' && (<div className="group/tags mt-1.5 flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
                {note.tags.map((tag) => (<span key={tag} className="flex max-w-[70%] shrink-0 items-center gap-px truncate">
                    <button type="button" tabIndex={-1} onClick={(event) => {
                            event.stopPropagation();
                            openView('tag', { tag });
                        }} className="truncate hover:underline" style={{ color: tagColors.get(tag) ?? undefined }}>
                      #{tag}
                    </button>
                    <button type="button" tabIndex={-1} aria-label={t("notes.remove_tag_value0", { value0: tag })} disabled={offline} onClick={(event) => {
                            event.stopPropagation();
                            void removeTagFromNote(note.id, tag);
                        }} className={cn('inline-flex size-6 shrink-0 items-center justify-center rounded-[var(--r-sm)] text-[var(--text-quaternary)] hover:text-[var(--danger)] disabled:hidden', canHover && 'opacity-0 transition-opacity focus-visible:opacity-100 group-hover/tags:opacity-100')}>
                      <X size={11}/>
                    </button>
                  </span>))}
              </div>)}
          </div>
        </div>
        {inTrash ? (<div className="absolute top-1.5 right-1.5 flex items-center gap-0.5">
            <Tooltip label={t("common.restore")} side="left">
              <IconButton label={t("common.restore")} size="sm" tabIndex={-1} disabled={offline} onClick={(event) => {
                  event.stopPropagation();
                  void restoreNote(note.id);
              }}>
                <RotateCcw size={14}/>
              </IconButton>
            </Tooltip>
            <Tooltip label={t("notes.delete_permanently")} side="left">
              <IconButton label={t("notes.delete_permanently")} size="sm" tabIndex={-1} disabled={purging || offline} onClick={(event) => {
                  event.stopPropagation();
                  void purge();
              }}>
                <Trash2 size={14}/>
              </IconButton>
            </Tooltip>
          </div>) : breakpoint === 'desktop' ? (<div className="absolute top-1.5 right-1.5 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            <Tooltip label={t("notes.open_to_side")} side="left">
              <IconButton label={t("notes.open_to_side")} size="sm" tabIndex={-1} active={openInSecondary} onClick={(event) => {
                  event.stopPropagation();
                  void openNote(note.id, { pane: 'secondary' });
              }}>
                <Columns2 size={14}/>
              </IconButton>
            </Tooltip>
            <Tooltip label={t("notes.open_in_floating_window")} side="left">
              <IconButton label={t("notes.open_in_floating_window")} size="sm" tabIndex={-1} onClick={(event) => {
                  event.stopPropagation();
                  openNoteFloatingWindow(note, event.currentTarget.closest('[data-note-id]')?.getBoundingClientRect() ?? null);
              }}>
                <PictureInPicture2 size={14}/>
              </IconButton>
            </Tooltip>
          </div>) : (<Tooltip label={t("common.more_actions")} side="left">
            <IconButton ref={menuButtonRef} label={t("common.more_actions")} size="sm" tabIndex={-1} onClick={(event) => {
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
export function BulkBar() {
    const selectedIds = useUi((s) => s.selectedIds);
    const trashRetentionDays = useSession((s) => s.settings.notes.trashRetentionDays);
    const trashDeleteCopy = trashRetentionCopy('confirm', trashRetentionDays);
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
                written += outcomes.filter((outcome) => outcome.status === 'written').length;
                skipped += outcomes.filter((outcome) => outcome.status !== 'written').length;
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
    const mergeSelectedIntoNew = () => {
        const targetId = activeNoteId && ids.includes(activeNoteId) ? activeNoteId : ids[0]!;
        const sources = ids.filter((id) => id !== targetId);
        void runAll(async () => {
            const accepted = await confirm({
                title: t('notes.merge_into_new_confirm', { value0: ids.length }),
                description: t('notes.merge_into_new_desc'),
                confirmLabel: t('notes.merge_into_new'),
            });
            if (!accepted) return;
            const merged = await mergeNotes(targetId, sources, { mode: 'into-new', keepSources: true });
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
        <Tooltip label={allStarred ? t("common.remove_from_favorites") : t("navigation.favorites")}>
          <IconButton label={t("navigation.favorites")} size="sm" disabled={busy} onClick={() => void runAll(() => performAll((id) => patchNote(id, { isStarred: !allStarred }), allStarred ? t("notes.removed_from_favorites") : t("notes.added_to_favorites")))}>
            <Star size={13} className={allStarred ? 'fill-current' : undefined}/>
          </IconButton>
        </Tooltip>
        <Tooltip label={t("notes.move_to_folder")}>
          <IconButton label={t("notes.move_to_folder")} size="sm" disabled={busy} onClick={() => setFolderPickerOpen(true)}>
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
        <Tooltip label={offlineTooltip ?? t("notes.merge_into_new")}>
          <IconButton label={t("notes.merge_into_new")} size="sm" disabled={busy || offline} onClick={mergeSelectedIntoNew}>
            <CopyPlus size={13}/>
          </IconButton>
        </Tooltip>
        <Tooltip label={t("navigation.archive")}>
          <IconButton label={t("navigation.archive")} size="sm" disabled={busy} onClick={() => void runAll(() => performAll((id) => patchNote(id, { isArchived: true }), t("notes.archived")))}>
            <Archive size={13}/>
          </IconButton>
        </Tooltip>
        <Tooltip label={offlineTooltip ?? t("common.move_to_trash")}>
          <IconButton label={t("common.move_to_trash")} size="sm" disabled={busy || offline} className="text-[var(--text-tertiary)] hover:text-[var(--danger)]" onClick={() => void runAll(async () => {
            const ok = await confirm({
                title: t("notes.move_value0_notes_to_trash", { value0: ids.length }),
                description: t(trashDeleteCopy.key, trashDeleteCopy.params),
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
