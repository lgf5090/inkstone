import { Resizer } from "@/features/shell/Resizer";
import { OUTLINE_MAX_WIDTH, OUTLINE_MIN_WIDTH } from "@/features/preview/outline-width";
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { EditorView } from '@codemirror/view';
import type { EditorLayout, Folder, NoteSummary } from '@shared/types';
import { ArrowLeft, Columns2, Download, Eye, Globe, History, Link as LinkIcon, ListTree, MoreHorizontal, PanelRightClose, Paperclip, Pencil, Presentation, Share2, Sparkles, Star, Waypoints, X } from 'lucide-react';
import { Plus } from 'lucide-react'
import { cn } from '../../lib/cn';
import { APP_SHORTCUTS } from '../../lib/shortcuts'
import { prettyCombo } from '../../lib/hotkeys'
import { LIMITS } from '@shared/constants';
import { t } from '../../lib/i18n'
import type { MenuItem } from '../../components/overlay';
import { Menu, Tooltip } from '../../components/overlay';
import { Segmented } from '../../components/form';
import { Button, IconButton } from '../../components/primitives';
import { Empty, EditorSkeleton } from '../../components/feedback';
import { useNotes } from '../../store/notes';
import type { UiState } from '../../store/ui-types';
import { EditorContextMenu } from './context-menu/EditorContextMenu';
import type { ContextMenuHost, EditorContext } from './context-menu/types';
import { isImeComposing } from '../../lib/ime';
import { SaveIndicator } from "@/features/shell/SaveIndicator";
import { openFolderView } from '../../lib/folders';
import { fullTime } from '../../lib/time';
import { readingMinutes } from '@shared/markdown-utils';
import { ChevronRight, FolderClosed, Hash } from 'lucide-react';
import { useUi, type WorkspacePane } from '../../store/ui';

const TITLE_INPUT_CLASS = 'h-8 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 text-[length:var(--text-14)] font-semibold ' +
    'tracking-[-0.01em] text-[var(--text-primary)] outline-none transition-colors placeholder:font-medium placeholder:text-[var(--text-quaternary)] ' +
    'hover:border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] focus:border-[var(--accent)] focus:bg-[var(--bg-surface)]';

export function NoNoteSelected({ onCreate }: {
    onCreate: () => void;
}) {
    return (<div className="flex h-full items-center justify-center bg-[var(--bg-editor)]">
      <Empty
        art="select"
        title={t("workspace.choose_a_note_or_write_a_new_one")}
        description={t("workspace.open_a_note_from_the_list_or_press_shortcut_to_create_one", { shortcut: prettyCombo(APP_SHORTCUTS.newNote).join('+') })}
        action={<button type="button" onClick={onCreate} className="inline-flex h-8 items-center gap-1.5 rounded-[var(--r-md)] bg-[var(--accent)] px-3.5 text-[length:var(--text-12-5)] font-medium text-[var(--accent-contrast)] transition-transform active:translate-y-px">
            <Plus size={14}/>{t("common.new_note")}</button>}/>
    </div>);
}

/** The note pane's title row: title input, save state, layout switch and the action icon row. */
export interface WorkspaceNoteHeaderProps {
    note: NoteSummary;
    grouped: boolean;
    pane: WorkspacePane | 'active';
    paneActive: boolean;
    isMobile: boolean;
    onMobileBack?: () => void;
    closeSecondaryNote: () => void;
    titleInputRef: RefObject<HTMLInputElement | null>;
    editTitle: (id: string, title: string) => void;
    editorView: EditorView | null;
    updatedTime: string;
    layout: EditorLayout;
    livePreviewEnabled: boolean;
    updateSettings: (patch: { editor: { livePreview: boolean } }) => unknown;
    moreButtonRef: RefObject<HTMLButtonElement | null>;
    setMoreMenuOpen: (open: boolean) => void;
    setEditorLayout: (layout: EditorLayout) => void;
    encryptedSaveState: 'idle' | 'saving' | 'saved' | 'conflict' | 'failed';
    encryptedDraft: unknown;
    startPresentation: () => void;
    toggleStar: () => void;
    backlinksOpen: boolean;
    toggleBacklinks: () => void;
    localGraphOpen: boolean;
    toggleLocalGraph: () => void;
    assistantDockOpen: boolean;
    toggleAssistantDock: () => void;
    openPanel: (panel: 'versions' | 'share' | 'share-hub') => void;
    exportMenuRef: RefObject<HTMLButtonElement | null>;
    exportMenuOpen: boolean;
    setExportMenuOpen: (open: boolean) => void;
    exportMenuItems: MenuItem[];
    mobileOutlineOpen: boolean;
    setMobileOutlineOpen: Dispatch<SetStateAction<boolean>>;
    outlineShown: boolean;
    toggleOutline: () => void;
}

export function WorkspaceNoteHeader(props: WorkspaceNoteHeaderProps) {
    const { note, grouped, pane, paneActive, isMobile, onMobileBack, closeSecondaryNote } = props;
    const outlineShown = props.outlineShown;
    return (<header className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--border-subtle)] px-3 py-1">
        {isMobile && onMobileBack && (<Tooltip label={t("workspace.back_to_notes")} side="right">
            <IconButton label={t("workspace.back_to_notes")} size="sm" onClick={onMobileBack}>
              <ArrowLeft size={16}/>
            </IconButton>
          </Tooltip>)}
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <input
            ref={props.titleInputRef}
            type="text"
            value={note.title}
            readOnly={Boolean(note.deletedAt) || (isMobile && props.layout === 'preview')}
            maxLength={LIMITS.titleMaxLength}
            aria-label={t("workspace.note_title")}
            placeholder={t("common.untitled_note")}
            className={TITLE_INPUT_CLASS}
            onChange={(event) => props.editTitle(note.id, event.target.value)}
            onBlur={(event) => props.editTitle(note.id, event.currentTarget.value.trim())}
            onKeyDown={(event) => {
                if (isImeComposing(event)) return;
                if (event.key !== 'Enter') return;
                event.preventDefault();
                if (props.editorView) props.editorView.focus();
                else event.currentTarget.blur();
            }}
          />
          {note.isStarred && <Star size={11} className="shrink-0 fill-current text-[var(--warning)]"/>}
          {!grouped && (<span className="hidden shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)] md:inline">
              {props.updatedTime}
            </span>)}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {props.layout === 'live' && (<button
            type="button"
            role="switch"
            aria-label={t("workspace.live_preview")}
            aria-checked={props.livePreviewEnabled}
            onClick={() => void props.updateSettings({ editor: { livePreview: !props.livePreviewEnabled } })}
            className="mr-1 inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[length:var(--text-11)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] md:h-7"
          >
            <span>{t("workspace.live_preview")}</span>
            <span aria-hidden="true" className={cn('relative h-3.5 w-6 shrink-0 rounded-full transition-colors', props.livePreviewEnabled ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]')}>
              <span className={cn('absolute left-0.5 top-0.5 size-2.5 rounded-full bg-white transition-transform', props.livePreviewEnabled && 'translate-x-2.5')}/>
            </span>
          </button>)}
          <Tooltip label={t("common.more_actions")} side="left">
            <IconButton ref={props.moreButtonRef} label={t("common.more_actions")} size="sm" onClick={() => props.setMoreMenuOpen(true)}>
              <MoreHorizontal size={16}/>
            </IconButton>
          </Tooltip>
          {grouped ? (<>
            <div className="mr-1 hidden 2xl:block">
              <Segmented label={t("workspace.layout")} size="sm" value={props.layout} onChange={props.setEditorLayout} options={[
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
                  {t(props.encryptedSaveState === 'saving' ? 'notelock.saving'
                    : props.encryptedSaveState === 'saved' ? 'notelock.saved'
                      : props.encryptedSaveState === 'conflict' ? 'notelock.save_conflict'
                        : props.encryptedSaveState === 'failed' ? 'notelock.save_failed'
                          : props.encryptedDraft ? 'notelock.editing' : 'notelock.unlocked_badge')}
                </span>
              : <SaveIndicator />}
          </span>
          <div className={isMobile ? 'hidden' : 'mr-1'}>
            <Segmented label={t("workspace.layout")} size="sm" value={props.layout} onChange={props.setEditorLayout} options={[
              { value: 'live', label: <Pencil size={12.5}/>, title: t("workspace.editing_mode") },
              { value: 'split', label: <Columns2 size={12.5}/>, title: t("workspace.split_view") },
              { value: 'preview', label: <Eye size={12.5}/>, title: t("workspace.reading_mode") },
            ]}/>
          </div>
          {!isMobile && <>{!note.isEncrypted && <Tooltip label={t("workspace.presentation_mode")} combo={APP_SHORTCUTS.present}>
            <IconButton label={t("workspace.presentation_mode")} size="sm" onClick={props.startPresentation}>
              <Presentation size={14}/>
            </IconButton>
          </Tooltip>}
          <Tooltip label={note.isStarred ? t("common.remove_from_favorites") : t("navigation.favorites")} combo={APP_SHORTCUTS.star}>
            <IconButton label={note.isStarred ? t("common.remove_from_favorites") : t("navigation.favorites")} size="sm" active={note.isStarred} onClick={props.toggleStar}>
              <Star size={14} className={note.isStarred ? 'fill-current' : undefined}/>
            </IconButton>
          </Tooltip>
          {!note.isEncrypted && <Tooltip label={t("attachments.manage")}>
            <IconButton label={t("attachments.manage")} size="sm" onClick={() => useUi.getState().setAttachmentHub('notes')}>
              <Paperclip size={14}/>
            </IconButton>
          </Tooltip>}
          {!note.isEncrypted && <Tooltip label={t("common.backlinks")}>
            <IconButton label={t("common.backlinks")} size="sm" active={props.backlinksOpen} onClick={props.toggleBacklinks}>
              <LinkIcon size={14}/>
            </IconButton>
          </Tooltip>}
          {!note.isEncrypted && <Tooltip label={t("graph.local_graph")}>
            <IconButton label={t("graph.local_graph")} size="sm" active={props.localGraphOpen} onClick={props.toggleLocalGraph}>
              <Waypoints size={14}/>
            </IconButton>
          </Tooltip>}
          {paneActive && (<Tooltip label={t("assistant.dock.toggle")}>
            <IconButton label={t("assistant.dock.toggle")} size="sm" active={props.assistantDockOpen} onClick={props.toggleAssistantDock}>
              <Sparkles size={14}/>
            </IconButton>
          </Tooltip>)}
          </>}
          {!isMobile && !note.isEncrypted && (<Tooltip label={t("common.version_history")}>
              <IconButton label={t("common.version_history")} size="sm" onClick={() => props.openPanel('versions')}>
                <History size={14}/>
              </IconButton>
            </Tooltip>)}
          {!isMobile && (<>
              <Tooltip label={t("workspace.export")}>
                <IconButton ref={props.exportMenuRef} label={t("workspace.export")} size="sm" onClick={() => props.setExportMenuOpen(true)}>
                  <Download size={14}/>
                </IconButton>
              </Tooltip>
              <Menu anchor={props.exportMenuRef} open={props.exportMenuOpen} onClose={() => props.setExportMenuOpen(false)} items={props.exportMenuItems} align="end" width={200}/>
            </>)}
          {!isMobile && !note.isEncrypted && (<Tooltip label={t("workspace.share")}>
              <IconButton label={t("workspace.share")} size="sm" onClick={() => props.openPanel('share')}>
                <Share2 size={14}/>
              </IconButton>
            </Tooltip>)}
          {!isMobile && !note.isEncrypted && (<Tooltip label={t("share.hub_title")}>
              <IconButton label={t("share.hub_title")} size="sm" onClick={() => props.openPanel('share-hub')}>
                <Globe size={14}/>
              </IconButton>
            </Tooltip>)}
          <Tooltip label={t("common.outline")} combo={isMobile ? undefined : APP_SHORTCUTS.outline}>
            <IconButton label={t("common.outline")} size="sm" active={outlineShown} onClick={() => isMobile ? props.setMobileOutlineOpen((open) => !open) : props.toggleOutline()}>
              {outlineShown ? <PanelRightClose size={14}/> : <ListTree size={14}/>}
            </IconButton>
          </Tooltip>
          </>)}
        </div>
      </header>);
}

/** The note pane's status bar: counts, folder chain, tags and creation time. */
export interface WorkspaceStatusBarProps {
    note: NoteSummary;
    folderChain: Folder[];
    folders: Folder[];
    isMobile: boolean;
    grouped: boolean;
    tagColors: Map<string, string | null>;
    readingSpeed: number;
}

export function WorkspaceStatusBar({ note, folderChain, folders, isMobile, grouped, tagColors, readingSpeed }: WorkspaceStatusBarProps) {
    return (<footer className="flex h-[var(--statusbar-h)] shrink-0 items-center gap-2 overflow-hidden border-t border-[var(--border-subtle)] px-3 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
        <span className="tabular">{note.wordCount}{t("common.words")}</span>
        <span className="hidden tabular sm:inline">{note.charCount}{t("workspace.characters")}</span>
        <span className="hidden tabular md:inline">{t("common.about")}{readingMinutes(note.wordCount, readingSpeed)}{t("common.min")}</span>
        {folderChain.length > 0 && (<span className="flex min-w-0 items-center gap-0.5 overflow-hidden">
            {folderChain.map((folder, index) => (<span key={folder.id} className="flex min-w-0 items-center gap-0.5">
                {index > 0 && <ChevronRight size={9} className="shrink-0 text-[var(--text-quaternary)]"/>}
                <button type="button" onClick={() => openFolderView(folders, folder.id)} title={folder.name} className="inline-flex min-w-0 max-w-28 items-center gap-1 truncate rounded px-1 py-0.5 text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]">
                  <FolderClosed size={11} className="shrink-0" style={{ color: folder.color ?? undefined }}/>
                  <span className="truncate">{folder.name}</span>
                </button>
              </span>))}
          </span>)}
        {note.tags.length > 0 && (<span className="flex min-w-0 items-center gap-0.5 overflow-hidden">
            {note.tags.slice(0, isMobile ? 2 : 4).map((name) => (<button
                key={name} type="button" onClick={() => useUi.getState().openView('tag', { tag: name })}
                className="inline-flex min-w-0 items-center gap-0.5 rounded px-1 py-0.5 text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]">
                <Hash size={9} className="shrink-0" style={{ color: tagColors.get(name) ?? undefined }}/><span className="truncate">{name}</span>
              </button>))}
          </span>)}
        <span className="flex-1"/>
        <span className={cn('hidden', grouped ? '2xl:inline' : 'lg:inline')}>{t("common.created")}{fullTime(note.createdAt)}</span>
      </footer>);
}

/** The note pane while its body is still loading (or failed to load and can be retried). */
export interface WorkspaceLoadingNoteProps {
    note: NoteSummary;
    loadError: string | null | undefined;
    isMobile: boolean;
    grouped: boolean;
    pane: WorkspacePane | 'active';
    paneActive: boolean;
    onMobileBack?: () => void;
    closeSecondaryNote: () => void;
}

export function WorkspaceLoadingNote({ note, loadError, isMobile, grouped, pane, paneActive, onMobileBack, closeSecondaryNote }: WorkspaceLoadingNoteProps) {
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

/** The editor's context menu, mounted only while the editor reported an open point. */
export interface WorkspaceEditorMenuProps {
    point: { x: number; y: number };
    editor: EditorContext;
    editorView: EditorView | null;
    content: string;
    noteId: string;
    pane: WorkspacePane | 'active';
    paneActive: boolean;
    onClose: () => void;
    onEditContent: (next: string) => void;
    toast: UiState['toast'];
    onLightbox: UiState['setLightbox'];
    previewScroller: HTMLElement | null;
    contextMenu: ContextMenuHost;
}

export function WorkspaceEditorMenu(props: WorkspaceEditorMenuProps) {
    return (<EditorContextMenu
        point={props.point}
        onClose={props.onClose}
        editorView={props.editorView}
        editor={props.editor}
        preview={null}
        content={props.content}
        noteId={props.noteId}
        onEditContent={props.onEditContent}
        onOpenNote={(id) => void useNotes.getState().openNote(id, props.pane === 'active' ? undefined : { pane: props.pane, activate: props.paneActive })}
        onCreateNote={(input) => void useNotes.getState().createNote(input)}
        onToast={props.toast}
        onLightbox={props.onLightbox}
        onBlockAction={() => undefined}
        previewScroller={props.previewScroller}
        {...props.contextMenu}
      />);
}

/** Drag handle for the docked outline column; the parent owns the persisted width. */
export function WorkspaceOutlineResizer({ label, value, onChange, onReset }: {
    label: string;
    value: number;
    onChange: (next: number) => void;
    onReset: () => void;
}) {
    return <Resizer label={label} value={value} min={OUTLINE_MIN_WIDTH} max={OUTLINE_MAX_WIDTH} invert onChange={onChange} onReset={onReset} className="bg-transparent"/>;
}
