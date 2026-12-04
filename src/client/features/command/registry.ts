/**
 * The application commands, as data.
 *
 * The palette used to build this list inside its own component, which made the commands unreachable
 * from anywhere else — a QuickAdd macro could not say "do what the palette entry called X does"
 * without opening the palette. Every entry here reads what it needs from the stores when it is
 * called, so the palette, a hotkey and an automation step all run the same one implementation.
 */
import type { ComponentType } from 'react'
import {
  Archive, CalendarDays, Clipboard, Columns2, Download, Eye, EyeOff, FolderPlus, Globe, ImagePlus, IndentDecrease, IndentIncrease, Keyboard, LayoutTemplate, Link2, ListTree, Mail, MoveDown, MoveUp, Palette, Pencil, PenLine, Pin, Plus, Presentation, ScanSearch, Settings, Share2, Shuffle, Smile, Square, SquarePen, Sparkles, Star, Sun, Moon, Table2, Tags, Telescope, Trash2, WandSparkles, Waypoints, Webhook, ChevronsDownUp, ChevronsUpDown, Search, Zap, Activity, Compass, ListChecks, Rss, BookMarked, Brain, FolderKanban, MessageSquare, CornerDownLeft, FilePlus2, Replace, ArrowRightToLine, KeyRound, Lock, Pipette, ContactRound,
} from 'lucide-react'
import type { MessageKey } from '@shared/locales/en-US'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { APP_SHORTCUTS } from '../../lib/shortcuts'
import { editorCombo } from '../../editor/shortcuts'
import type { Command } from '@codemirror/view'
import { getActiveEditorView } from '../../editor/commands'
import {
  outlinerFoldItem, outlinerIndentItem, outlinerMoveItemDown, outlinerMoveItemUp, outlinerOutdentItem,
  outlinerUnfoldAll, outlinerUnfoldItem,
} from '../../editor/outliner'
import { openLinkAtCursor } from '../links/use-link-editor'
import { pasteAsLinkFromClipboard } from '../../editor/paste-link'
import { requestPropertyDecoration } from '../../lib/property-commands'
import { openTodayDiary } from '../sidebar/diary-note'
import { buildOutlineTree, stringifyOutline } from '../preview/outline-tree'
import { outlineHeadingsFor } from '../preview/outline-registry'
import { openEmojiPicker } from '../../store/emoji-picker'
import { openOmnisearch } from '../omnisearch/store'
import { openRssSection } from '../rss/rss-commands'
import { colorViewCommands, colorViewLabel, copySeedColor, openColorView, openSeedTokenScale, pickSeedFromScreen } from '../tools/color-commands'
import { openTemplaterPicker } from '../templater/picker-request'
import { requireOpenNote } from '../templater/editor-surface'
import { createContextualNote, useNotes } from '../../store/notes'
import { useQuickAdd } from '../../store/quickadd'
import { navigateToPath } from '../../lib/app-history'
import { appTab } from '../shell/app-tabs'
import { useAssistant, type AssistantView } from '../chat/assistant-store'
import { runCursorCommand } from '../chat/cursor-commands'
import { CHAT_SHORTCUTS } from '../chat/chat-shortcuts'
import { requestChatIntent } from '../chat/chat-intents'
import { startChatAboutFolder, startChatAboutNote } from '../chat/start-chat'
import { useTodos, quickAddDraft } from '../todos/store'
import { saveSelectionAsTask } from '../chat/note-task-link'
import { summarizeFolder } from '../chat/folder-summary'
import { suggestNoteMeta } from '../chat/note-suggestions'
import { startDeepResearch } from '../chat/deep-research'
import { prompt } from '../../components/overlay'
import { useSession } from '../../store/session'
import { useUi } from '../../store/ui'
import { useEmailStore } from '../email/store'
import { emailContactsPath, emailFolderPath, emailSettingsPath } from '../email/email-address'

export interface AppCommand {
  id: string
  kind: 'command'
  label: string
  detail?: string
  group: string
  icon: ComponentType<{ size?: number }>
  combo?: string
  /**
   * The line a caller handed the command, if it reads one. The palette and a macro step call with
   * nothing; the one entry that uses it is the new-task command, so a caller can open the panel on
   * a parsed draft rather than on an empty form.
   */
  run: (input?: string) => void
}

function runOnList(command: Command): () => void {
  return () => {
    const view = getActiveEditorView()
    if (!view || !command(view)) useUi.getState().toast({ title: t('command.no_list_to_edit'), tone: 'warning' })
  }
}

/** The commands as they apply right now: labels follow the locale, and a few need an open note. */
export function appCommands(random: () => number = Math.random): AppCommand[] {
  const ui = useUi.getState()
  const notes = useNotes.getState()
  const session = useSession.getState()
  const quickAdd = useQuickAdd.getState()
  const activeNoteId = ui.activeNoteId
  const activeNote = activeNoteId ? notes.notes[activeNoteId] ?? null : null
  const openPanel = ui.openPanel
  const openView = ui.openView
  const toast = ui.toast
  const sendOutlineCommand = ui.sendOutlineCommand
  const toggleLocalGraph = ui.toggleLocalGraph
  const createFolder = notes.createFolder
  const deleteNote = notes.deleteNote
  const patchNote = notes.patchNote
  const updateSettings = session.updateSettings
  const quickAddChoices = quickAdd.choices
  const quickAddOn = quickAdd.settings.enabled
  const linterOn = session.settings.linter.enabled
  const isDark = document.documentElement.dataset.theme === 'dark';

  return [
    {
        id: 'cmd-new',
        kind: 'command',
        label: t("common.new_note"),
        icon: Plus,        combo: APP_SHORTCUTS.newNote,
        group: t("command.commands"),
        run: () => void createContextualNote(),
    },
    {
        id: 'cmd-new-from-template',
        kind: 'command',
        label: t("templates.new_note_from_template"),
        icon: LayoutTemplate,
        combo: APP_SHORTCUTS.templates,
        group: t("command.commands"),
        run: () => openPanel('templates'),
    },
    {
        id: 'cmd-new-todo',
        kind: 'command',
        label: t("todo.action.new_task"),
        icon: ListChecks,
        group: t("command.commands"),
        run: (input) => {
            navigateToPath('/todo')
            const todos = useTodos.getState()
            // A caller that hands over a line gets the draft the parser read out of it; everybody else
            // gets the empty form the palette has always opened.
            todos.openEditor(input ? quickAddDraft(input, Date.now(), todos.timezone, todos.lists) ?? {} : {})
        },
    },
    {
        id: 'cmd-selection-to-todo',
        kind: 'command',
        label: t("todo.chat.save_as_task"),
        icon: ListChecks,
        group: t("command.commands"),
        // The line under the caret when nothing is selected, which is the case a command palette is
        // usually opened from: the reader is looking at the sentence, not holding a selection.
        run: () => void saveSelectionAsTask(),
    },
    {
        id: 'cmd-open-todo',
        kind: 'command',
        label: t("todo.action.open_todo"),
        icon: ListChecks,
        group: t("command.commands"),
        run: () => navigateToPath('/todo'),
    },
    {
        id: 'cmd-today-todo',
        kind: 'command',
        label: t("todo.view.plan"),
        icon: ListChecks,
        group: t("command.commands"),
        run: () => {
            navigateToPath('/todo')
            useTodos.getState().setView('plan')
        },
    },
    {
        id: 'cmd-today-note',
        kind: 'command',
        label: t("sidebar.open_today_diary"),
        icon: CalendarDays,
        group: t("command.commands"),
        run: () => void openTodayDiary(),
    },
    {
        id: 'cmd-new-folder',
        kind: 'command',
        label: t("common.new_folder"),
        icon: FolderPlus,
        group: t("command.commands"),
        run: () => void createFolder(),
    },
    {
        id: 'cmd-omnisearch',
        kind: 'command',
        label: t("shell.omnisearch"),
        icon: ScanSearch,
        combo: APP_SHORTCUTS.omnisearch,
        group: t("command.commands"),
        run: () => openOmnisearch({ mode: 'vault' }),
    },
    {
        id: 'cmd-random-note',
        kind: 'command',
        label: t("command.random_note"),
        icon: Shuffle,
        group: t("command.commands"),
        run: () => {
            const state = useNotes.getState()
            const candidates = Object.values(state.notes)
                .filter((candidate) => !candidate.deletedAt && !candidate.isEncrypted)
            if (candidates.length === 0) return
            const selected = candidates[Math.floor(random() * candidates.length)]!
            void state.openNote(selected.id)
        },
    },
    {
        id: 'cmd-notes-property-table',
        kind: 'command',
        label: t("command.notes_property_table"),
        icon: Table2,
        group: t("command.commands"),
        run: () => useUi.getState().openPanel('notes-table'),
    },
    {
        id: 'cmd-notes-webhooks',
        kind: 'command',
        label: t("command.notes_webhooks"),
        icon: Webhook,
        group: t("command.commands"),
        run: () => useUi.getState().openPanel('notes-webhooks'),
    },
    {
        id: 'cmd-emoji',
        kind: 'command',
        label: t("command.open_emoji_picker"),
        icon: Smile,
        combo: APP_SHORTCUTS.emoji,
        group: t("command.commands"),
        run: () => openEmojiPicker(),
    },
    {
        id: 'cmd-rss-open',
        kind: 'command',
        label: t("rss.cmd.open"),
        icon: Rss,
        group: t("command.commands"),
        run: () => openRssSection('reader'),
    },
    {
        id: 'cmd-rss-manage',
        kind: 'command',
        label: t("rss.cmd.manage"),
        icon: ListChecks,
        group: t("command.commands"),
        run: () => openRssSection('manage'),
    },
    {
        id: 'cmd-rss-discover',
        kind: 'command',
        label: t("rss.cmd.discover"),
        icon: Compass,
        group: t("command.commands"),
        run: () => openRssSection('discover'),
    },
    {
        id: 'cmd-rss-health',
        kind: 'command',
        label: t("rss.cmd.health"),
        detail: t("rss.health.summary_desc"),
        icon: Activity,
        group: t("command.commands"),
        run: () => openRssSection('health'),
    },
    // The colour tool's ten views and the three actions a reader repeats inside it. The list is built from
    // `COLOR_VIEW_COMMANDS`, a record keyed by the view type: a new view without a command stops compiling.
    ...colorViewCommands().map(({ view, id }) => ({
        id,
        kind: 'command' as const,
        label: colorViewLabel(view),
        icon: Palette,
        group: t("tools.color.module_name"),
        run: () => openColorView(view),
    })),
    {
        id: 'cmd-color-copy',
        kind: 'command',
        label: t("command.color_copy_seed"),
        icon: Clipboard,
        group: t("tools.color.module_name"),
        run: () => void copySeedColor(),
    },
    {
        id: 'cmd-color-token-scale',
        kind: 'command',
        label: t("command.color_token_scale"),
        icon: ListTree,
        group: t("tools.color.module_name"),
        run: () => void openSeedTokenScale(),
    },
    {
        id: 'cmd-color-eyedropper',
        kind: 'command',
        label: t("command.color_eyedropper"),
        icon: Pipette,
        group: t("tools.color.module_name"),
        run: () => void pickSeedFromScreen(),
    },
    ...(linterOn
        ? [
            {
                id: 'cmd-lint-all',
                kind: 'command' as const,
                label: t("linter.command.lint_all"),
                icon: WandSparkles,
                group: t("command.commands"),
                run: () => void import('../../lib/linter/drive').then((drive) => drive.lintWholeLibrary()),
            },
        ]
        : []),
    ...(activeNote
        ? [
            {
                id: 'cmd-edit-link',
                kind: 'command' as const,
                label: t("command.edit_or_insert_link"),
                icon: SquarePen,
                group: t("common.current_note"),
                run: () => {
                    const view = getActiveEditorView();
                    if (!view || !openLinkAtCursor(view))
                        toast({ title: t("command.no_editor_to_edit"), tone: 'warning' });
                },
            },
            {
                id: 'cmd-paste-as-link',
                kind: 'command' as const,
                label: t("command.paste_as_link"),
                icon: Link2,
                group: t("common.current_note"),
                run: () => {
                    const view = getActiveEditorView();
                    if (!view) {
                        toast({ title: t("command.no_editor_to_edit"), tone: 'warning' });
                        return;
                    }
                    pasteAsLinkFromClipboard(view);
                },
            },
            {
                id: 'cmd-cover-image',
                kind: 'command' as const,
                label: t("command.select_cover_image"),
                icon: ImagePlus,
                group: t("common.current_note"),
                run: () => requestPropertyDecoration('cover', activeNote.id),
            },
            {
                id: 'cmd-list-up',
                kind: 'command' as const,
                label: t("command.move_list_up"),
                icon: MoveUp,
                group: t("common.current_note"),
                combo: editorCombo('move-list-up'),
                run: runOnList(outlinerMoveItemUp),
            },
            {
                id: 'cmd-list-down',
                kind: 'command' as const,
                label: t("command.move_list_down"),
                icon: MoveDown,
                group: t("common.current_note"),
                combo: editorCombo('move-list-down'),
                run: runOnList(outlinerMoveItemDown),
            },
            {
                id: 'cmd-list-indent',
                kind: 'command' as const,
                label: t("command.outliner_indent"),
                icon: IndentIncrease,
                group: t("common.current_note"),
                run: runOnList(outlinerIndentItem),
            },
            {
                id: 'cmd-list-outdent',
                kind: 'command' as const,
                label: t("command.outliner_outdent"),
                icon: IndentDecrease,
                group: t("common.current_note"),
                run: runOnList(outlinerOutdentItem),
            },
            {
                id: 'cmd-list-fold',
                kind: 'command' as const,
                label: t("command.fold_list"),
                icon: ChevronsDownUp,
                group: t("common.current_note"),
                combo: editorCombo('fold-list'),
                run: runOnList(outlinerFoldItem),
            },
            {
                id: 'cmd-list-unfold',
                kind: 'command' as const,
                label: t("command.unfold_list"),
                icon: ChevronsUpDown,
                group: t("common.current_note"),
                combo: editorCombo('unfold-list'),
                run: runOnList(outlinerUnfoldItem),
            },
            {
                id: 'cmd-list-unfold-all',
                kind: 'command' as const,
                label: t("command.outliner_unfold_all"),
                icon: ListTree,
                group: t("common.current_note"),
                run: runOnList(outlinerUnfoldAll),
            },
            {
                id: 'cmd-banner-image',
                kind: 'command' as const,
                label: t("command.select_banner_image"),
                icon: ImagePlus,
                group: t("common.current_note"),
                run: () => requestPropertyDecoration('banner', activeNote.id),
            },
            {
                id: 'cmd-note-icon',
                kind: 'command' as const,
                label: t("command.select_icon"),
                icon: Smile,
                group: t("common.current_note"),
                run: () => requestPropertyDecoration('icon', activeNote.id),
            },
            {
                id: 'cmd-toggle-hidden-properties',
                kind: 'command' as const,
                label: useSession.getState().settings.properties.revealHidden ? t("command.hide_hidden_properties") : t("command.reveal_hidden_properties"),
                icon: EyeOff,
                group: t("common.current_note"),
                run: () => {
                    const properties = useSession.getState().settings.properties;
                    useSession.getState().updateSettings({ properties: { revealHidden: !properties.revealHidden } });
                },
            },
            {
                id: 'cmd-omnisearch-in-file',
                kind: 'command' as const,
                label: t("omnisearch.scope_file"),
                icon: ScanSearch,
                combo: APP_SHORTCUTS.omnisearchInFile,
                group: t("common.current_note"),
                run: () => openOmnisearch({ mode: 'file', noteId: activeNote.id }),
            },
            {
                id: 'cmd-presentation-mode',
                kind: 'command' as const,
                label: t("workspace.presentation_mode"),
                icon: Presentation,
                combo: APP_SHORTCUTS.present,
                group: t("common.current_note"),
                run: () => void import('../presentation').then((module) => module.startPresentationFromNote(activeNote.id)),
            },
            {
                id: 'cmd-star',
                kind: 'command' as const,
                label: activeNote.isStarred ? t("command.remove_current_note_from_favorites") : t("command.add_current_note_to_favorites"),
                icon: Star,
                combo: APP_SHORTCUTS.star,
                group: t("common.current_note"),
                run: () => void patchNote(activeNote.id, { isStarred: !activeNote.isStarred }),
            },
            ...(linterOn
                ? [
                    {
                        id: 'cmd-lint-note',
                        kind: 'command' as const,
                        label: t("linter.command.lint_note"),
                        icon: WandSparkles,
                        combo: APP_SHORTCUTS.lintNote,
                        group: t("common.current_note"),
                        run: () => void import('../../lib/linter/drive').then((drive) => drive.lintCurrentNote()),
                    },
                    {
                        id: 'cmd-lint-preview',
                        kind: 'command' as const,
                        label: t("linter.command.preview_note"),
                        icon: ScanSearch,
                        group: t("common.current_note"),
                        run: () => void import('../../lib/linter/drive').then((drive) => drive.previewCurrentNote()),
                    },
                    {
                        id: 'cmd-lint-paste-plain',
                        kind: 'command' as const,
                        label: t("linter.command.paste_plain"),
                        icon: Clipboard,
                        group: t("common.current_note"),
                        run: () => void import('../../lib/linter/drive').then((drive) => drive.pasteWithoutFormatting()),
                    },
                    {
                        id: 'cmd-lint-folder',
                        kind: 'command' as const,
                        label: t("linter.command.lint_folder"),
                        icon: WandSparkles,
                        group: t("common.current_note"),
                        run: () => void import('../../lib/linter/drive').then((drive) => drive.lintCurrentFolder()),
                    },
                    {
                        id: 'cmd-lint-ignore-note',
                        kind: 'command' as const,
                        label: t("linter.command.ignore_note"),
                        icon: EyeOff,
                        group: t("common.current_note"),
                        run: () => import('../../lib/linter/drive').then((drive) => drive.toggleIgnoreNote()),
                    },
                    {
                        id: 'cmd-lint-ignore-folder',
                        kind: 'command' as const,
                        label: t("linter.command.ignore_folder"),
                        icon: EyeOff,
                        group: t("common.current_note"),
                        run: () => import('../../lib/linter/drive').then((drive) => drive.toggleIgnoreFolder()),
                    },
                ]
                : []),
            {
                id: 'cmd-archive',
                kind: 'command' as const,
                label: activeNote.isArchived ? t("common.unarchive") : t("command.archive_current_note"),
                icon: Archive,
                group: t("common.current_note"),
                run: () => void patchNote(activeNote.id, { isArchived: !activeNote.isArchived }),
            },
            {
                id: 'cmd-share',
                kind: 'command' as const,
                label: t("command.share_current_note"),
                icon: Share2,
                group: t("common.current_note"),
                run: () => openPanel('share'),
            },
            {
                id: 'cmd-delete',
                kind: 'command' as const,
                label: t("command.move_the_current_note_to_trash"),
                icon: Trash2,
                group: t("common.current_note"),
                run: () => void deleteNote(activeNote.id),
            },
            {
                id: 'cmd-outline-copy',
                kind: 'command' as const,
                label: t("command.copy_outline_as_text"),
                icon: ListTree,
                group: t("common.current_note"),
                run: () => {
                    const headings = outlineHeadingsFor(activeNote.id);
                    if (headings.length === 0) {
                        toast({ title: t("command.outline_empty") });
                        return;
                    }
                    void navigator.clipboard.writeText(stringifyOutline(buildOutlineTree(headings), { numbering: false, indent: '\t' }));
                    toast({ title: t("command.outline_copied", { count: headings.length }), tone: 'success' });
                },
            },
            {
                id: 'cmd-outline-copy-numbered',
                kind: 'command' as const,
                label: t("command.copy_outline_numbered"),
                icon: ListTree,
                group: t("common.current_note"),
                run: () => {
                    const headings = outlineHeadingsFor(activeNote.id);
                    if (headings.length === 0) {
                        toast({ title: t("command.outline_empty") });
                        return;
                    }
                    void navigator.clipboard.writeText(stringifyOutline(buildOutlineTree(headings), { numbering: true, indent: '' }));
                    toast({ title: t("command.outline_copied", { count: headings.length }), tone: 'success' });
                },
            },
            {
                id: 'cmd-outline-focus-search',
                kind: 'command' as const,
                label: t("command.outline_focus_search"),
                icon: Search,
                group: t("common.interface"),
                run: () => { sendOutlineCommand('focus-search'); },
            },
            {
                id: 'cmd-outline-level-up',
                kind: 'command' as const,
                label: t("command.outline_level_up"),
                icon: ListTree,
                group: t("common.interface"),
                run: () => { sendOutlineCommand('level-up'); },
            },
            {
                id: 'cmd-outline-level-down',
                kind: 'command' as const,
                label: t("command.outline_level_down"),
                icon: ListTree,
                group: t("common.interface"),
                run: () => { sendOutlineCommand('level-down'); },
            },
            {
                id: 'cmd-outline-reset-level',
                kind: 'command' as const,
                label: t("command.outline_reset_level"),
                icon: ListTree,
                group: t("common.interface"),
                run: () => { sendOutlineCommand('reset-level'); },
            },
        ]
        : []),
    {
        id: 'cmd-layout-edit',
        kind: 'command',
        // The three layout commands share one prefix on purpose: the palette matches on the label, so a
        // reader who knows only the word for layout has to land on all three rather than on the one
        // whose name doubles as the inline-rendering toggle in the toolbar.
        label: t("command.layout_editor_only"),
        icon: Pencil,
        group: t("common.interface"),
        run: () => void updateSettings({ preview: { layout: 'live' } }),
    },
    {
        id: 'cmd-layout-split',
        kind: 'command',
        label: t("command.layout_split_view"),
        icon: Columns2,
        group: t("common.interface"),
        run: () => void updateSettings({ preview: { layout: 'split' } }),
    },
    {
        id: 'cmd-layout-preview',
        kind: 'command',
        label: t("command.layout_preview_only"),
        icon: Eye,
        group: t("common.interface"),
        run: () => void updateSettings({ preview: { layout: 'preview' } }),
    },
    {
        id: 'cmd-theme',
        kind: 'command',
        label: isDark ? t("command.switch_to_light_theme") : t("command.switch_to_dark_theme"),
        icon: isDark ? Sun : Moon,
        group: t("common.interface"),
        run: () => void updateSettings({ appearance: { theme: isDark ? 'light' : 'dark' } }),
    },
    {
        id: 'cmd-accent',
        kind: 'command',
        label: t("command.change_accent_color"),
        icon: Palette,
        group: t("common.interface"),
        run: () => openPanel('settings'),
    },
    {
        id: 'cmd-graph',
        kind: 'command',
        label: t("command.open_graph"),
        icon: Waypoints,
        combo: APP_SHORTCUTS.graph,
        group: t("common.interface"),
        run: () => openPanel('graph'),
    },
    {
        id: 'cmd-local-graph',
        kind: 'command',
        label: t("command.open_local_graph"),
        icon: Waypoints,
        group: t("common.interface"),
        run: () => { if (useUi.getState().activeNoteId) toggleLocalGraph(); },
    },
    {
        id: 'cmd-settings',
        kind: 'command',
        label: t("common.open_settings"),
        icon: Settings,
        combo: APP_SHORTCUTS.settings,
        group: t("command.commands"),
        run: () => openPanel('settings'),
    },
    {
        id: 'cmd-shortcuts',
        kind: 'command',
        label: t("command.keyboard_shortcuts"),
        icon: Keyboard,
        combo: APP_SHORTCUTS.shortcuts,
        group: t("command.commands"),
        run: () => openPanel('shortcuts'),
    },
    {
        id: 'cmd-export',
        kind: 'command',
        label: t("command.export_all_notes_zip"),
        icon: Download,
        group: t("command.commands"),
        run: () => void api.transfer.save('zip').catch((error) => {
            useUi.getState().toast({
                title: t("common.export_failed"),
                description: error instanceof Error ? error.message : String(error),
                tone: 'danger',
            });
        }),
    },
    {
        id: 'cmd-trash',
        kind: 'command',
        label: t("command.open_trash"),
        icon: Trash2,
        group: t("common.navigation"),
        run: () => openView('trash'),
    },
    {
        id: 'cmd-starred',
        kind: 'command',
        label: t("command.open_favorites"),
        icon: Star,
        group: t("common.navigation"),
        run: () => openView('starred'),
    },
    {
        id: 'cmd-pinned',
        kind: 'command',
        label: t("command.open_pinned"),
        icon: Pin,
        group: t("common.navigation"),
        run: () => openView('pinned'),
    },
    {
        id: 'cmd-email-inbox',
        kind: 'command',
        label: t("email.folder.inbox"),
        icon: Mail,
        group: t("app.tabs.email"),
        run: () => navigateToPath(appTab('email').path),
    },
    {
        id: 'cmd-email-compose',
        kind: 'command',
        label: t("email.compose.title_new"),
        icon: PenLine,
        group: t("app.tabs.email"),
        run: () => {
            const email = useEmailStore.getState()
            const account = email.accounts.find((entry) => entry.id === email.accountId) ?? email.accounts[0]
            navigateToPath(account
                ? `${emailFolderPath(account.id, 'inbox')}?compose=new`
                : appTab('email').path)
        },
    },
    {
        id: 'cmd-email-settings',
        kind: 'command',
        label: t("email.settings.title"),
        icon: Settings,
        group: t("app.tabs.email"),
        run: () => {
            const email = useEmailStore.getState()
            const account = email.accounts.find((entry) => entry.id === email.accountId) ?? email.accounts[0]
            if (account) navigateToPath(emailSettingsPath(account.id))
            else navigateToPath(appTab('email').path)
        },
    },
    {
        id: 'cmd-email-contacts',
        kind: 'command',
        label: t("email.contacts.title"),
        icon: ContactRound,
        group: t("app.tabs.email"),
        run: () => navigateToPath(emailContactsPath()),
    },
    ...(quickAddOn
        ? [
            {
                id: 'cmd-quickadd',
                kind: 'command' as const,
                label: t("quickadd.launcher_title"),
                icon: Zap,
                combo: APP_SHORTCUTS.quickadd,
                group: t("command.commands"),
                run: () => openPanel('quickadd'),
            },
        ]
        : []),
    // A choice flagged as a command is the one thing QuickAdd promises to run without opening
    // the list, and a renamed choice has to show its new name here the same second.
    ...(quickAddOn
        ? quickAddChoices
            .filter((choice) => choice.enabled && choice.asCommand && choice.type !== 'group')
            .flatMap((choice) => {
                const main = {
                    id: `cmd-quickadd-${choice.id}`,
                    kind: 'command' as const,
                    label: choice.name,
                    detail: t(`quickadd.type_${choice.type}` as MessageKey),
                    icon: Zap,
                    combo: choice.hotkey ?? undefined,
                    group: t("quickadd.group"),
                    run: () => void import('../../lib/quickadd/runner')
                        .then(({ runQuickAddChoice }) => runQuickAddChoice(choice.id)),
                }
                // The second entry asks which day the run counts from. A choice that already asks
                // every time has nothing left to offer, so it gets no twin: two commands that behave
                // the same way are one command too many in the palette.
                if (choice.pickDayCommand !== true || choice.dateOrigin === 'ask') return [main]
                return [main, {
                    ...main,
                    id: `cmd-quickadd-${choice.id}:pick-day`,
                    label: t('quickadd.command_pick_day', { name: choice.name }),
                    combo: undefined,
                    run: () => void import('../quickadd/pick-day')
                        .then(({ runChoiceWithChosenDay }) => runChoiceWithChosenDay(choice, {
                            sourceNoteId: activeNoteId ?? undefined,
                        })),
                }]
            })
        : []),
        ...templaterCommands(),
        ...assistantCommands(),
        ...chatCommands(),
        ...passwordCommands(),
    ]
}

/**
 * The assistant's own surfaces, reachable from the palette.
 *
 * The chat app is a container of its own, so every one of these is the same pair: the address that puts
 * that container up, and the view inside it. Written as a list rather than one command because a reader
 * who wants their task list should not have to land in the thread and then go looking for the tab.
 */
function assistantCommands(): AppCommand[] {
  const open = (view: AssistantView) => () => {
    navigateToPath(appTab('chat').path)
    useAssistant.getState().setView(view)
  }
  return [
    {
      id: 'assistant-chat',
      kind: 'command',
      label: t('assistant.view.chat'),
      group: t('command.group_assistant'),
      icon: MessageSquare,
      run: open('chat'),
    },
    {
      id: 'assistant-new',
      kind: 'command',
      label: t('assistant.chat.new'),
      group: t('command.group_assistant'),
      icon: SquarePen,
      run: () => {
        navigateToPath(appTab('chat').path)
        useAssistant.getState().setView('chat')
        void useAssistant.getState().newConversation()
      },
    },
    // The two scoped starts: they need something to be about, so they only appear while there is
    // something on screen to point at. The scope is pinned to a fresh thread rather than the open one,
    // because a chip is the record of what a thread was asked about.
    ...(useUi.getState().activeNoteId && useNotes.getState().notes[useUi.getState().activeNoteId!]
      ? [{
          id: 'assistant-about-note',
          kind: 'command' as const,
          label: t('assistant.scope.about_note'),
          group: t('command.group_assistant'),
          icon: Sparkles,
          run: () => startChatAboutNote(useUi.getState().activeNoteId!),
        },
        {
          id: 'assistant-suggest-meta',
          kind: 'command' as const,
          label: t('assistant.suggest.command'),
          group: t('command.group_assistant'),
          icon: Tags,
          run: () => void suggestNoteMeta(useUi.getState().activeNoteId!),
        }]
      : []),
    ...(useUi.getState().folderId
      ? [
          {
            id: 'assistant-about-folder',
            kind: 'command' as const,
            label: t('assistant.scope.about_folder'),
            group: t('command.group_assistant'),
            icon: FolderKanban,
            run: () => startChatAboutFolder(useUi.getState().folderId!),
          },
          {
            id: 'assistant-summarize-folder',
            kind: 'command' as const,
            label: t('assistant.folder_summary.command'),
            group: t('command.group_assistant'),
            icon: WandSparkles,
            run: () => void summarizeFolder(useUi.getState().folderId!),
          },
        ]
      : []),
    {
      id: 'assistant-research',
      kind: 'command',
      label: t('assistant.research.command'),
      group: t('command.group_assistant'),
      icon: Telescope,
      run: () => {
        // The topic is asked for here rather than taken from the composer: a research run costs several
        // turns, and it should start from a sentence the reader meant to spend them on.
        void prompt({
          title: t('assistant.research.topic_title'),
          description: t('assistant.research.topic_hint'),
          placeholder: t('assistant.research.topic_placeholder'),
          confirmLabel: t('assistant.research.start'),
        }).then((topic) => {
          if (topic) void startDeepResearch(topic)
        })
      },
    },
    {
      id: 'assistant-memory',
      kind: 'command',
      label: t('assistant.view.memory'),
      group: t('command.group_assistant'),
      icon: Brain,
      run: open('memory'),
    },
    {
      id: 'assistant-tasks',
      kind: 'command',
      label: t('assistant.view.tasks'),
      group: t('command.group_assistant'),
      icon: ListChecks,
      run: open('tasks'),
    },
    {
      id: 'assistant-projects',
      kind: 'command',
      label: t('assistant.projects.title'),
      group: t('command.group_assistant'),
      icon: FolderKanban,
      run: open('projects'),
    },
    {
      id: 'assistant-automations',
      kind: 'command',
      label: t('assistant.view.automations'),
      group: t('command.group_assistant'),
      icon: ListTree,
      run: open('automations'),
    },
    {
      id: 'assistant-skills',
      kind: 'command',
      label: t('assistant.view.skills'),
      group: t('command.group_assistant'),
      icon: BookMarked,
      run: open('skills'),
    },
    {
      id: 'assistant-settings',
      kind: 'command',
      label: t('assistant.view.settings'),
      group: t('command.group_assistant'),
      icon: Settings,
      run: () => {
        navigateToPath(appTab('chat').path)
        useAssistant.getState().setView('settings')
        // Read once the container is up: the panel shows what the server last said, and a reader who
        // opened the palette to change a model should not be looking at a stale list.
        void useAssistant.getState().loadSettings()
      },
    },
    ...useAssistant.getState().cursorCommands.filter((command) => command.enabled).map((command) => ({
      id: `cmd-cursor-${command.id}`,
      kind: 'command' as const,
      label: command.label,
      group: t('assistant.cursor_commands.title'),
      icon: WandSparkles,
      run: () => {
        const view = getActiveEditorView()
        const doc = view?.state.doc.toString() ?? ''
        const range = view?.state.selection.main
        const passage = range && !range.empty ? doc.slice(range.from, range.to) : doc
        const noteId = useUi.getState().activeNoteId
        const noteTitle = noteId ? useNotes.getState().notes[noteId]?.title ?? '' : ''
        runCursorCommand(command, passage, { id: noteId, title: noteTitle })
      },
    })),
  ]
}

/**
 * The chat's own actions, in the one registry everything else uses.
 *
 * The thread header and the composer row already do all of this by pressing, and the chords that answer
 * them live in `chat-shortcuts`; what was missing was a name for the action, so a reader who never learned
 * the key had no way to find out the app can do it. Nothing here is a second implementation — the switch
 * writes the same stored flag the chip writes, and the three things that belong to a mounted view are left
 * as an ask for it to take (`chat-intents`). A new conversation and the assistant's settings are already
 * registered above as `assistant-new` and `assistant-settings`, and are not written twice.
 */
function chatCommands(): AppCommand[] {
  const warn = (title: string) => useUi.getState().toast({ title, tone: 'warning' })
  const openChat = () => {
    navigateToPath(appTab('chat').path)
    useAssistant.getState().setView('chat')
  }
  return [
    {
      id: 'chat-find-in-thread',
      kind: 'command',
      label: t('assistant.chat.find'),
      icon: Search,
      combo: CHAT_SHORTCUTS.find,
      group: t('command.group_assistant'),
      run: () => {
        // Searching a thread that is not open would raise a find panel over nothing.
        if (!useAssistant.getState().activeId) {
          warn(t('command.chat_no_thread'))
          return
        }
        openChat()
        requestChatIntent('find')
      },
    },
    {
      id: 'chat-find-conversation',
      kind: 'command',
      label: t('assistant.chat.search'),
      icon: MessageSquare,
      group: t('command.group_assistant'),
      run: () => {
        openChat()
        requestChatIntent('conversation-search')
      },
    },
    {
      id: 'chat-stop-answer',
      kind: 'command',
      label: t('assistant.chat.stop'),
      icon: Square,
      combo: CHAT_SHORTCUTS.stop,
      group: t('command.group_assistant'),
      run: () => {
        const assistant = useAssistant.getState()
        // A reply another device is writing is shown here but is not this device's to interrupt, so the
        // answer to "stop" with nothing running is the reason it did nothing, rather than silence.
        if (!assistant.turn || assistant.turn.done) {
          warn(t('command.chat_nothing_to_stop'))
          return
        }
        assistant.stop()
      },
    },
    {
      id: 'chat-toggle-web-search',
      kind: 'command',
      label: t('command.chat_toggle_web_search'),
      icon: Globe,
      group: t('command.group_assistant'),
      // The same switch the composer's chip draws, read back off the store on every press.
      run: () => {
        const assistant = useAssistant.getState()
        assistant.setWebSearch(!assistant.webSearch)
      },
    },
    {
      id: 'chat-open-model',
      kind: 'command',
      label: t('command.chat_pick_model'),
      icon: Sparkles,
      group: t('command.group_assistant'),
      run: () => {
        const assistant = useAssistant.getState()
        const active = assistant.models.find((model) => model.enabled
          && model.purpose === 'chat'
          && model.id === assistant.settings?.activeModelId)
        // With nothing answering there is no picker to show, and that is the same way out the composer
        // takes: the settings screen, where the model is chosen.
        if (!active) {
          navigateToPath(appTab('chat').path)
          assistant.setView('settings')
          void assistant.loadSettings()
          return
        }
        openChat()
        requestChatIntent('model')
      },
    },
  ]
}

/**
 * Templater's own four surfaces.
 *
 * They are registered as a list rather than folded into the note-scoped block above, because each one has
 * something to say when there is no note: three of them refuse before the reader spends time choosing, and
 * the fourth is the only cursor jump in the app. None of them imports the engine — the chooser pulls
 * `run-shell.ts` when a template is picked, and the jump pulls `cursor-jump.ts` when the key is pressed,
 * which is what keeps the parser, `yaml` and the sandbox out of the chunk the first screen loads (plan
 * P11-5). Chords belong to the settings card that owns Templater hotkeys (P6-3), so no `combo` is claimed
 * here.
 */
function templaterCommands(): AppCommand[] {
    const group = t("templater.group");
    const ask = (open: () => void) => () => {
        // The note has to be there before a chooser is worth opening; the same rule is checked again by the
        // run itself, which is the side that cannot be sure the reader has not closed it since.
        if (requireOpenNote() === null) return;
        open();
    };
    return [
        {
            id: 'cmd-templater-insert',
            kind: 'command',
            label: t("templater.cmd.insert"),
            icon: CornerDownLeft,
            group,
            run: ask(() => openTemplaterPicker('insert')),
        },
        {
            id: 'cmd-templater-create',
            kind: 'command',
            label: t("templater.cmd.create"),
            icon: FilePlus2,
            group,
            run: () => openTemplaterPicker('create'),
        },
        {
            id: 'cmd-templater-replace',
            kind: 'command',
            label: t("templater.cmd.replace"),
            icon: Replace,
            group,
            run: ask(() => openTemplaterPicker('replace')),
        },
        {
            id: 'cmd-templater-jump-cursor',
            kind: 'command',
            label: t("templater.cmd.jump"),
            icon: ArrowRightToLine,
            group,
            run: () => void import('../templater/cursor-jump').then((module) => module.jumpToNextTemplaterCursor()),
        },
    ];
}

/**
 * The password vault's entries.
 *
 * The vault and the tools shell are imported on demand: reaching into the password store from here
 * would pull the strength evaluator and its dictionary into the palette's own chunk, which every
 * reader pays for the first time they press the palette shortcut.
 */
function passwordCommands(): AppCommand[] {
  const openVault = (view: 'all' | 'generator') => () => {
    navigateToPath('/tools')
    void import('../tools/store').then(({ useToolsStore }) => {
      useToolsStore.getState().setActiveSubmodule('password')
      useToolsStore.getState().setActivePasswordView(view)
    })
  }

  return [
    {
      id: 'cmd-password-open',
      kind: 'command',
      label: t('command.password_open'),
      detail: t('command.password_open_detail'),
      group: t('common.navigation'),
      icon: KeyRound,
      run: openVault('all'),
    },
    {
      id: 'cmd-password-generator',
      kind: 'command',
      label: t('command.password_generator'),
      detail: t('command.password_generator_detail'),
      group: t('common.navigation'),
      icon: Sparkles,
      run: openVault('generator'),
    },
    {
      id: 'cmd-password-lock',
      kind: 'command',
      label: t('command.password_lock'),
      detail: t('command.password_lock_detail'),
      group: t('common.navigation'),
      icon: Lock,
      run: () => {
        void import('../tools/password/store').then(({ usePasswordVaultStore }) => {
          usePasswordVaultStore.getState().lock()
          useUi.getState().toast({ title: t('command.password_locked'), tone: 'success' })
        })
      },
    },
  ]
}

/** One command by id, or null when nothing registers that id. */
export function findAppCommand(id: string): AppCommand | null {
  const wanted = id.trim()
  return appCommands().find((entry) => entry.id === wanted) ?? null
}

/**
 * Run a command by id without opening the palette, optionally handing it the line it reads. The
 * three refusals are reported rather than swallowed, because a caller in an automation chain has to
 * say why nothing happened.
 */
export function runAppCommand(id: string, input?: string): { ok: true } | { ok: false; reason: 'unavailable' } {
  const command = findAppCommand(id)
  if (!command) return { ok: false, reason: 'unavailable' }
  command.run(input)
  return { ok: true }
}
