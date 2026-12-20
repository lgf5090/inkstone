import { APP_SHORTCUTS } from '../../lib/shortcuts';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { ArrowLeft, ChevronRight, Columns2, Download, Eye, FileCode, FileDown, FileText, FolderClosed, Globe, Hash, History, Link as LinkIcon, ListTree, MoreHorizontal, PanelRightClose, Paperclip, Pencil, Plus, Presentation, Share2, Sparkles, Star, Waypoints, X, } from 'lucide-react';
import { cn } from '../../lib/cn';
import { insertRenderedTemplate, insertText } from '../../editor/commands';
import { countText, readingMinutes } from '@shared/markdown-utils';
import { LIMITS } from '@shared/constants';
import type { EditorLayout } from '@shared/types';
import { fullTime } from '../../lib/time';
import { useBreakpoint, useRelativeTime } from '../../lib/hooks';
import { prettyCombo } from '../../lib/hotkeys';
import { isImeComposing } from '../../lib/ime';
import { templaterUserScripts } from '../templater/script-completion';
import { Button, IconButton } from '../../components/primitives';
import { Drawer, Menu, Tooltip, type MenuItem } from '../../components/overlay';
import { EditorContextMenu } from './context-menu/EditorContextMenu';
import type { ContextMenuHost, EditorContext } from './context-menu/types';
import { Segmented } from '../../components/form';
import { EditorSkeleton, Empty } from '../../components/feedback';
import { DeferredCodeEditor, type EditorSelectionInfo } from '../../editor/CodeEditor';
import { EditorSelectionBar } from './EditorSelectionBar';
import { useLinterDrives } from '../../lib/linter/idle-drive';
import { insertFiles } from '../../editor/paste';
import { optimizeImageFile } from '../../lib/image';
import { exportNoteAsHtml, exportNoteAsMarkdown, exportNoteAsPdf } from '../../lib/export-note';
import { Preview } from '../preview/Preview';
import { LockedNoteView } from '../notes/LockedNoteView';
import { noteLockMenuItems } from '../notes/note-lock-menu';
import { offlineGateMenuItem, offlineNoteMenuItems, useOfflineGate } from '../notes/offline-notes';
import { uploadNoteAttachment } from '../notes/note-attachments';
import { saveUnlockedNoteEdit, updateUnlockedNoteDraft, useNoteLocks } from '../../store/note-locks';
import { Outline } from '../preview/Outline';
import { FloatingOutline } from '../preview/FloatingOutline';
import { revealPreviewTarget } from '../preview/markdown-tabs';
import { SplitResizer } from '../shell/Resizer';
import { EditorToolbar } from './EditorToolbar';
import { BacklinksPanel } from './BacklinksPanel';
import { CanvasPanel } from '../chat/CanvasPanel';
import { QuickAskPanel } from '../chat/QuickAskPanel';
import { openQuickAskFromLocation, useQuickAsk } from '../chat/quick-ask-store';
import { useAssistant } from '../chat/assistant-store';
import { SaveIndicator } from '../shell/SaveIndicator';
import type { Heading } from '../../lib/markdown/renderer';
import { useUi, type WorkspacePane } from '../../store/ui';
import { useSession } from '../../store/session';
import { createContextualNote, useActiveNote, useNotes } from '../../store/notes';
import { adoptedFrontMatterTitle, syncTitleIntoFrontMatter } from '../../store/new-note';
import { openFolderView } from '../../lib/folders';
import { useSyncScroll } from './sync-scroll';
import { captureReadingPosition, readReadingPosition, readingPositionKey, restoreReadingPosition, writeReadingPosition } from './reading-position';
import { getLocale, t, useLocale } from "../../lib/i18n";
import { preferredScrollBehavior } from '../../lib/motion';
import { ExcalidrawStandaloneEditor } from '../excalidraw/ExcalidrawStandaloneEditor';
import { MindmapStandaloneEditor } from '../mindmap/MindmapStandaloneEditor';
import { isMindmapDocumentTitle } from '../../lib/markdown/mindmap/document';
import { isInkNoteTitle } from '../../lib/inkpad/document';
const LocalGraphPanel = lazy(() => import('../graph/LocalGraphPanel').then((m) => ({ default: m.LocalGraphPanel })));
const InkNoteEditor = lazy(() => import('../inkpad/InkNoteEditor').then((m) => ({ default: m.InkNoteEditor })));
const SPLIT_HANDLE_WIDTH = 1;
const PREVIEW_BORDER_WIDTH = 1;
const OUTLINE_WIDTH = 168;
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
    const loaded = storedLoaded;
    const loadError = useNotes((s) => note ? s.noteLoadErrors[note.id] : undefined);
    const editorSettings = useSession((s) => s.settings.editor);
    const previewSettings = useSession((s) => s.settings.preview);
    const templaterSettings = useSession((s) => s.settings.templater);
    const userId = useSession((s) => s.user?.id);
    const updateSettings = useSession((s) => s.updateSettings);
    const editStoredContent = useNotes((s) => s.editContent);
    const editStoredTitle = useNotes((s) => s.editTitle);
    const editDraft = updateUnlockedNoteDraft;
    const patchNote = useNotes((s) => s.patchNote);
    const tags = useNotes((s) => s.tags);
    const folders = useNotes((s) => s.folders);
    const toast = useUi((s) => s.toast);
    const { offline, reason: offlineReason } = useOfflineGate();
    const offlineGate = offlineGateMenuItem(offline, offlineReason);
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
        if (encryptedEditing && id === note?.id) {
            const title = adoptedFrontMatterTitle(contentRef.current, next) ?? undefined;
            editDraft(id, { content: next, ...(title !== undefined ? { title } : {}) });
        } else editStoredContent(id, next);
    }, [encryptedEditing, note?.id, editDraft, editStoredContent]);
    const editTitle = useCallback((id: string, next: string) => {
        if (encryptedEditing && id === note?.id) {
            const title = next.slice(0, LIMITS.titleMaxLength);
            const nextContent = syncTitleIntoFrontMatter(contentRef.current, title) ?? contentRef.current;
            editDraft(id, { title, content: nextContent });
        } else editStoredTitle(id, next);
    }, [encryptedEditing, note?.id, editDraft, editStoredTitle]);
    useEffect(() => {
        setEncryptedSaveState('idle');
    }, [note?.id, encryptedEditing]);
    useEffect(() => {
        openQuickAskFromLocation();
    }, []);
    useEffect(() => {
        if (!encryptedEditing || !encryptedDraft || !note?.id) return;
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
    }, [encryptedEditing, encryptedDraft, note?.id, editorSettings.autoSaveDelay, toast]);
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
    const [exportMenuOpen, setExportMenuOpen] = useState(false);
    const [mobileOutlineOpen, setMobileOutlineOpen] = useState(false);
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
    const layout = requestedLayout === 'split' && !isMobile && containerWidth > 0 && containerWidth < 640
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
    const outlineVisible = !isMobile && outlineOpen && paneActive && headings.length > 0 && !outlineIsFloating && containerWidth >= 680;
    const outlineFloatingVisible = !isMobile && outlineOpen && paneActive && headings.length > 0 && outlineIsFloating
        && (outlineMode === 'floating-always' || outlineMode === 'floating-circle' || outlineHovered);
    const defaultOutlineWidth = outlineVisible ? OUTLINE_WIDTH : 0;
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
        notes: () => Object.values(useNotes.getState().notes ?? {})
            .filter((n) => !n.deletedAt && n.id !== note?.id)
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, LINK_SUGGESTION_LIMIT)
            .map((n) => ({ id: n.id, title: n.title, excerpt: n.excerpt })),
        tags: () => useNotes.getState().tags.map((t) => ({ name: t.name, count: t.count })),
    }), [note?.id]);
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
        if (!note)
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
            void import('../presentation').then((module) => module.startPresentationFromNote(target.id));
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
    // Headings arrive in document order, so the cursor's heading is the last one at or above it.
    const outlineCursorActive = useMemo(() => {
        if (!outlineLocateByCursor || !showEditor || cursorLine === null || headings.length === 0) return null;
        let low = 0;
        let high = headings.length - 1;
        let found = -1;
        while (low <= high) {
            const middle = (low + high) >> 1;
            if (headings[middle]!.line <= cursorLine) { found = middle; low = middle + 1; }
            else { high = middle - 1; }
        }
        return found >= 0 ? headings[found]!.slug : headings[0]!.slug;
    }, [outlineLocateByCursor, showEditor, cursorLine, headings]);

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
        return (<div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-editor)]" aria-busy={!loadError}>
        <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--border-subtle)] px-3 py-1">
          {isMobile && onMobileBack && <IconButton label={t("workspace.back_to_notes")} size="sm" onClick={onMobileBack}><ArrowLeft size={16}/></IconButton>}
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-14)] font-semibold">{note.title || t("common.untitled_note")}</span>
          {grouped && pane === 'secondary' && <IconButton label={t("workspace.close_right_note")} size="sm" onClick={closeSecondaryNote}><X size={15}/></IconButton>}
        </header>
        <div role="status" className="flex items-center gap-3 px-5 py-4 text-[length:var(--text-13)] text-[var(--text-secondary)]">
          <span>{loadError || t("workspace.loading_note_content")}</span>
          {loadError && <Button size="sm" variant="secondary" onClick={() => void useNotes.getState().openNote(note.id, pane === 'active' ? undefined : { pane, activate: paneActive })}>{t("common.retry")}</Button>}
        </div>
        {!loadError && <div className="min-h-0 flex-1 overflow-hidden"><EditorSkeleton /></div>}
      </div>);
    }
    // The status bar used to show the whole path behind one button, which truncates somewhere in the
    // middle of a deep tree and gives no way back to a parent. Each ancestor is its own stop instead.
    const noteFolderChain = (() => {
        const chain: typeof folders = [];
        const seen = new Set<string>();
        let cursor = note.folderId;
        while (cursor && !seen.has(cursor)) {
            seen.add(cursor);
            const folder = folders.find((entry) => entry.id === cursor);
            if (!folder)
                break;
            chain.unshift(folder);
            cursor = folder.parentId ?? null;
        }
        return chain;
    })();
    // A fully locked note never reaches the editor or preview. Once unlocked, the same surfaces below
    // receive only the session draft/plaintext; notes.contents continues to hold ciphertext.
    if (note.isEncrypted && !unlockedNote) {
        return <LockedNoteView note={note} onMobileBack={onMobileBack}/>;
    }
    const exportNote = async (format: 'md' | 'html' | 'pdf') => {
        setExportMenuOpen(false);
        if (!note)
            return;
        const payload = { title: note.title, content };
        if (format === 'md') {
            exportNoteAsMarkdown(payload);
            return;
        }
        try {
            if (format === 'html')
                await exportNoteAsHtml(payload, locale, note.isEncrypted ? note.id : undefined);
            else
                await exportNoteAsPdf(payload, locale, note.isEncrypted ? note.id : undefined);
        }
        catch (err) {
            toast({
                title: t("workspace.export_failed"),
                description: err instanceof Error ? err.message : String(err),
                tone: 'danger',
            });
        }
    };
    // Not a `useCallback`: this sits below the "no note selected" early return above, so a hook here
    // would be called on some renders and skipped on others, and React aborts the tree over that.
    // The row lists below are rebuilt every render anyway, so a stable identity bought nothing here.
    // The show lives in its own chunk, so this call is the first thing that asks for the deck splitter.
    const startPresentation = () => {
        void import('../presentation').then((module) => module.startPresentationFromNote(note.id));
    };
    const exportMenuItems: MenuItem[] = [
        { id: 'md', label: t("workspace.export_markdown"), icon: <FileText size={13}/>, onSelect: () => void exportNote('md') },
        { id: 'html', label: t("workspace.export_html"), icon: <FileCode size={13}/>, onSelect: () => void exportNote('html') },
        { id: 'pdf', label: t("workspace.export_pdf"), icon: <FileDown size={13}/>, onSelect: () => void exportNote('pdf') },
    ];
    const mobileItems: MenuItem[] = [
        ...(isMobile ? [
            ...(note.isEncrypted ? [] : [{ id: 'present', label: t("workspace.presentation_mode"), icon: <Presentation size={13}/>, onSelect: startPresentation }]),
            { id: 'star', label: note.isStarred ? t("common.remove_from_favorites") : t("navigation.favorites"), checked: note.isStarred, ...offlineGate, onSelect: () => void patchNote(note.id, { isStarred: !note.isStarred }) },
            ...(note.isEncrypted ? [] : [
                { id: 'backlinks', label: t("common.backlinks"), checked: backlinksOpen, onSelect: toggleBacklinks },
                { id: 'local-graph', label: t("graph.local_graph"), checked: localGraphOpen, onSelect: toggleLocalGraph },
            ]),
        ] : []),
        ...(note.isEncrypted ? [] : [{
            id: 'versions',
            label: t("common.version_history"),
            icon: <History size={13}/>,
            onSelect: () => openPanel('versions'),
        }]),
        ...(note.isEncrypted ? [] : [
            {
                id: 'share',
                label: t("workspace.share"),
                icon: <Share2 size={13}/>,
                onSelect: () => openPanel('share'),
            },
            {
                id: 'share-hub',
                label: t("share.hub_title"),
                icon: <Globe size={13}/>,
                onSelect: () => openPanel('share-hub'),
            },
        ]),
        {
            id: 'export-md',
            label: t("workspace.export_markdown"),
            icon: <FileText size={13}/>,
            onSelect: () => void exportNote('md'),
        },
        {
            id: 'export-html',
            label: t("workspace.export_html"),
            icon: <FileCode size={13}/>,
            onSelect: () => void exportNote('html'),
        },
        {
            id: 'export-pdf',
            label: t("workspace.export_pdf"),
            icon: <FileDown size={13}/>,
            onSelect: () => void exportNote('pdf'),
        },
        ...noteLockMenuItems(note, Boolean(unlockedNote)),
        ...offlineNoteMenuItems(note),
    ];
    const groupedItems: MenuItem[] = [
        { id: 'layout-live', label: t("workspace.editing_mode"), checked: layout === 'live', onSelect: () => setEditorLayout('live') },
        { id: 'layout-split', label: t("workspace.split_view"), checked: layout === 'split', onSelect: () => setEditorLayout('split') },
        { id: 'layout-preview', label: t("workspace.reading_mode"), checked: layout === 'preview', onSelect: () => setEditorLayout('preview') },
        {
            id: 'star',
            label: note.isStarred ? t("common.remove_from_favorites") : t("navigation.favorites"),
            icon: <Star size={13}/>,
            separatorBefore: true,
            ...offlineGate,
            onSelect: () => void patchNote(note.id, { isStarred: !note.isStarred }),
        },
        ...(note.isEncrypted ? [] : [
            {
                id: 'backlinks',
                label: t("common.backlinks"),
                icon: <LinkIcon size={13}/>,
                checked: backlinksOpen && paneActive,
                onSelect: toggleBacklinks,
            },
            {
                id: 'local-graph',
                label: t("graph.local_graph"),
                icon: <Waypoints size={13}/>,
                checked: localGraphOpen && paneActive,
                onSelect: toggleLocalGraph,
            },
        ]),
        {
            id: 'outline',
            label: t("common.outline"),
            icon: <ListTree size={13}/>,
            checked: outlineOpen && paneActive,
            onSelect: toggleOutline,
        },
        ...mobileItems,
    ];
    const activatePane = () => {
        if (grouped && pane !== 'active' && !paneActive)
            activateWorkspacePane(pane);
    };
    if (note.title.endsWith('.excalidraw')) {
        return (
            <ExcalidrawStandaloneEditor
                key={note.id}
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
    if (isInkNoteTitle(note.title)) {
        return (<Suspense fallback={null}>
          <InkNoteEditor
            key={note.id}
            note={note}
            content={content}
            onChange={(next) => editContent(note.id, next)}
            onTitleChange={(nextTitle) => editTitle(note.id, nextTitle)}
            onMobileBack={onMobileBack}
            pane={pane}
            grouped={grouped}
          />
        </Suspense>);
    }
    if (isMindmapDocumentTitle(note.title)) {
        return (
            <MindmapStandaloneEditor
                key={note.id}
                note={note}
                content={content}
                onChange={(next) => editContent(note.id, next)}
                onTitleChange={(nextTitle) => editTitle(note.id, nextTitle)}
                onMobileBack={onMobileBack}
                pane={pane}
            />
        );
    }
    return (<div role={grouped ? 'region' : undefined} aria-label={grouped ? (pane === 'secondary' ? t("workspace.right_note_pane") : t("workspace.left_note_pane")) : undefined} data-workspace-pane={grouped ? pane : undefined} onPointerDownCapture={activatePane} onFocusCapture={activatePane} className={cn('flex h-full min-h-0 flex-col bg-[var(--bg-editor)]', grouped && paneActive && 'shadow-[inset_0_2px_0_var(--accent)]')}>
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--border-subtle)] px-3 py-1">
        {isMobile && onMobileBack && (<Tooltip label={t("workspace.back_to_notes")} side="right">
            <IconButton label={t("workspace.back_to_notes")} size="sm" onClick={onMobileBack}>
              <ArrowLeft size={16}/>
            </IconButton>
          </Tooltip>)}
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <input
            ref={titleInputRef}
            type="text"
            value={note.title}
            readOnly={isMobile && mobilePane === 'preview'}
            maxLength={LIMITS.titleMaxLength}
            aria-label={t("workspace.note_title")}
            placeholder={t("common.untitled_note")}
            className="h-8 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 text-[length:var(--text-14)] font-semibold tracking-[-0.01em] text-[var(--text-primary)] outline-none transition-colors placeholder:font-medium placeholder:text-[var(--text-quaternary)] hover:border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] focus:border-[var(--accent)] focus:bg-[var(--bg-surface)]"
            onChange={(event) => editTitle(note.id, event.target.value)}
            onBlur={(event) => editTitle(note.id, event.currentTarget.value.trim())}
            onKeyDown={(event) => {
                if (isImeComposing(event)) return;
                if (event.key !== 'Enter') return;
                event.preventDefault();
                if (view) view.focus();
                else event.currentTarget.blur();
            }}
          />
          {note.isStarred && <Star size={11} className="shrink-0 fill-current text-[var(--warning)]"/>}
          {!grouped && (<span className="hidden shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)] md:inline">
              {updatedTime}
            </span>)}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {layout === 'live' && (<button
            type="button"
            role="switch"
            aria-label={t("workspace.live_preview")}
            aria-checked={livePreviewEnabled}
            onClick={() => void updateSettings({ editor: { livePreview: !livePreviewEnabled } })}
            className="mr-1 inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[length:var(--text-11)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] md:h-7"
          >
            <span>{t("workspace.live_preview")}</span>
            <span aria-hidden="true" className={cn('relative h-3.5 w-6 shrink-0 rounded-full transition-colors', livePreviewEnabled ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]')}>
              <span className={cn('absolute left-0.5 top-0.5 size-2.5 rounded-full bg-white transition-transform', livePreviewEnabled && 'translate-x-2.5')}/>
            </span>
          </button>)}
          <Tooltip label={t("common.more_actions")} side="left">
            <IconButton ref={moreButtonRef} label={t("common.more_actions")} size="sm" onClick={() => setMoreMenuOpen(true)}>
              <MoreHorizontal size={16}/>
            </IconButton>
          </Tooltip>
          {grouped ? (<>
            <div className="mr-1 hidden 2xl:block">
              <Segmented label={t("workspace.layout")} size="sm" value={layout} onChange={setEditorLayout} options={[
            { value: 'live', label: <Pencil size={12.5}/>, title: t("workspace.editing_mode") },
                { value: 'split', label: <Columns2 size={12.5}/>, title: t("workspace.split_view") },
                { value: 'preview', label: <Eye size={12.5}/>, title: t("workspace.reading_mode") },
              ]}/>
            </div>
            {pane === 'secondary' && (<Tooltip label={t("workspace.close_right_note")} side="left">
                <IconButton label={t("workspace.close_right_note")} size="sm" onClick={closeSecondaryNote}>
                  <X size={15}/>
                </IconButton>
              </Tooltip>)}
          </>) : (<>
          <span className="mr-1 inline-flex">
            {note.isEncrypted
              ? <span role="status" className="px-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t(encryptedSaveState === 'saving' ? 'notelock.saving'
                    : encryptedSaveState === 'saved' ? 'notelock.saved'
                      : encryptedSaveState === 'conflict' ? 'notelock.save_conflict'
                        : encryptedSaveState === 'failed' ? 'notelock.save_failed'
                          : encryptedDraft ? 'notelock.editing' : 'notelock.unlocked_badge')}
                </span>
              : <SaveIndicator />}
          </span>
          <div className={isMobile ? 'hidden' : 'mr-1'}>
            <Segmented label={t("workspace.layout")} size="sm" value={layout} onChange={setEditorLayout} options={[
            { value: 'live', label: <Pencil size={12.5}/>, title: t("workspace.editing_mode") },
            { value: 'split', label: <Columns2 size={12.5}/>, title: t("workspace.split_view") },
            { value: 'preview', label: <Eye size={12.5}/>, title: t("workspace.reading_mode") },
        ]}/>
          </div>
          {!isMobile && <>{!note.isEncrypted && <Tooltip label={t("workspace.presentation_mode")} combo={APP_SHORTCUTS.present}>
            <IconButton label={t("workspace.presentation_mode")} size="sm" onClick={startPresentation}>
              <Presentation size={14}/>
            </IconButton>
          </Tooltip>}
          <Tooltip label={offline ? (offlineReason ?? t("navigation.favorites")) : note.isStarred ? t("common.remove_from_favorites") : t("navigation.favorites")} combo={APP_SHORTCUTS.star}>
            <IconButton label={note.isStarred ? t("common.remove_from_favorites") : t("navigation.favorites")} size="sm" active={note.isStarred} disabled={offline} onClick={() => void patchNote(note.id, { isStarred: !note.isStarred })}>
              <Star size={14} className={note.isStarred ? 'fill-current' : undefined}/>
            </IconButton>
          </Tooltip>
          {!note.isEncrypted && <Tooltip label={t("attachments.manage")}>
            <IconButton label={t("attachments.manage")} size="sm" onClick={() => useUi.getState().setAttachmentHub('notes')}>
              <Paperclip size={14}/>
            </IconButton>
          </Tooltip>}
          {!note.isEncrypted && <Tooltip label={t("common.backlinks")}>
            <IconButton label={t("common.backlinks")} size="sm" active={backlinksOpen} onClick={toggleBacklinks}>
              <LinkIcon size={14}/>
            </IconButton>
          </Tooltip>}
          {!note.isEncrypted && <Tooltip label={t("graph.local_graph")}>
            <IconButton label={t("graph.local_graph")} size="sm" active={localGraphOpen} onClick={toggleLocalGraph}>
              <Waypoints size={14}/>
            </IconButton>
          </Tooltip>}
          {paneActive && (<Tooltip label={t("assistant.dock.toggle")}>
            <IconButton label={t("assistant.dock.toggle")} size="sm" active={assistantDockOpen} onClick={toggleAssistantDock}>
              <Sparkles size={14}/>
            </IconButton>
          </Tooltip>)}
          </>}
          {!isMobile && !note.isEncrypted && (<Tooltip label={t("common.version_history")}>
              <IconButton label={t("common.version_history")} size="sm" onClick={() => openPanel('versions')}>
                <History size={14}/>
              </IconButton>
            </Tooltip>)}
          {!isMobile && (<>
              <Tooltip label={t("workspace.export")}>
                <IconButton ref={exportMenuRef} label={t("workspace.export")} size="sm" onClick={() => setExportMenuOpen(true)}>
                  <Download size={14}/>
                </IconButton>
              </Tooltip>
              <Menu anchor={exportMenuRef} open={exportMenuOpen} onClose={() => setExportMenuOpen(false)} items={exportMenuItems} align="end" width={200}/>
            </>)}
          {!isMobile && !note.isEncrypted && (<Tooltip label={t("workspace.share")}>
              <IconButton label={t("workspace.share")} size="sm" onClick={() => openPanel('share')}>
                <Share2 size={14}/>
              </IconButton>
            </Tooltip>)}
          {!isMobile && !note.isEncrypted && (<Tooltip label={t("share.hub_title")}>
              <IconButton label={t("share.hub_title")} size="sm" onClick={() => openPanel('share-hub')}>
                <Globe size={14}/>
              </IconButton>
            </Tooltip>)}
          {(<Tooltip label={t("common.outline")} combo={isMobile ? undefined : APP_SHORTCUTS.outline}>
              <IconButton label={t("common.outline")} size="sm" active={isMobile ? mobileOutlineOpen : outlineOpen} onClick={() => isMobile ? setMobileOutlineOpen((open) => !open) : toggleOutline()}>
                {(isMobile ? mobileOutlineOpen : outlineOpen) ? <PanelRightClose size={14}/> : <ListTree size={14}/>}
              </IconButton>
            </Tooltip>)}
          </>)}
        </div>
      </header>

      {editorSettings.showToolbar && showEditor && (<EditorToolbar runCommand={runEditorCommand} mobile={isMobile} showEmoji={editorSettings.emojiToolbarButton} onPickImage={() => pickWithFileInput('image')}/>)}

      <div ref={containerRef} className={cn("relative flex min-h-0 flex-1", isMobile && "flex-col")} data-editor-layout={layout} onMouseEnter={() => outlineMode === 'floating-hover' && setOutlineHovered(true)} onMouseLeave={() => outlineMode === 'floating-hover' && setOutlineHovered(false)}>
        <div hidden={!showEditor} inert={!showEditor} className="min-h-0 min-w-0" style={{ width: showSplit && !isMobile ? editorWidth : outlineVisible ? `calc(100% - ${OUTLINE_WIDTH}px)` : '100%', flex: isMobile ? 1 : undefined }}>
            <DeferredCodeEditor key={note.id} visible={showEditor} value={content} noteId={note.id} noteTitle={note.title} live={showEditor && layout === 'live' && livePreviewEnabled} onHeadings={setHeadings} onChange={onChange} settings={editorSettings} sources={sources} handlers={handlers} onReady={onEditorReady} onCursorLine={setCursorLine} onSelectionChange={setEditorSelection} templaterHighlight={isMobile ? templaterSettings.syntaxHighlightingMobile : templaterSettings.syntaxHighlighting} templaterIntellisenseRender={templaterSettings.intellisenseRender} templaterUserScripts={templaterUserScripts} tabCompletion={assistantSettings ? { enabled: assistantSettings.tabCompletionEnabled, modelId: assistantSettings.tabCompletionModelId, constraint: assistantSettings.tabCompletionConstraint } : undefined} quickAskTrigger={assistantSettings?.quickAskEnabled === false ? undefined : (assistantSettings?.quickAskTrigger ?? '@')} onQuickAskTrigger={({ from, to, whole, rect }) => useQuickAsk.getState().openPanel({ noteId: note.id, noteTitle: note.title, selection: '', whole, from, to }, { top: rect.top + 20, left: rect.left })} onRequestContextMenu={previewSettings.contextMenu ? setEditorMenu : undefined}/>
          </div>

        {showSplit && !isMobile && (<SplitResizer label={t("workspace.resize_editor_and_preview_panes")} containerRef={containerRef} ratio={effectiveSplitRatio} onChange={(splitRatio) => setLayout({ splitRatio })} onReset={() => setLayout({ splitRatio: null })}/>)}

        {showPreview && (<div className={cn('relative flex min-h-0 min-w-0 overflow-hidden border-l border-[var(--border-subtle)] bg-[var(--bg-editor)]', isMobile && layout === 'split' && 'flex-1 border-l-0 border-t', layout === 'preview' && 'flex-1 border-l-0')} style={{ width: layout === 'split' && !isMobile ? previewWidth : '100%' }}>
            <Preview key={note.id} content={content} noteId={note.id} noteTitle={note.title} encryptedAttachments={Boolean(note.isEncrypted)} onHeadings={setHeadings} scrollerRef={previewScrollerRef} onRendered={invalidateSyncAnchors} onInitialRender={(scroller) => restoreReading(scroller, readingKey)} onScroll={(scroller) => saveReadingPosition(scroller, readingKey)} className="min-w-0 flex-1" contextMenu={previewSettings.contextMenu ? contextMenu : undefined}/>
            {outlineVisible && (<Outline headings={headings} onSelect={jumpToHeading} scrollerRef={previewScrollerRef} noteId={note.id} defaultLevel={outlineDefaultLevel} showProgress={outlineShowProgress} keepSearch={outlineKeepSearch} activeOverride={outlineCursorActive} content={content} onContentChange={onChange} dragEdits={outlineDragEdits} autoExpand={outlineAutoExpand} tooltipSide={outlineTooltipSide} truncateLength={outlineTruncateLength} markdownLabels={outlineMarkdownLabels} showReadingTime={outlineShowReadingTime} readingSpeed={outlineReadingSpeed} wordCount={note.wordCount} hoverPeek={outlineHoverPeek} textDirection={outlineTextDirection}/>)}
          </div>)}
        {!showPreview && outlineVisible && <Outline headings={headings} onSelect={jumpToHeading} noteId={note.id} defaultLevel={outlineDefaultLevel} showProgress={outlineShowProgress} keepSearch={outlineKeepSearch} activeOverride={outlineCursorActive} content={content} onContentChange={onChange} dragEdits={outlineDragEdits} autoExpand={outlineAutoExpand} tooltipSide={outlineTooltipSide} truncateLength={outlineTruncateLength} markdownLabels={outlineMarkdownLabels} showReadingTime={outlineShowReadingTime} readingSpeed={outlineReadingSpeed} wordCount={note.wordCount} hoverPeek={outlineHoverPeek} textDirection={outlineTextDirection}/>}
        {outlineFloatingVisible && (<FloatingOutline headings={headings} onSelect={jumpToHeading} scrollerRef={previewScrollerRef} noteId={note.id} defaultLevel={outlineDefaultLevel} showProgress={outlineShowProgress} keepSearch={outlineKeepSearch} activeOverride={outlineCursorActive} content={content} onContentChange={onChange} dragEdits={outlineDragEdits} autoExpand={outlineAutoExpand} tooltipSide={outlineTooltipSide} truncateLength={outlineTruncateLength} markdownLabels={outlineMarkdownLabels} showReadingTime={outlineShowReadingTime} readingSpeed={outlineReadingSpeed} wordCount={note.wordCount} hoverPeek={outlineHoverPeek} textDirection={outlineTextDirection} collapsible={outlineMode === 'floating-circle'} containerRef={containerRef}/>)}
        {canvasOpen && paneActive && !note.isEncrypted && <CanvasPanel/>}
      </div>

      {backlinksOpen && paneActive && !note.isEncrypted && <BacklinksPanel noteId={note.id}/>}
      {localGraphOpen && paneActive && !note.isEncrypted && (<Suspense fallback={null}>
          <LocalGraphPanel noteId={note.id} onClose={toggleLocalGraph} onOpenFullGraph={() => openPanel('graph')}/>
        </Suspense>)}

      <Menu anchor={moreButtonRef} open={moreMenuOpen} onClose={() => setMoreMenuOpen(false)} items={grouped ? groupedItems : mobileItems} align="end" width={220}/>
      {paneActive && editorSelection && !editorMenu && (
        <EditorSelectionBar selection={editorSelection} onDone={() => setEditorSelection(null)}/>
      )}
      <QuickAskPanel/>
      {isMobile && (<Drawer open={mobileOutlineOpen} onClose={() => setMobileOutlineOpen(false)} side="right" width={320} title={t("common.outline")}>
          <Outline headings={headings} scrollerRef={previewScrollerRef} noteId={note.id} defaultLevel={outlineDefaultLevel} showProgress={outlineShowProgress} keepSearch={outlineKeepSearch} className="max-h-none w-full self-stretch py-3" onSelect={(heading) => {
                jumpToHeading(heading);
                setMobileOutlineOpen(false);
            }}/>
        </Drawer>)}

      <footer className="flex h-[var(--statusbar-h)] shrink-0 items-center gap-2 overflow-hidden border-t border-[var(--border-subtle)] px-3 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
        <span className="tabular">{note.wordCount}{t("common.words")}</span>
        <span className="hidden tabular sm:inline">{note.charCount}{t("workspace.characters")}</span>
        <span className="hidden tabular md:inline">{t("common.about")}{readingMinutes(note.wordCount, outlineReadingSpeed)}{t("common.min")}</span>
        {noteFolderChain.length > 0 && (<span className="flex min-w-0 items-center gap-0.5 overflow-hidden">
            {noteFolderChain.map((folder, index) => (<span key={folder.id} className="flex min-w-0 items-center gap-0.5">
                {index > 0 && <ChevronRight size={9} className="shrink-0 text-[var(--text-quaternary)]"/>}
                <button type="button" onClick={() => openFolderView(folders, folder.id)} title={folder.name} className="inline-flex min-w-0 max-w-28 items-center gap-1 truncate rounded px-1 py-0.5 text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]">
                  <FolderClosed size={11} className="shrink-0" style={{ color: folder.color ?? undefined }}/>
                  <span className="truncate">{folder.name}</span>
                </button>
              </span>))}
          </span>)}
        {note.tags.length > 0 && (<span className="flex min-w-0 items-center gap-0.5 overflow-hidden">
            {note.tags.slice(0, isMobile ? 2 : 4).map((name) => (<button key={name} type="button" onClick={() => useUi.getState().openView('tag', { tag: name })} className="inline-flex min-w-0 items-center gap-0.5 rounded px-1 py-0.5 text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]">
                <Hash size={9} className="shrink-0" style={{ color: tagColors.get(name) ?? undefined }}/><span className="truncate">{name}</span>
              </button>))}
          </span>)}
        <span className="flex-1"/>
        <span className={cn('hidden', grouped ? '2xl:inline' : 'lg:inline')}>{t("common.created")}{fullTime(note.createdAt)}</span>
      </footer>

      <input ref={fileInputRef} type="file" multiple hidden accept={pendingFileKind.current === 'image' ? 'image/*' : undefined} onChange={async (event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = '';
            if (view && files.length)
                await insertFiles(view, files, handlers);
        }}/>
      {editorMenu && (
        <EditorContextMenu
          point={editorMenu}
          onClose={() => setEditorMenu(null)}
          editorView={view}
          editor={editorMenu.editor}
          preview={null}
          content={content}
          noteId={note.id}
          onEditContent={(next) => editContent(note.id, next)}
          onOpenNote={(id) => void useNotes.getState().openNote(id, pane === 'active' ? undefined : { pane, activate: paneActive })}
          onCreateNote={(input) => void useNotes.getState().createNote(input)}
          onToast={toast}
          onLightbox={setLightbox}
          onBlockAction={() => undefined}
          previewScroller={previewScrollerRef.current}
          {...contextMenu}
        />
      )}
    </div>);
}
function NoNoteSelected({ onCreate }: {
    onCreate: () => void;
}) {
    return (<div className="flex h-full items-center justify-center bg-[var(--bg-editor)]">
      <Empty art="select" title={t("workspace.choose_a_note_or_write_a_new_one")} description={t("workspace.open_a_note_from_the_list_or_press_shortcut_to_create_one", { shortcut: prettyCombo(APP_SHORTCUTS.newNote).join('+') })} action={<button type="button" onClick={onCreate} className="inline-flex h-8 items-center gap-1.5 rounded-[var(--r-md)] bg-[var(--accent)] px-3.5 text-[length:var(--text-12-5)] font-medium text-[var(--accent-contrast)] transition-transform active:translate-y-px">
            <Plus size={14}/>{t("common.new_note")}</button>}/>
    </div>);
}
