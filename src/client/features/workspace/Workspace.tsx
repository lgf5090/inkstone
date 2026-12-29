import { OUTLINE_MIN_CONTAINER_PX, SPLIT_MIN_CONTAINER_PX } from '../../lib/layout-breakpoints';
import { WorkspaceOutlineResizer } from './workspace-parts';
import { loadOutlineWidth, OUTLINE_DEFAULT_WIDTH, saveOutlineWidth } from "@/features/preview/outline-width";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { cn } from '../../lib/cn';
import { noteVaultPath } from '../../lib/folders';
import { insertRenderedTemplate, insertText } from "@/editor/commands";
import { countText } from '@shared/markdown-utils';
import { LIMITS } from '@shared/constants';
import type { EditorLayout } from '@shared/types';
import { useBreakpoint, useRelativeTime } from '../../lib/hooks';

import { templaterUserScripts } from "@/features/templater/script-completion";
import { Drawer, Menu, confirm } from '../../components/overlay'
import { Button } from '../../components/primitives'
import { RotateCcw, Trash2 } from 'lucide-react'
import type { ContextMenuHost, EditorContext } from './context-menu/types';
import { DeferredCodeEditor, type EditorSelectionInfo } from "@/editor/CodeEditor";
import { EditorSelectionBar } from './EditorSelectionBar';
import { useLinterDrives } from '../../lib/linter/idle-drive';
import { insertFiles } from "@/editor/paste";
import { optimizeImageFile } from '../../lib/image';
import { exportNoteAsHtml, exportNoteAsMarkdown, exportNoteAsPdf } from '../../lib/export-note';
import { Preview } from "@/features/preview/Preview";
import { LockedNoteView } from "@/features/notes/LockedNoteView";

import { uploadNoteAttachment } from "@/features/notes/note-attachments";
import { saveUnlockedNoteEdit, updateUnlockedNoteDraft, useNoteLocks } from '../../store/note-locks';
import { Outline } from "@/features/preview/Outline";
import { FloatingOutline } from "@/features/preview/FloatingOutline";
import { revealPreviewTarget } from "@/features/preview/markdown-tabs";
import { SplitResizer } from "@/features/shell/Resizer";
import { EditorToolbar } from './EditorToolbar';
import { BacklinksPanel } from './BacklinksPanel';
import { CanvasPanel } from "@/features/chat/CanvasPanel";
import { QuickAskPanel } from "@/features/chat/QuickAskPanel";
import { openQuickAskFromLocation, useQuickAsk } from "@/features/chat/quick-ask-store";
import { useAssistant } from "@/features/chat/assistant-store";
import type { Heading } from '../../lib/markdown/renderer';
import { useUi, type WorkspacePane } from '../../store/ui';
import { useSession } from '../../store/session';
import { createContextualNote, useNotes } from '../../store/notes';
import { useActiveNote } from '../../store/notes-selectors';
import { adoptedFrontMatterTitle, syncTitleIntoFrontMatter } from '../../store/new-note';
import { useSyncScroll } from './sync-scroll';
import { captureReadingPosition, readReadingPosition, readingPositionKey, restoreReadingPosition, writeReadingPosition } from './reading-position';
import { getLocale, t, useLocale } from "../../lib/i18n";
import { preferredScrollBehavior } from '../../lib/motion';
import { standaloneNoteKind, WorkspaceStandaloneNote } from './workspace-standalone-note';
import { exportWorkspaceNote, folderChainFor, outlineActiveSlug } from './workspace-helpers';
import { buildWorkspaceMenus } from './workspace-menus';
import { NoNoteSelected, WorkspaceEditorMenu, WorkspaceLoadingNote, WorkspaceNoteHeader, WorkspaceStatusBar } from './workspace-parts';
const LocalGraphPanel = lazy(() => import("@/features/graph/LocalGraphPanel").then((m) => ({ default: m.LocalGraphPanel })));
const SPLIT_HANDLE_WIDTH = 1;
const PREVIEW_BORDER_WIDTH = 1;
/** How long scrolling in a note must settle before its reading position is written. */
const READING_POSITION_SAVE_MS = 180;
/** How many most-recently-edited notes are offered as link targets under the editor. */
const LINK_SUGGESTION_LIMIT = 300;
export function Workspace({ onMobileBack, pane = 'active', grouped = false, }: {
    onMobileBack?: () => void;
    pane?: WorkspacePane | 'active';
    grouped?: boolean;
} = {}) {
    const { note: storedNote, content: storedContent, loaded: storedLoaded } = useActiveNote(pane);
    const unlockedNote = useNoteLocks((s) => storedNote?.isEncrypted && storedNote.id ? s.unlocked[storedNote.id] ?? null : null);
    const encryptedDraft = useNoteLocks((s) => storedNote?.isEncrypted && storedNote.id ? s.drafts[storedNote.id] ?? null : null);
    const encryptedEditing = Boolean(storedNote?.isEncrypted && unlockedNote);
    const note = useMemo(() => {
        if (!storedNote || !unlockedNote) return storedNote;
        const visible = encryptedDraft ?? unlockedNote;
        const counts = countText(visible.content);
        return { ...storedNote, title: visible.title, excerpt: visible.content.slice(0, 160), wordCount: counts.words, charCount: counts.chars };
    }, [storedNote, unlockedNote, encryptedDraft]);
    const content = encryptedEditing ? encryptedDraft?.content ?? unlockedNote!.content : storedContent;
    const inTrash = Boolean(note?.deletedAt);
    const loaded = storedLoaded;
    const loadError = useNotes((s) => note ? s.noteLoadErrors[note.id] : undefined);
    const editorSettings = useSession((s) => s.settings.editor);
    const previewSettings = useSession((s) => s.settings.preview);
    const templaterSettings = useSession((s) => s.settings.templater);
    const userId = useSession((s) => s.user?.id);
    const updateSettings = useSession((s) => s.updateSettings);
    const editStoredContent = useNotes((s) => s.editContent);
    const editStoredTitle = useNotes((s) => s.editTitle);
    const restoreStoredNote = useNotes((s) => s.restoreNote);
    const purgeStoredNote = useNotes((s) => s.purgeNote);
    const editDraft = updateUnlockedNoteDraft;
    const patchNote = useNotes((s) => s.patchNote);
    const tags = useNotes((s) => s.tags);
    const folders = useNotes((s) => s.folders);
    const toast = useUi((s) => s.toast);
    const setLightbox = useUi((s) => s.setLightbox);
    const locale = useLocale();
    const openPanel = useUi((s) => s.openPanel);
    const outlineOpen = useUi((s) => s.outlineOpen);
    const backlinksOpen = useUi((s) => s.backlinksOpen);
    const toggleOutline = useUi((s) => s.toggleOutline);
    const toggleBacklinks = useUi((s) => s.toggleBacklinks);
    const localGraphOpen = useUi((s) => s.localGraphOpen);
    const toggleLocalGraph = useUi((s) => s.toggleLocalGraph);
    const assistantDockOpen = useUi((s) => s.assistantDockOpen);
    const toggleAssistantDock = useUi((s) => s.toggleAssistantDock);
    // A canvas draft opened in the chat stays available here, so the reader can work on the draft the
    // conversation produced against the note it is going into — the two are the same document.
    const canvasOpen = useAssistant((s) => s.canvasOpen);
    const assistantSettings = useAssistant((s) => s.settings);
    const splitRatio = useUi((s) => s.splitRatio);
    const setLayout = useUi((s) => s.setLayout);
    const activeWorkspacePane = useUi((s) => s.activeWorkspacePane);
    const workspacePaneLayouts = useUi((s) => s.workspacePaneLayouts);
    const setWorkspacePaneLayout = useUi((s) => s.setWorkspacePaneLayout);
    const activateWorkspacePane = useUi((s) => s.activateWorkspacePane);
    const closeSecondaryNote = useUi((s) => s.closeSecondaryNote);
    const breakpoint = useBreakpoint();
    const containerRef = useRef<HTMLDivElement>(null);
    const previewScrollerRef = useRef<HTMLDivElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const titleInputRef = useRef<HTMLInputElement>(null);
    const contentRef = useRef(content);
    contentRef.current = content;
    const moreButtonRef = useRef<HTMLButtonElement>(null);
    const exportMenuRef = useRef<HTMLButtonElement>(null);
    const [view, setView] = useState<EditorView | null>(null);
    const noteEdited = useLinterDrives(note?.isEncrypted ? null : note?.id ?? null, view);
    const editContent = useCallback((id: string, next: string) => {
        if (inTrash) return;
        if (encryptedEditing && id === note?.id) {
            const title = adoptedFrontMatterTitle(contentRef.current, next) ?? undefined;
            editDraft(id, { content: next, ...(title !== undefined ? { title } : {}) });
        } else editStoredContent(id, next);
    }, [encryptedEditing, inTrash, note?.id, editDraft, editStoredContent]);
    const editTitle = useCallback((id: string, next: string) => {
        if (inTrash) return;
        if (encryptedEditing && id === note?.id) {
            const title = next.slice(0, LIMITS.titleMaxLength);
            const nextContent = syncTitleIntoFrontMatter(contentRef.current, title) ?? contentRef.current;
            editDraft(id, { title, content: nextContent });
        } else editStoredTitle(id, next);
    }, [encryptedEditing, inTrash, note?.id, editDraft, editStoredTitle]);
    useEffect(() => {
        setEncryptedSaveState('idle');
    }, [note?.id, encryptedEditing]);
    useEffect(() => {
        openQuickAskFromLocation();
    }, []);
    useEffect(() => {
        if (!encryptedEditing || !encryptedDraft || !note?.id || inTrash) return;
        const noteId = note.id;
        const edit = { title: encryptedDraft.title, content: encryptedDraft.content };
        const isCurrent = () => {
            if (!workspaceMountedRef.current || activeNoteIdRef.current !== noteId) return false;
            const pending = useNoteLocks.getState().drafts[noteId];
            return !pending || (pending.title === edit.title && pending.content === edit.content);
        };
        const timer = window.setTimeout(() => {
            setEncryptedSaveState('saving');
            void saveUnlockedNoteEdit(noteId, edit).then((result) => {
                if (!isCurrent()) return;
                if (result === 'conflict') {
                    setEncryptedSaveState('conflict');
                    toast({ title: t('notelock.save_conflict'), tone: 'warning' });
                    return;
                }
                setEncryptedSaveState('saved');
            }).catch((error: unknown) => {
                if (!isCurrent()) return;
                setEncryptedSaveState('failed');
                toast({
                    title: t('notelock.save_failed'),
                    description: error instanceof Error ? error.message : String(error),
                    tone: 'danger',
                });
            });
        }, Math.max(100, editorSettings.autoSaveDelay));
        return () => { window.clearTimeout(timer) };
    }, [encryptedEditing, encryptedDraft, inTrash, note?.id, editorSettings.autoSaveDelay, toast]);
    const readingKey = userId && note ? readingPositionKey(userId, note.id) : null;
    const pendingReadingRef = useRef<{ key: string; position: ReturnType<typeof captureReadingPosition> } | null>(null);
    const readingTimerRef = useRef<number | undefined>(undefined);
    const editorScrollCleanupRef = useRef<(() => void) | null>(null);
    const flushReadingPosition = useCallback(() => {
        window.clearTimeout(readingTimerRef.current);
        const pending = pendingReadingRef.current;
        pendingReadingRef.current = null;
        if (pending) writeReadingPosition(pending.key, pending.position);
    }, []);
    const saveReadingPosition = useCallback((scroller: HTMLElement, key: string | null) => {
        if (!key || !scroller.clientHeight) return;
        pendingReadingRef.current = { key, position: captureReadingPosition(scroller) };
        window.clearTimeout(readingTimerRef.current);
        readingTimerRef.current = window.setTimeout(flushReadingPosition, READING_POSITION_SAVE_MS);
    }, [flushReadingPosition]);
    const restoreReading = useCallback((scroller: HTMLElement, key: string | null) => {
        if (!key) return;
        const pending = pendingReadingRef.current;
        const position = pending?.key === key ? pending.position : readReadingPosition(key);
        if (position) restoreReadingPosition(scroller, position);
    }, []);
    useEffect(() => {
        window.addEventListener('pagehide', flushReadingPosition);
        return () => {
            window.removeEventListener('pagehide', flushReadingPosition);
            flushReadingPosition();
        };
    }, [readingKey, flushReadingPosition]);
    const onEditorReady = useCallback((next: EditorView | null) => {
        editorScrollCleanupRef.current?.();
        editorScrollCleanupRef.current = null;
        setView(next);
        if (!next) return;
        const scroller = next.scrollDOM;
        const position = readingKey
            ? pendingReadingRef.current?.key === readingKey
                ? pendingReadingRef.current.position
                : readReadingPosition(readingKey)
            : null;
        let frame = window.requestAnimationFrame(() => {
            frame = window.requestAnimationFrame(() => {
                if (position) restoreReadingPosition(scroller, position);
            });
        });
        const onScroll = () => saveReadingPosition(scroller, readingKey);
        scroller.addEventListener('scroll', onScroll, { passive: true });
        editorScrollCleanupRef.current = () => {
            window.cancelAnimationFrame(frame);
            scroller.removeEventListener('scroll', onScroll);
        };
    }, [readingKey, saveReadingPosition]);
    const [headings, setHeadings] = useState<Heading[]>([]);
    const [moreMenuOpen, setMoreMenuOpen] = useState(false);
    const [trashBusy, setTrashBusy] = useState(false);
    const [exportMenuOpen, setExportMenuOpen] = useState(false);
    const [mobileOutlineOpen, setMobileOutlineOpen] = useState(false);
    const [outlineWidth, setOutlineWidth] = useState(loadOutlineWidth);
    useEffect(() => {
        const timer = window.setTimeout(() => saveOutlineWidth(outlineWidth), 200);
        return () => window.clearTimeout(timer);
    }, [outlineWidth]);
    const [containerWidth, setContainerWidth] = useState(0);
    const [outlineHovered, setOutlineHovered] = useState(false);
    const [cursorLine, setCursorLine] = useState<number | null>(null);
    const [editorMenu, setEditorMenu] = useState<{ x: number; y: number; editor: EditorContext } | null>(null);
    const [editorSelection, setEditorSelection] = useState<EditorSelectionInfo | null>(null);
    const [encryptedSaveState, setEncryptedSaveState] = useState<'idle' | 'saving' | 'saved' | 'conflict' | 'failed'>('idle');
    const workspaceMountedRef = useRef(true);
    const activeNoteIdRef = useRef(note?.id);
    activeNoteIdRef.current = note?.id;
    useEffect(() => {
        workspaceMountedRef.current = true;
        return () => { workspaceMountedRef.current = false };
    }, []);
    const pendingFileKind = useRef<'image' | 'file'>('image');
    const isMobile = breakpoint === 'mobile';
    const paneActive = !grouped || pane === 'active' || activeWorkspacePane === pane;
    const mobilePane = useUi((s) => s.mobilePane);
    const requestedLayout = isMobile ? (mobilePane === 'preview' ? 'preview' : 'live') : grouped && pane !== 'active'
            ? workspacePaneLayouts[pane]
            : previewSettings.layout;
    const layout = requestedLayout === 'split' && !isMobile && containerWidth > 0 && containerWidth < SPLIT_MIN_CONTAINER_PX
        ? 'live'
        : requestedLayout;
    const showEditor = layout !== 'preview';
    const livePreviewEnabled = editorSettings.livePreview;
    const showPreview = layout !== 'live';
    const showSplit = layout === 'split';
    const outlineMode = previewSettings.outlineMode;
    const outlineDefaultLevel = previewSettings.outlineDefaultLevel;
    const outlineShowProgress = previewSettings.outlineShowProgress;
    const outlineKeepSearch = previewSettings.outlineKeepSearch;
    const outlineDragEdits = previewSettings.outlineDragEdits;
    const outlineAutoExpand = previewSettings.outlineAutoExpand;
    const outlineTooltipSide = previewSettings.outlineTooltipSide;
    const outlineTruncateLength = previewSettings.outlineTruncateLength;
    const outlineMarkdownLabels = previewSettings.outlineMarkdownLabels;
    const outlineShowReadingTime = previewSettings.outlineShowReadingTime;
    const outlineReadingSpeed = previewSettings.outlineReadingSpeed;
    const outlineHoverPeek = previewSettings.outlineHoverPeek;
    const outlineTextDirection = previewSettings.outlineTextDirection;
    const outlineLocateByCursor = previewSettings.outlineLocateByCursor;
    const outlineIsFloating = outlineMode === 'floating-always' || outlineMode === 'floating-hover' || outlineMode === 'floating-circle';
    const outlineDocked = !isMobile && outlineOpen && paneActive && !outlineIsFloating && containerWidth >= OUTLINE_MIN_CONTAINER_PX;
    const outlineDrawerOpen = !isMobile && outlineOpen && paneActive && !outlineIsFloating
        && containerWidth > 0 && containerWidth < OUTLINE_MIN_CONTAINER_PX;
    const outlineFloatingVisible = !isMobile && outlineOpen && paneActive && outlineIsFloating
        && (outlineMode === 'floating-always' || outlineMode === 'floating-circle' || outlineHovered);
    const outlineVisible = outlineDocked;
    const outlineShown = outlineDocked || outlineDrawerOpen || outlineFloatingVisible;
    const handleToggleOutline = () => {
        if (isMobile) {
            setMobileOutlineOpen((open) => !open);
            return;
        }
        const opening = !outlineOpen;
        toggleOutline();
        if (opening && paneActive && !outlineIsFloating && containerWidth > 0 && containerWidth < OUTLINE_MIN_CONTAINER_PX)
            toast({ title: t('outline.drawer_fallback'), tone: 'default' });
    };
    const defaultOutlineWidth = outlineVisible ? outlineWidth : 0;
    const defaultContentWidth = Math.max(0, containerWidth - SPLIT_HANDLE_WIDTH - PREVIEW_BORDER_WIDTH - defaultOutlineWidth);
    const defaultEditorWidth = defaultContentWidth / 2;
    const defaultPreviewWidth = PREVIEW_BORDER_WIDTH + defaultOutlineWidth + defaultEditorWidth;
    const effectiveSplitRatio = splitRatio ?? (containerWidth > 0 ? defaultEditorWidth / containerWidth : 0.5);
    const tagColors = useMemo(() => new Map(tags.map((tag) => [tag.name, tag.color])), [tags]);
    const editorWidth = splitRatio === null
        ? containerWidth > 0
            ? `${defaultEditorWidth}px`
            : `calc((100% - ${SPLIT_HANDLE_WIDTH + PREVIEW_BORDER_WIDTH + defaultOutlineWidth}px) / 2)`
        : `${splitRatio * 100}%`;
    const previewWidth = splitRatio === null
        ? containerWidth > 0
            ? `${defaultPreviewWidth}px`
            : `calc((100% + ${PREVIEW_BORDER_WIDTH + defaultOutlineWidth - SPLIT_HANDLE_WIDTH}px) / 2)`
        : `${(1 - splitRatio) * 100}%`;
    const updatedTime = useRelativeTime(note?.updatedAt ?? 0, Boolean(note));
    useLayoutEffect(() => {
        setHeadings([]);
        setMobileOutlineOpen(false);
    }, [note?.id, showPreview, livePreviewEnabled]);
    useLayoutEffect(() => {
        const container = containerRef.current;
        if (!container)
            return;
        const measure = () => {
            const next = container.getBoundingClientRect().width;
            setContainerWidth((current) => Math.abs(current - next) < 0.5 ? current : next);
        };
        measure();
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', measure);
            return () => window.removeEventListener('resize', measure);
        }
        const observer = new ResizeObserver(measure);
        observer.observe(container);
        return () => observer.disconnect();
    }, [loaded, note?.id]);
    const setEditorLayout = useCallback((next: EditorLayout) => {
        if (grouped && pane !== 'active') {
            setWorkspacePaneLayout(pane, next);
            return;
        }
        void updateSettings({ preview: { layout: next } });
    }, [grouped, pane, setWorkspacePaneLayout, updateSettings]);
    const sources = useMemo(() => ({
        notes: () => {
            const state = useNotes.getState();
            const folders = state.folders ?? [];
            return Object.values(state.notes ?? {})
                .filter((n) => !n.deletedAt && n.id !== note?.id)
                .sort((a, b) => b.updatedAt - a.updatedAt)
                .slice(0, LINK_SUGGESTION_LIMIT)
                .map((n) => ({ id: n.id, title: n.title, excerpt: n.excerpt, path: noteVaultPath(folders, n) }));
        },
        tags: () => useNotes.getState().tags.map((t) => ({ name: t.name, count: t.count })),
        current: () => {
            if (!note) return null;
            const folders = useNotes.getState().folders ?? [];
            return { title: note.title, path: noteVaultPath(folders, note) };
        },
    }), [note]);
    const handlers = useMemo(() => ({
        uploadFile: async (file: File) => {
            try {
                if (!note?.id) throw new Error(t('workspace.upload_failed'));
                const optimized = await optimizeImageFile(file);
                const uploaded = await uploadNoteAttachment(optimized, note.id, Boolean(note.isEncrypted));
                return {
                    url: uploaded.url,
                    filename: uploaded.filename,
                    isImage: uploaded.mime.startsWith('image/'),
                };
            }
            catch (err) {
                toast({
                    title: t("workspace.upload_failed"),
                    description: err instanceof Error ? err.message : String(err),
                    tone: 'danger',
                });
                return null;
            }
        },
        replaceDetachedUpload: (placeholder: string, replacement: string) => {
            const noteId = note?.id;
            if (!noteId)
                return;
            const source = contentRef.current;
            const at = source?.indexOf(placeholder) ?? -1;
            if (source === undefined || at < 0)
                return;
            editContent(noteId, `${source.slice(0, at)}${replacement}${source.slice(at + placeholder.length)}`);
        },
    }), [note?.id, note?.isEncrypted, toast, editContent]);
    const onChange = useCallback((next: string) => {
        if (!note || note.deletedAt)
            return;
        editContent(note.id, next);
        noteEdited();
    }, [note, editContent, noteEdited]);
    // A jump has to leave the pane visible: in reading mode the editor is hidden, and moving a cursor
    // nobody can see would read as the menu having done nothing at all.
    const jumpToLine = useCallback((line: number) => {
        if (!view)
            return;
        const target = Math.max(1, Math.min(view.state.doc.lines, line + 1));
        const from = view.state.doc.line(target).from;
        view.dispatch({ selection: { anchor: from, head: from }, scrollIntoView: true });
        view.focus();
    }, [view]);
    const openInSecondary = useCallback((id: string) => {
        useUi.getState().setWorkspaceNote('secondary', id, true);
    }, []);
    const pickWithFileInput = useCallback((kind: 'image' | 'file') => {
        pendingFileKind.current = kind;
        fileInputRef.current?.click();
    }, []);
    // The context menu is handed to `Preview`, which is memoised, so its host object has to keep its
    // identity across the re-renders the cursor causes. These two read the note through a ref rather
    // than closing over it, which is what lets the callbacks be stable.
    const exportTarget = useRef<{ id: string; title: string; content: string } | null>(null);
    const exportNoteStable = useCallback(async (format: 'md' | 'html' | 'pdf') => {
        const target = exportTarget.current;
        if (!target)
            return;
        if (format === 'md') {
            exportNoteAsMarkdown(target);
            return;
        }
        try {
            if (format === 'html')
                await exportNoteAsHtml(target, getLocale(), useNotes.getState().notes[target.id]?.isEncrypted ? target.id : undefined);
            else
                await exportNoteAsPdf(target, getLocale(), useNotes.getState().notes[target.id]?.isEncrypted ? target.id : undefined);
        }
        catch (err) {
            useUi.getState().toast({
                title: t("workspace.export_failed"),
                description: err instanceof Error ? err.message : String(err),
                tone: 'danger',
            });
        }
    }, []);
    const presentStable = useCallback(() => {
        const target = exportTarget.current;
        if (target)
            void import("@/features/presentation/index").then((module) => module.startPresentationFromNote(target.id));
    }, []);
    const runEditorCommand = useCallback((command: (target: EditorView) => boolean) => {
        if (!view)
            return;
        command(view);
        view.focus();
    }, [view]);
    exportTarget.current = note ? { id: note.id, title: note.title, content } : null;
    const contextMenu = useMemo<ContextMenuHost>(() => ({
        onJumpToLine: jumpToLine,
        onSwitchLayout: setEditorLayout,
        layout,
        onExport: (format) => void exportNoteStable(format),
        onPresent: presentStable,
        onOpenInSecondary: openInSecondary,
        onPickImage: () => pickWithFileInput('image'),
        onPickFile: () => pickWithFileInput('file'),
        showToolbar: previewSettings.contextMenuToolbar,
        searchable: previewSettings.contextMenuSearch,
    }), [
        jumpToLine, setEditorLayout, layout, exportNoteStable, presentStable, openInSecondary,
        pickWithFileInput, previewSettings.contextMenuToolbar, previewSettings.contextMenuSearch,
    ]);
    const templateInsert = useUi((state) => state.templateInsert);
    const clearTemplateInsert = useUi((state) => state.clearTemplateInsert);
    useEffect(() => {
        if (!templateInsert || !view || templateInsert.noteId !== note?.id)
            return;
        insertRenderedTemplate(templateInsert.content, templateInsert.cursor)(view);
        view.focus();
        clearTemplateInsert();
    }, [templateInsert, view, note?.id, clearTemplateInsert]);
    const noteInsert = useUi((state) => state.noteInsert);
    const clearNoteInsert = useUi((state) => state.clearNoteInsert);
    useEffect(() => {
        if (!noteInsert || !view || noteInsert.noteId !== note?.id)
            return;
        insertText(noteInsert.text)(view);
        view.focus();
        clearNoteInsert();
    }, [noteInsert, view, note?.id, clearNoteInsert]);
    const invalidateSyncAnchors = useSyncScroll(view, previewScrollerRef, previewSettings.syncScroll && showSplit);
    const outlineCursorActive = useMemo(
        () => outlineLocateByCursor && showEditor ? outlineActiveSlug(headings, cursorLine) : null,
        [outlineLocateByCursor, showEditor, cursorLine, headings],
    );

    const jumpToHeading = useCallback((heading: Heading) => {
        if (view && showEditor) {
            const line = Math.min(view.state.doc.lines, heading.line + 1);
            const pos = view.state.doc.line(line).from;
            view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
            view.focus();
        }
        const target = previewScrollerRef.current?.querySelector<HTMLElement>(`#${CSS.escape(heading.slug)}`);
        revealPreviewTarget(target);
        target?.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'start', inline: 'nearest' });
    }, [view, showEditor]);
    useEffect(() => {
        if (!note || !paneActive || !showEditor)
            return;
        const frame = window.requestAnimationFrame(() => {
            if (!isMobile && document.activeElement?.closest('[data-note-list]'))
                return;
            if (!note.title)
                titleInputRef.current?.focus();
            else if (!isMobile)
                view?.focus();
        });
        return () => window.cancelAnimationFrame(frame);
    }, [note?.id, paneActive, view, showEditor, isMobile]);
    if (!note)
        return <NoNoteSelected onCreate={() => void createContextualNote()}/>;
    if (!loaded) {
        return <WorkspaceLoadingNote note={note} loadError={loadError} isMobile={isMobile} grouped={grouped} pane={pane} paneActive={paneActive} onMobileBack={onMobileBack} closeSecondaryNote={closeSecondaryNote}/>;
    }
    // The status bar used to show the whole path behind one button, which truncates somewhere in the
    // middle of a deep tree and gives no way back to a parent. Each ancestor is its own stop instead.
    const noteFolderChain = folderChainFor(note.folderId, folders);
    // A fully locked note never reaches the editor or preview. Once unlocked, the same surfaces below
    // receive only the session draft/plaintext; notes.contents continues to hold ciphertext.
    if (note.isEncrypted && !unlockedNote) {
        return <LockedNoteView note={note} onMobileBack={onMobileBack}/>;
    }
    const exportNote = (format: 'md' | 'html' | 'pdf') => {
        setExportMenuOpen(false);
        if (note)
            void exportWorkspaceNote({ format, note, content, locale, toast });
    };
    const restoreFromTrash = async () => {
        if (trashBusy) return;
        setTrashBusy(true);
        try {
            await restoreStoredNote(note.id);
        } finally {
            setTrashBusy(false);
        }
    };
    const purgeFromTrash = async () => {
        if (trashBusy) return;
        setTrashBusy(true);
        try {
            const ok = await confirm({
                title: t("notes.permanently_delete_this_note"),
                description: t("notes.this_operation_cannot_be_undone"),
                confirmLabel: t("notes.delete_permanently"),
                tone: 'danger',
            });
            if (ok)
                await purgeStoredNote(note.id);
        } finally {
            setTrashBusy(false);
        }
    };
    // Not a `useCallback`: this sits below the "no note selected" early return above, so a hook here
    // would be called on some renders and skipped on others, and React aborts the tree over that.
    // The row lists below are rebuilt every render anyway, so a stable identity bought nothing here.
    // The show lives in its own chunk, so this call is the first thing that asks for the deck splitter.
    const startPresentation = () => {
        void import("@/features/presentation/index").then((module) => module.startPresentationFromNote(note.id));
    };
    const { exportMenuItems, mobileItems, groupedItems } = buildWorkspaceMenus({
        note, layout, paneActive, isMobile, unlocked: Boolean(unlockedNote), backlinksOpen, outlineOpen, localGraphOpen,
        onExport: (format) => void exportNote(format),
        onStartPresentation: startPresentation,
        onToggleStar: () => void patchNote(note.id, { isStarred: !note.isStarred }),
        onOpenPanel: openPanel,
        onToggleBacklinks: toggleBacklinks,
        onToggleLocalGraph: toggleLocalGraph,
        onToggleOutline: toggleOutline,
        onSetEditorLayout: setEditorLayout,
    });
    const activatePane = () => {
        if (grouped && pane !== 'active' && !paneActive)
            activateWorkspacePane(pane);
    };
    const standaloneKind = standaloneNoteKind(note.title);
    if (standaloneKind) {
        return (
            <WorkspaceStandaloneNote
                kind={standaloneKind}
                note={note}
                content={content}
                onChange={(next) => editContent(note.id, next)}
                onTitleChange={(nextTitle) => editTitle(note.id, nextTitle)}
                onMobileBack={onMobileBack}
                pane={pane}
                grouped={grouped}
            />
        );
    }
    const outlineResizer = <WorkspaceOutlineResizer label={t('workspace.resize_outline')} value={outlineWidth} onChange={setOutlineWidth} onReset={() => setOutlineWidth(OUTLINE_DEFAULT_WIDTH)}/>;
    const outlineCommon = {
        width: outlineWidth,
        headings, onSelect: jumpToHeading, noteId: note.id, defaultLevel: outlineDefaultLevel, showProgress: outlineShowProgress,
        keepSearch: outlineKeepSearch, activeOverride: outlineCursorActive, content, onContentChange: onChange,
        dragEdits: outlineDragEdits, autoExpand: outlineAutoExpand, tooltipSide: outlineTooltipSide, truncateLength: outlineTruncateLength,
        markdownLabels: outlineMarkdownLabels, showReadingTime: outlineShowReadingTime, readingSpeed: outlineReadingSpeed,
        wordCount: note.wordCount, hoverPeek: outlineHoverPeek, textDirection: outlineTextDirection,
    };
    return (<div
        role={grouped ? 'region' : undefined}
        aria-label={grouped ? (pane === 'secondary' ? t("workspace.right_note_pane") : t("workspace.left_note_pane")) : undefined}
        data-workspace-pane={grouped ? pane : undefined}
        onPointerDownCapture={activatePane}
        onFocusCapture={activatePane}
        className={cn('flex h-full min-h-0 flex-col bg-[var(--bg-editor)]', grouped && paneActive && 'shadow-[inset_0_2px_0_var(--accent)]')}>
      <WorkspaceNoteHeader
        note={note} grouped={grouped} pane={pane} paneActive={paneActive} isMobile={isMobile}
        onMobileBack={onMobileBack} closeSecondaryNote={closeSecondaryNote}
        titleInputRef={titleInputRef} editTitle={editTitle} editorView={view} updatedTime={updatedTime} layout={layout}
        livePreviewEnabled={livePreviewEnabled} updateSettings={updateSettings} moreButtonRef={moreButtonRef}
        setMoreMenuOpen={setMoreMenuOpen} setEditorLayout={setEditorLayout}
        encryptedSaveState={encryptedSaveState} encryptedDraft={encryptedDraft} startPresentation={startPresentation}
        toggleStar={() => void patchNote(note.id, { isStarred: !note.isStarred })}
        backlinksOpen={backlinksOpen} toggleBacklinks={toggleBacklinks} localGraphOpen={localGraphOpen} toggleLocalGraph={toggleLocalGraph}
        assistantDockOpen={assistantDockOpen} toggleAssistantDock={toggleAssistantDock}
        openPanel={openPanel} exportMenuRef={exportMenuRef} exportMenuOpen={exportMenuOpen}
        setExportMenuOpen={setExportMenuOpen} exportMenuItems={exportMenuItems}
        mobileOutlineOpen={mobileOutlineOpen} setMobileOutlineOpen={setMobileOutlineOpen} outlineShown={outlineShown} toggleOutline={handleToggleOutline}
      />

      {inTrash && (<div role="status" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--warning-soft)] px-3 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
        <Trash2 size={13} className="shrink-0 text-[var(--warning)]"/>
        <span className="min-w-0 flex-1">{t("notes.trash_read_only_banner")}</span>
        <Button size="sm" variant="primary" icon={<RotateCcw size={12}/>} disabled={trashBusy} onClick={() => void restoreFromTrash()}>{t("common.restore")}</Button>
        <Button size="sm" variant="ghost" icon={<Trash2 size={12}/>} disabled={trashBusy} onClick={() => void purgeFromTrash()}>{t("notes.delete_permanently")}</Button>
      </div>)}

      {editorSettings.showToolbar && showEditor && !inTrash && (<EditorToolbar runCommand={runEditorCommand} mobile={isMobile} showEmoji={editorSettings.emojiToolbarButton} onPickImage={() => pickWithFileInput('image')}/>)}

      <div ref={containerRef} className={cn("relative flex min-h-0 flex-1", isMobile && "flex-col")} data-editor-layout={layout} onMouseEnter={() => outlineMode === 'floating-hover' && setOutlineHovered(true)} onMouseLeave={() => outlineMode === 'floating-hover' && setOutlineHovered(false)}>
        <div hidden={!showEditor} inert={!showEditor} className="min-h-0 min-w-0" style={{ width: showSplit && !isMobile ? editorWidth : outlineVisible ? `calc(100% - ${outlineWidth}px)` : '100%', flex: isMobile ? 1 : undefined }}>
            <DeferredCodeEditor
              key={note.id} visible={showEditor} value={content} noteId={note.id} noteTitle={note.title} readOnly={inTrash}
              live={showEditor && layout === 'live' && livePreviewEnabled && !inTrash}
              onHeadings={setHeadings} onChange={onChange} settings={editorSettings} sources={sources} handlers={handlers}
              onReady={onEditorReady} onCursorLine={setCursorLine} onSelectionChange={setEditorSelection}
              templaterHighlight={isMobile ? templaterSettings.syntaxHighlightingMobile : templaterSettings.syntaxHighlighting}
              templaterIntellisenseRender={templaterSettings.intellisenseRender} templaterUserScripts={templaterUserScripts}
              tabCompletion={assistantSettings ? { enabled: assistantSettings.tabCompletionEnabled, modelId: assistantSettings.tabCompletionModelId, constraint: assistantSettings.tabCompletionConstraint } : undefined}
              quickAskTrigger={inTrash ? undefined : (assistantSettings?.quickAskEnabled === false ? undefined : (assistantSettings?.quickAskTrigger ?? '@'))}
              onQuickAskTrigger={({ from, to, whole, rect }) => useQuickAsk.getState().openPanel({ noteId: note.id, noteTitle: note.title, selection: '', whole, from, to }, { top: rect.top + 20, left: rect.left })}
              onRequestContextMenu={inTrash ? undefined : (previewSettings.contextMenu ? setEditorMenu : undefined)}
            />
          </div>

        {showSplit && !isMobile && (<SplitResizer label={t("workspace.resize_editor_and_preview_panes")} containerRef={containerRef} ratio={effectiveSplitRatio} onChange={(splitRatio) => setLayout({ splitRatio })} onReset={() => setLayout({ splitRatio: null })}/>)}

        {showPreview && (<div
            className={cn('relative flex min-h-0 min-w-0 overflow-hidden border-l border-[var(--border-subtle)] bg-[var(--bg-editor)]', isMobile && layout === 'split' && 'flex-1 border-l-0 border-t', layout === 'preview' && 'flex-1 border-l-0')}
            style={{ width: layout === 'split' && !isMobile ? previewWidth : '100%' }}>
            <Preview
              key={note.id} content={content} noteId={note.id} noteTitle={note.title} encryptedAttachments={Boolean(note.isEncrypted)}
              readOnly={inTrash} forceReadOnlyProperties={inTrash}
              onHeadings={setHeadings} scrollerRef={previewScrollerRef} onRendered={invalidateSyncAnchors}
              onInitialRender={(scroller) => restoreReading(scroller, readingKey)}
              onScroll={(scroller) => saveReadingPosition(scroller, readingKey)}
              className="min-w-0 flex-1" contextMenu={previewSettings.contextMenu ? contextMenu : undefined}/>
            {outlineVisible && <>{outlineResizer}<Outline {...outlineCommon} scrollerRef={previewScrollerRef}/></>}
          </div>)}
        {!showPreview && outlineVisible && <>{outlineResizer}<Outline {...outlineCommon}/></>}
        {outlineFloatingVisible && (<FloatingOutline {...outlineCommon} scrollerRef={previewScrollerRef} collapsible={outlineMode === 'floating-circle'} containerRef={containerRef}/>)}
        {canvasOpen && paneActive && !note.isEncrypted && <CanvasPanel/>}
      </div>

      {backlinksOpen && paneActive && !note.isEncrypted && <BacklinksPanel noteId={note.id}/>}
      {localGraphOpen && paneActive && !note.isEncrypted && (<Suspense fallback={null}>
          <LocalGraphPanel noteId={note.id} onClose={toggleLocalGraph} onOpenFullGraph={() => openPanel('graph')}/>
        </Suspense>)}

      <Menu anchor={moreButtonRef} open={moreMenuOpen} onClose={() => setMoreMenuOpen(false)} items={grouped ? groupedItems : mobileItems} align="end" width={220}/>
      {paneActive && editorSelection && !editorMenu && !inTrash && (
        <EditorSelectionBar selection={editorSelection} onDone={() => setEditorSelection(null)}/>
      )}
      <QuickAskPanel/>
      {(isMobile || outlineDrawerOpen) && (<Drawer open={isMobile ? mobileOutlineOpen : outlineDrawerOpen} onClose={() => isMobile ? setMobileOutlineOpen(false) : toggleOutline()} side="right" width={320} title={t("common.outline")}>
          <Outline headings={headings} scrollerRef={previewScrollerRef} noteId={note.id} defaultLevel={outlineDefaultLevel} showProgress={outlineShowProgress} keepSearch={outlineKeepSearch} className="max-h-none w-full self-stretch py-3" onSelect={(heading) => {
                jumpToHeading(heading);
                if (isMobile)
                    setMobileOutlineOpen(false);
                else
                    toggleOutline();
            }}/>
        </Drawer>)}

      <WorkspaceStatusBar note={note} folderChain={noteFolderChain} folders={folders} isMobile={isMobile} grouped={grouped} tagColors={tagColors} readingSpeed={outlineReadingSpeed}/>

      <input ref={fileInputRef} type="file" multiple hidden accept={pendingFileKind.current === 'image' ? 'image/*' : undefined} onChange={async (event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = '';
            if (view && files.length)
                await insertFiles(view, files, handlers);
        }}/>
      {editorMenu && (<WorkspaceEditorMenu
        point={editorMenu}
        editor={editorMenu.editor}
        editorView={view}
        content={content}
        noteId={note.id}
        pane={pane}
        paneActive={paneActive}
        onClose={() => setEditorMenu(null)}
        onEditContent={(next) => editContent(note.id, next)}
        toast={toast}
        onLightbox={setLightbox}
        previewScroller={previewScrollerRef.current}
        contextMenu={contextMenu}
      />)}
    </div>);
}
