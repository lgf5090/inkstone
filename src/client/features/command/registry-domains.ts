/** Command registration for assistant, chat, templates, and passwords. */
import { Globe, ListTree, Settings, Square, SquarePen, Sparkles, Tags, Telescope, WandSparkles, Search, ListChecks, BookMarked, Brain, FolderKanban, MessageSquare, CornerDownLeft, FilePlus2, Replace, ArrowRightToLine, KeyRound, Lock } from 'lucide-react'
import { t } from '../../lib/i18n'
import { getActiveEditorView } from "@/editor/commands"
import { openTemplaterPicker } from "@/features/templater/picker-request"
import { requireOpenNote } from "@/features/templater/editor-surface"
import { useNotes } from '../../store/notes'
import { navigateToPath } from '../../lib/app-history'
import { appTab } from "@/features/shell/app-tabs"
import { useAssistant, type AssistantView } from "@/features/chat/assistant-store"
import { runCursorCommand } from "@/features/chat/cursor-commands"
import { CHAT_SHORTCUTS } from "@/features/chat/chat-shortcuts"
import { requestChatIntent } from "@/features/chat/chat-intents"
import { startChatAboutFolder, startChatAboutNote } from "@/features/chat/start-chat"
import { summarizeFolder } from "@/features/chat/folder-summary"
import { suggestNoteMeta } from "@/features/chat/note-suggestions"
import { startDeepResearch } from "@/features/chat/deep-research"
import { prompt } from '../../components/overlay'
import { useUi } from '../../store/ui'
import type { AppCommand } from './registry-support'
/**
 * The assistant's own surfaces, reachable from the palette.
 *
 * The chat app is a container of its own, so every one of these is the same pair: the address that puts
 * that container up, and the view inside it. Written as a list rather than one command because a reader
 * who wants their task list should not have to land in the thread and then go looking for the tab.
 */
export function assistantCommands(): AppCommand[] {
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
export function chatCommands(): AppCommand[] {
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
export function templaterCommands(): AppCommand[] {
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
            run: () => void import("@/features/templater/cursor-jump").then((module) => module.jumpToNextTemplaterCursor()),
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
export function passwordCommands(): AppCommand[] {
  const openVault = (view: 'all' | 'generator') => () => {
    navigateToPath('/tools')
    void import("@/features/tools/store").then(({ useToolsStore }) => {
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
        void import("@/features/tools/password/store").then(({ usePasswordVaultStore }) => {
          usePasswordVaultStore.getState().lock()
          useUi.getState().toast({ title: t('command.password_locked'), tone: 'success' })
        })
      },
    },
  ]
}
