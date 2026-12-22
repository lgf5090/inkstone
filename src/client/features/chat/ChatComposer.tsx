/** Empty conversation prompt, context bar, and chat composer components. */
import { type ClipboardEvent as ReactClipboardEvent, type DragEvent as ReactDragEvent, type KeyboardEvent, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, FolderOpen, Paperclip, Settings2, Square, Sparkles, X } from 'lucide-react'
import { SEARCH_NATIVE_PROTOCOLS, looksLikeSearchTool, mcpToolModeFor, webSearchConfigured } from '@shared/assistant'
import { webSearchEngineFor } from '@shared/web-search-engines'
import { t } from '../../lib/i18n'
import { modelOptionLabel } from './assistant-settings-shared'
import { isImeComposing } from '../../lib/ime'
import { Button, Divider, IconButton } from '../../components/primitives'
import { prompt } from '../../components/overlay'
import { api } from '../../lib/api'
import { cn } from '../../lib/cn'

import { reasoningOptions } from './model-reasoning'
import { AttachmentStrip, CHAT_FOLDER_PICKER_ATTRS, chatAttachmentAccept } from './ChatAttachments'
import { detectTrigger, filterRows, TOOL_TRIGGER_ROWS, TriggerPanel, TurnPinRow, type ActiveTrigger, type TriggerRow } from './ComposerTriggers'
import { ApprovalMenu, ControlChip, ContextMenu, ModelMenu, NotePicker, PlusMenu, ProjectMenu, ReasoningMenu, WebSearchMenu, VoiceButton } from './ComposerControls'
import { useUi } from '../../store/ui'
import { useNotes } from '../../store/notes'
import { attachmentTargetOf, chatModels, PASTE_FILE_MIN_CHARS, useAssistant, type AssistantView } from './assistant-store'
import { MultiModelMenu } from './MultiModelView'
import { useMultiModel } from './multi-model-store'
import { draftScope } from './chat-draft'
import { formatNoteMention } from './note-refs'
import { FOLDER_DRAG_TYPE, isNoteDrag, readDraggedNoteIds } from '../../lib/note-drag'
import { modelReasoning } from './model-reasoning'
import { CHAT_SHORTCUTS, isChatShortcut } from './chat-shortcuts'
import { QUICK_SKILL_KEYS, fillSkillVariables } from './ChatViewSupport'

import { ContextStrip } from './chat-composer-parts'
export { ContextStrip, EmptyChat, hourGreeting } from './chat-composer-parts'
import { useChatComposerDraft } from './use-chat-composer-draft'

/**
 * The box a reader asks in.
 *
 * Exported because the notebook's docked panel asks the same way the chat tab does: one composer, so a
 * model chip, a `/` pin or an attachment behaves identically wherever the reader happens to be typing.
 * The two things that cannot be shared are the surfaces the "manage" entries open — the dock has no
 * assistant tabs of its own, so it is handed a way out instead.
 */
export const ChatComposer = memo(function ChatComposer({
  streaming,
  sendOnEnter,
  onSend,
  onStop,
  disabled,
  onManage,
  modelPickerRequest = 0,
}: {
  streaming: boolean
  sendOnEnter: boolean
  /** Answers false when the request never left this device, so the words can be handed back. */
  onSend: (text: string) => Promise<boolean> | void
  onStop: () => void
  disabled?: boolean
  onManage?: (view: AssistantView) => void
  /** How many times the palette has asked for the model picker; the picker spends it. */
  modelPickerRequest?: number
}) {
  const activeId = useAssistant((state) => state.activeId)
  const ephemeral = useAssistant((state) => state.ephemeral)
  const draftScopeId = draftScope(activeId, ephemeral)
  const ref = useRef<HTMLTextAreaElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  // Only the disabled "no model" chip needs an anchor of its own: the menu variant brings its own.
  const modelChipRef = useRef<HTMLButtonElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLInputElement>(null)
  const { value, setValue } = useChatComposerDraft(draftScopeId, ref)
  const pending = useAssistant((state) => state.pending)
  const attachFiles = useAssistant((state) => state.attachFiles)
  const attachUrl = useAssistant((state) => state.attachUrl)
  const attachPastedText = useAssistant((state) => state.attachPastedText)
  const dropAttachment = useAssistant((state) => state.dropAttachment)
  const retryAttachment = useAssistant((state) => state.retryAttachment)
  const models = useAssistant((state) => state.models)
  const providers = useAssistant((state) => state.providers)
  const projects = useAssistant((state) => state.projects)
  const conversations = useAssistant((state) => state.conversations)
  const setConversationProject = useAssistant((state) => state.setConversationProject)
  const settings = useAssistant((state) => state.settings)
  const activeProjectId = activeId
    ? conversations.find((conversation) => conversation.id === activeId)?.projectId ?? null
    : null
  const queued = useAssistant((state) => state.queued)
  const removeQueued = useAssistant((state) => state.removeQueued)
  const activateModel = useAssistant((state) => state.activateModel)
  const updateModel = useAssistant((state) => state.updateModel)
  const saveSettings = useAssistant((state) => state.saveSettings)
  const setView = useAssistant((state) => state.setView)
  // Where a "manage" entry goes: the assistant's own tab when the composer is drawn inside it, and
  // whatever the host offers when it is not.
  const manage = onManage ?? setView
  const [pickingNote, setPickingNote] = useState(false)
  const [pinningNote, setPinningNote] = useState(false)
  const [trigger, setTrigger] = useState<ActiveTrigger | null>(null)
  const [triggerRows, setTriggerRows] = useState<TriggerRow[]>([])
  const [triggerIndex, setTriggerIndex] = useState(0)
  const [triggerBusy, setTriggerBusy] = useState(false)
  const [triggerFailure, setTriggerFailure] = useState<string | null>(null)
  // Every keystroke asks again, and the answers come back in whatever order the network chose. Each lookup
  // stamps itself with the number it was asked under, so an older response cannot write the panel a newer
  // query did not ask for — nor clear the loading flag a request still in flight owns.
  const triggerRequest = useRef(0)
  const turnTools = useAssistant((state) => state.turnTools)
  const turnScopes = useAssistant((state) => state.turnScopes)
  const addTurnTool = useAssistant((state) => state.addTurnTool)
  const dropTurnTool = useAssistant((state) => state.dropTurnTool)
  const addTurnScope = useAssistant((state) => state.addTurnScope)
  const applySkill = useAssistant((state) => state.applySkill)
  const dropTurnScope = useAssistant((state) => state.dropTurnScope)
  const toast = useUi((state) => state.toast)
  // Translated at render, so a reader who switches language sees the new words without a reload.
  // Their own saved skills come first; the built-in openers are the empty library's fallback.
  const savedSkills = useAssistant((state) => state.skills)
  const loadSkills = useAssistant((state) => state.loadSkills)
  useEffect(() => { void loadSkills() }, [loadSkills])
  const quickSkills = useMemo(
    () => (savedSkills.length
      ? savedSkills.map((skill) => ({ id: skill.id, label: skill.title, text: skill.content, skill }))
      : QUICK_SKILL_KEYS.map((key, index) => ({ id: String(index), label: t(key) }))),
    [savedSkills],
  )
  // Only a model the reader marked as answering chat belongs in the picker; an embedding endpoint is
  // not a thing to hold a conversation with.
  const enabled = models.filter((model) => model.enabled && model.purpose === 'chat')
  const active = enabled.find((model) => model.id === settings?.activeModelId) ?? null
  // What the "add file" dialog may offer. A recording is on this list only while the model the reader is
  // standing on, on the wire `modelWire` picks for it, would really receive the bytes — the same question
  // `attachFiles` refuses on, asked before the picker is raised rather than after the file is picked.
  const attachmentAccept = useMemo(
    () => chatAttachmentAccept(attachmentTargetOf(models, providers, settings?.activeModelId ?? null)),
    [models, providers, settings?.activeModelId],
  )
  // The chip lists the levels the answering model's own service has rather than a fixed five, so a model
  // that can only be switched on and off is not offered three depths nothing will read.
  const activeReasoning = useMemo(
    () => (active ? modelReasoning(active, providers.find((entry) => entry.id === active.providerId) ?? null) : null),
    [active, providers],
  )
  const uploading = pending.some((entry) => entry.status === 'uploading')

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`
  }, [value])

  const submit = () => {
    const text = value.trim()
    if ((!text && !pending.length) || disabled || uploading) return
    // A turn that is already running takes the words as the next turn instead of refusing them. A queued
    // turn carries no files (the queue holds text and a model id), so a draft with attachments keeps
    // waiting for the running turn rather than sending its words and silently leaving the files behind.
    if (streaming && (!text || pending.length)) return
    setValue('')
    // A turn the worker never took hands the whole draft back: the store returns the attachments and the
    // chips, and this box owns the words. Refused and stopped-before-the-first-frame are the same thing
    // from here — `send` answers false for both — so one criterion covers them.
    //
    // The merge, not a replace: a reader who went on typing while waiting keeps those words too, and the
    // refused question goes back above them rather than being thrown away.
    void Promise.resolve(onSend(text)).then((accepted) => {
      if (accepted !== false) return
      setValue((current) => (current.trim() ? `${text}\n\n${current}` : text))
    })
  }

  /** The panel answers the keyboard before the box does: Enter picks a row, it must not send the message. */
  const onTriggerKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!trigger) return false
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // With nothing to pick the key belongs to the text box: wrapping against an empty list would put
      // NaN in the index, and Enter would then look up no row and step out of a trigger the reader was
      // still typing into.
      if (!triggerRows.length) return false
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setTriggerIndex((current) => (current + step + triggerRows.length) % triggerRows.length)
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      setTrigger(null)
      setTriggerRows([])
      return true
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      // An IME commit is not a pick: the keystroke belongs to the input method.
      if (event.nativeEvent.isComposing) return false
      event.preventDefault()
      const row = triggerRows[triggerIndex]
      // Nothing to pick: the first Enter only steps out of the trigger, so a half-typed `@…` never
      // rides along into a message the reader meant to send. The second Enter sends.
      if (row) pickTriggerRow(row)
      setTrigger(null)
      setTriggerRows([])
      return true
    }
    return false
  }

  const webSearch = useAssistant((state) => state.webSearch)
  const setWebSearch = useAssistant((state) => state.setWebSearch)
  const multiLayout = useMultiModel((state) => state.layout)
  const multiModels = useMemo(() => chatModels(models), [models])
  const multiHint = multiModels.length ? t('assistant.panes.hint') : t('assistant.panes.need_model')
  const mcpCatalog = useAssistant((state) => state.mcpCatalog)
  const mcpServers = useAssistant((state) => state.mcpServers)
  const loadMcp = useAssistant((state) => state.loadMcp)
  // Which of the three channels the runner can actually resolve for this model, or none. Read here rather
  // than inside the chip so the chip stays a switch and not a policy: the vendor's own search on this
  // protocol, the built-in tool against an engine the reader configured, or a search-capable remote tool.
  // A protocol that is OpenAI-compatible with an engine set was reported dead here, so the reader saw a
  // disabled control on a turn that would in fact have searched.
  // Whether a key is stored for the engine in these settings. The server answers this and rides it out with
  // the settings themselves, because the key is deliberately not a setting and this view cannot look for it.
  const searchKeyStored = settings?.webSearchKeyStored === true
  const webSearchChannel = useMemo(() => {
    const protocol = providers.find((entry) => entry.id === active?.providerId)?.protocol
    if (protocol && SEARCH_NATIVE_PROTOCOLS.has(protocol)) return 'native' as const
    // The built-in tool is a read tool: with that class switched off the turn cannot be handed it.
    if (settings && settings.toolModes.read !== 'off' && webSearchConfigured(settings, searchKeyStored)) return 'engine' as const
    const searcher = mcpServers.some((server) => server.enabled
      && (mcpCatalog.find((entry) => entry.serverId === server.id)?.tools ?? []).some((tool) => looksLikeSearchTool(tool.name)
        // A tool the reader switched off at the server is not on the table for the model either.
        && mcpToolModeFor(server, tool.remoteName) !== 'off'))
    return searcher ? ('mcp' as const) : null
  }, [providers, active, settings, searchKeyStored, mcpServers, mcpCatalog])
  // The disabled reason names the door the reader can still open, so a dead chip is a setting to change.
  // Three dead ends are told apart here because only one of them is fixed by the same place: an engine that
  // was never chosen, an engine chosen but waiting for the reader's key, and an engine that is ready while
  // its tool class is switched off. Naming the address box would point a reader at a control the settings
  // screen draws only for the self-hosted engine.
  const webSearchReason = !settings || !webSearchConfigured(settings, searchKeyStored)
    ? (settings && webSearchEngineFor(settings.webSearchEngine).requiresKey
      ? t('assistant.search.unavailable_no_key')
      : t('assistant.search.unavailable_engine'))
    : t('assistant.search.unavailable_read_off')

  /** Rows for the trigger the caret is inside. `@` asks the server; the other two filter locally. */
  const loadTriggerRows = async (next: ActiveTrigger) => {
    const request = ++triggerRequest.current
    // Whether this is still the lookup the reader is waiting for. A response that lost the race writes
    // nothing — not its rows, and not the end of the loading flag a newer request is still holding.
    const current = () => triggerRequest.current === request
    setTriggerIndex(0)
    setTriggerFailure(null)
    if (next.sigil === '/') {
      // A server that has not been listed yet is awaited rather than skipped: showing the built-ins alone
      // would read as if the reader's own tools had disappeared.
      const offered = mcpServers.filter((server) => server.enabled && server.toolMode !== 'off')
      const pending = offered.length > 0 && mcpCatalog.length === 0
      setTriggerBusy(pending)
      if (pending) {
        try {
          await loadMcp()
        } catch (error) {
          if (current()) setTriggerFailure(error instanceof Error ? error.message : t('assistant.toast.failed'))
          return
        } finally {
          if (current()) setTriggerBusy(false)
        }
      }
      if (!current()) return
      // The reader's own MCP tools sit beside the built-in ones, marked by their namespaced name so the
      // row says which server it came from. A tool switched off in settings, or one on a server that is off
      // or only asks, is not pinned here either: the pin would name a tool the turn never offers.
      const catalog = useAssistant.getState().mcpCatalog
      const external: TriggerRow[] = offered
        .flatMap((server) => (catalog.find((entry) => entry.serverId === server.id)?.tools ?? [])
          .filter((tool) => mcpToolModeFor(server, tool.remoteName) !== 'off'))
        .map((tool) => ({
          id: tool.name,
          label: tool.name,
          hint: tool.description.slice(0, 40),
        }))
      const skillRows: TriggerRow[] = savedSkills.map((skill) => ({
        id: skill.id,
        label: skill.title || t('assistant.skills.untitled'),
        hint: t('assistant.trigger.skill'),
        kind: 'skill' as const,
      }))
      const commandRows: TriggerRow[] = [
        { id: 'compact-context', label: t('assistant.chat.compact'), hint: t('assistant.chat.compact_hint'), kind: 'command' as const },
      ]
      setTriggerRows(filterRows([...commandRows, ...TOOL_TRIGGER_ROWS, ...skillRows, ...external], next.query))
      setTriggerBusy(false)
      return
    }
    setTriggerBusy(true)
    try {
      if (next.sigil === '#') {
        const [tags, folders] = await Promise.all([api.tags.list(), api.folders.list()])
        const rows: TriggerRow[] = [
          ...tags.tags.map((tag) => ({ id: tag.id, label: `#${tag.name}`, kind: 'tag' as const })),
          ...folders.folders.map((folder) => ({ id: folder.id, label: folder.name, kind: 'folder' as const })),
        ]
        if (current()) setTriggerRows(filterRows(rows, next.query.replace(/^#/, '')))
      } else {
        const found = await api.search(next.query || t('assistant.attach.note_prompt'), 8)
        // One sigil, four kinds: a note becomes a citation, a folder narrows what the turn may read, an
        // Agent sets where the thread is filed, a model is switched for the next answer. They share the
        // picker because the reader is naming one thing the turn should be about.
        const needle = next.query.toLocaleLowerCase()
        const folders = useNotes.getState().folders
          .filter((folder) => !needle || folder.name.toLocaleLowerCase().includes(needle))
          .slice(0, 4)
          .map((folder) => ({ id: folder.id, label: folder.name, hint: t('assistant.trigger.folder'), kind: 'folder' as const }))
        const agents = useAssistant.getState().projects
          .filter((agent) => !needle || agent.name.toLocaleLowerCase().includes(needle))
          .slice(0, 4)
          .map((agent) => ({ id: agent.id, label: agent.name, hint: t('assistant.trigger.agent'), kind: 'agent' as const }))
        const listedModels = chatModels(useAssistant.getState().models)
        const providers = useAssistant.getState().providers
        const modelRows = listedModels
          .filter((model) => !needle || modelOptionLabel(model, listedModels, providers).toLocaleLowerCase().includes(needle))
          .slice(0, 4)
          .map((model) => ({ id: model.id, label: modelOptionLabel(model, listedModels, providers), hint: t('assistant.trigger.model'), kind: 'model' as const }))
        const notes = found.results.map((hit) => ({ id: hit.note.id, label: hit.note.title || t('assistant.trigger.untitled') }))
        // The note search has already matched the words; only the three local lists need the same filter,
        // or a row the server found would be dropped because its title does not repeat the query.
        if (current()) setTriggerRows([...notes, ...filterRows([...folders, ...agents, ...modelRows], next.query)].slice(0, 8))
      }
    } catch (error) {
      if (current()) {
        setTriggerRows([])
        setTriggerFailure(error instanceof Error ? error.message : t('assistant.toast.failed'))
      }
    } finally {
      if (current()) setTriggerBusy(false)
    }
  }

  const onTextChange = (next: string, caret: number) => {
    setValue(next)
    const found = detectTrigger(next, caret)
    setTrigger(found)
    if (found) void loadTriggerRows(found)
    else {
      setTriggerRows([])
      setTriggerFailure(null)
    }
  }

  /** Splice the trigger token out, then apply what the reader chose. */
  const pickTriggerRow = (row: TriggerRow) => {
    if (!trigger) return
    const caret = ref.current?.selectionStart ?? value.length
    const head = value.slice(0, trigger.start)
    const tail = value.slice(caret)
    const gap = tail === '' || tail.startsWith(' ') ? '' : ' '
    if (trigger.sigil === '@') {
      if (row.kind === 'folder' || row.kind === 'agent' || row.kind === 'model') {
        setValue(`${head}${tail.replace(/^ /, '')}`)
        setTrigger(null)
        setTriggerRows([])
        if (row.kind === 'folder') addTurnScope({ kind: 'folder', id: row.id, name: row.label })
        else if (row.kind === 'agent') {
          if (activeId) void setConversationProject(activeId, row.id)
        } else {
          void activateModel(row.id)
        }
        ref.current?.focus()
        return
      }
      // The id rides inside the link, not the title alone: two notes of one title, or a note renamed
      // after this turn was written, would otherwise point the model at a document the reader never
      // picked. See `formatNoteMention`.
      setValue(`${head}${formatNoteMention(row.id, row.label)}${gap}${tail}`)
      setTrigger(null)
      setTriggerRows([])
      return
    }
    if (trigger.sigil === '/') {
      if (row.kind === 'command' && row.id === 'compact-context') {
        if (!activeId) return
        setValue(`${head}${tail.replace(/^ /, '')}`)
        setTrigger(null)
        setTriggerRows([])
        void api.assistant.compactConversation(activeId)
          .then(() => {
            toast({ title: t('assistant.chat.compacted'), tone: 'success' })
            void useAssistant.getState().openConversation(activeId)
          })
          .catch((error: unknown) => {
            toast({ title: error instanceof Error ? error.message : t('assistant.toast.failed'), tone: 'danger' })
          })
        return
      }
      if (row.kind === 'skill') {
        const skill = savedSkills.find((entry) => entry.id === row.id)
        if (!skill) return
        setValue(`${head}${skill.content}${gap}${tail}`)
        applySkill(skill)
      } else {
        addTurnTool(row.id)
        setValue(`${head}${tail.replace(/^ /, '')}`)
      }
    } else {
      addTurnScope({ kind: row.kind === 'folder' ? 'folder' : 'tag', id: row.id, name: row.label.replace(/^#/, '') })
      setValue(`${head}${tail.replace(/^ /, '')}`)
    }
    setTrigger(null)
    setTriggerRows([])
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // The trigger panel answers Escape and the arrows first: a half-typed `@` is closed, not stopped.
    if (onTriggerKey(event)) return
    // A composition owns every bare key, Escape included: there the key drops a candidate, and stopping
    // an answer while the reader is still typing a question would be the app acting on the wrong key.
    if (isImeComposing(event)) return
    // Escape is the reader's way out of a reply that is taking too long, and the composer is where they
    // are looking when they press it. With no reply running it keeps its other meaning, so the section's
    // own Escape handling (closing the find panel) still receives it.
    if (isChatShortcut(event.nativeEvent, 'stop', settings?.shortcuts)) {
      if (!streaming) return
      event.preventDefault()
      event.stopPropagation()
      onStop()
      return
    }
    if (event.key !== 'Enter') return
    // Which of the two chords asks the question follows the reader's own setting, and both spellings come
    // out of the table the overview prints — so the panel cannot say a key the box no longer answers to.
    const sendChord = sendOnEnter ? CHAT_SHORTCUTS.send : CHAT_SHORTCUTS.newLine
    if (event.shiftKey === sendChord.includes('shift')) {
      event.preventDefault()
      submit()
    }
  }

  const onPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files]
    const text = event.clipboardData.getData('text')
    // A pasted address is a reference, not a paragraph: the reader who copies a URL into the box means
    // "read this page", and the worker already knows how to fetch it safely. A message that merely
    // contains a URL keeps its text.
    const soleUrl = text.trim()
    if (!files.length && /^https?:\/\/\S+$/i.test(soleUrl) && soleUrl.length <= 2_048) {
      event.preventDefault()
      void attachUrl(soleUrl)
      return
    }
    const asFile = !files.length && text.length >= PASTE_FILE_MIN_CHARS
    // The decision has to be made before the handler returns: once the browser has pasted, calling
    // preventDefault is a no-op and the reader gets the wall of text next to the file.
    if (files.length || asFile) event.preventDefault()
    if (files.length) {
      void attachFiles(files)
      return
    }
    if (!asFile) return
    void attachPastedText(text).then((attached) => {
      if (attached) toast({ title: t('assistant.attach.pasted_as_file'), tone: 'success' })
    })
  }

  const takeFiles = (input: HTMLInputElement | null) => {
    const picked = input?.files ? [...input.files] : []
    if (input) input.value = ''
    if (picked.length) void attachFiles(picked)
  }

  /**
   * Raise the composer's own `#` picker from a scope chip.
   *
   * The chip says what the turn is limited to; the picker is the control that changes it, so a press hands
   * the reader back to the door rather than opening a settings page somewhere else.
   */
  const openScopes = () => {
    const box = ref.current
    if (!trigger || trigger.sigil !== '#') {
      const head = value && !/\s$/.test(value) ? `${value} ` : value
      const next = `${head}#`
      onTextChange(next, next.length)
      if (box) {
        box.focus()
        // The caret belongs on the token the panel is filtering with, or the next keystroke is typed at
        // the start of the box and the panel closes again.
        box.setSelectionRange(next.length, next.length)
      }
      return
    }
    box?.focus()
  }

  /**
   * A note or folder dropped on the box becomes a chip, not a file.
   *
   * The notebook's own rails already drag notes and folders around, so the gesture arrives here for free —
   * and what a reader means by dropping a note on the composer is "answer from this", which is a scope
   * chip rather than a copy of its bytes. A title the vault no longer holds is skipped: a chip naming a
   * note that cannot be read is a promise the turn would break.
   */
  const pinDragged = (event: ReactDragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes('Files')) return false
    const notes = readDraggedNoteIds(event)
    if (notes.length) {
      event.preventDefault()
      const known = useNotes.getState().notes
      for (const id of notes) {
        const note = known[id]
        if (note && !note.deletedAt) addTurnScope({ kind: 'note', id, name: note.title || t('assistant.trigger.untitled') })
      }
      return true
    }
    const folderId = event.dataTransfer.getData(FOLDER_DRAG_TYPE)
    if (folderId) {
      event.preventDefault()
      const folder = useNotes.getState().folders.find((entry) => entry.id === folderId)
      if (folder) addTurnScope({ kind: 'folder', id: folderId, name: folder.name })
      return true
    }
    return false
  }

  return (
    <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 pb-3 pt-2.5 md:px-6">
      <div className="mx-auto w-full max-w-[720px]">
        {trigger && (triggerFailure ? (
          <div role="alert" className="mb-1 flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--danger)] bg-[var(--bg-surface)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
            <span className="min-w-0 flex-1 break-words">{t('assistant.toast.failed')}{triggerFailure ? `: ${triggerFailure}` : ''}</span>
            <Button size="sm" variant="secondary" onClick={() => { if (trigger) void loadTriggerRows(trigger) }}>
              {t('common.retry')}
            </Button>
          </div>
        ) : (
          <TriggerPanel
            sigil={trigger.sigil}
            rows={triggerRows}
            activeIndex={triggerIndex}
            busy={triggerBusy}
            onHover={setTriggerIndex}
            onPick={pickTriggerRow}
          />
        ))}
        {queued.length > 0 && (
          <div role="status" className="mb-1 flex flex-wrap items-center gap-1 px-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            <span>{t('assistant.chat.queue_waiting', { count: queued.length })}</span>
            {queued.map((entry) => (
              <span key={entry.id} className="inline-flex max-w-[220px] items-center gap-1 rounded-[var(--r-full)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] py-0.5 pl-2 pr-0.5">
                <span className="truncate">{entry.text}</span>
                <button
                  type="button"
                  aria-label={t('assistant.chat.queue_remove')}
                  onClick={() => removeQueued(entry.id)}
                  className="ink-tap-pad flex size-4 shrink-0 items-center justify-center rounded-full hover:text-[var(--danger)]"
                >
                  <X size={9} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div
          ref={boxRef}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files') || isNoteDrag(event) || event.dataTransfer.types.includes(FOLDER_DRAG_TYPE)) {
              event.preventDefault()
            }
          }}
          onDrop={(event) => {
            if (pinDragged(event)) return
            const dropped = [...event.dataTransfer.files]
            if (!dropped.length) return
            event.preventDefault()
            void attachFiles(dropped)
          }}
          className={cn(
            'flex flex-col rounded-[var(--r-xl)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5',
            'shadow-[var(--shadow-sm)]',
            'transition-[border-color,box-shadow] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
            'focus-within:border-[var(--accent)] focus-within:shadow-[var(--shadow-ring)]',
          )}
        >
          <AttachmentStrip items={pending} onRemove={(localId) => void dropAttachment(localId)} onRetry={(localId) => void retryAttachment(localId)} />
          <TurnPinRow tools={turnTools} scopes={turnScopes} onDropTool={dropTurnTool} onDropScope={dropTurnScope} onOpenScopes={openScopes} />
          <ContextStrip />
          <textarea
            ref={ref}
            rows={1}
            value={value}
            onChange={(event) => onTextChange(event.target.value, event.target.selectionStart ?? event.target.value.length)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            maxLength={16_000}
            aria-describedby="ink-composer-count"
            aria-label={t('assistant.chat.placeholder')}
            placeholder={t('assistant.chat.placeholder')}
            className={cn(
              'max-h-[180px] min-h-[38px] w-full resize-none bg-transparent px-2 py-2 text-[length:var(--text-13-5)] leading-relaxed',
              'text-[var(--text-primary)] placeholder:text-[var(--text-quaternary)] focus:outline-none',
            )}
          />
          <span
            id="ink-composer-count"
            className="block px-2 text-right text-[length:var(--text-11)] tabular-nums text-[var(--text-quaternary)]"
          >
            {t('assistant.chat.character_count', { count: value.length, max: 16_000 })}
          </span>
          {/* The row is icons only: five settings, the two ways in for an attachment, dictation and send all
              share a phone's width, so nothing here carries a word. */}
          <div className="flex min-w-0 flex-wrap items-center gap-0.5 px-0.5 pt-0.5">
            <PlusMenu
              skills={quickSkills}
              onFiles={() => fileRef.current?.click()}
              onFolder={() => folderRef.current?.click()}
              onUrl={() => {
                void prompt({ title: t('assistant.attach.url_prompt'), placeholder: 'https://' }).then(async (url) => {
                  if (url?.trim()) await attachUrl(url.trim())
                })
              }}
              onNote={() => setPickingNote(true)}
              onPinNote={() => setPinningNote(true)}
              onSkill={(row) => {
                void (async () => {
                  const text = await fillSkillVariables(row.text ?? row.label)
                  if (text === null) return
                  setValue((current) => (current.trim() ? `${current.trim()}\n${text}` : text))
                  // A saved skill is a standing arrangement, so its words arrive with the turn it was
                  // written for: the chips below the box change, which is what says the change happened.
                  if (row.skill) applySkill(row.skill)
                })()
              }}
              onManageSkills={() => manage('skills')}
            />
            <IconButton label={t('assistant.attach.add_file')} size="sm" onClick={() => fileRef.current?.click()} className="size-7 rounded-[var(--r-md)]">
              <Paperclip size={14} />
            </IconButton>
            {/* A different icon from the clip beside it on purpose: the clip puts a file into this
                one turn, this one opens everything the chat has ever been sent. */}
            <IconButton label={t('attachments.manage')} size="sm" onClick={() => useUi.getState().setAttachmentHub('chat')} className="size-7 rounded-[var(--r-md)]">
              <FolderOpen size={14} />
            </IconButton>
            <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-0.5">
              {activeId && (
                <ProjectMenu
                  projects={projects}
                  value={activeProjectId}
                  disabled={streaming}
                  onPick={(projectId) => void setConversationProject(activeId, projectId)}
                />
              )}
              {settings && (
                <ApprovalMenu
                  mode={settings.toolModes.destructive}
                  onChange={(next) => void saveSettings({ toolModes: { ...settings.toolModes, destructive: next } })}
                />
              )}
              {active && (
                <>
                  <ReasoningMenu
                    value={active.reasoning}
                    rungs={activeReasoning ? reasoningOptions(activeReasoning, active.reasoning) : [active.reasoning]}
                    disabled={active.reasoning === 'off'}
                    onChange={(next) => void updateModel(active.id, { reasoning: next })}
                  />
                  <ContextMenu
                    value={active.contextTokens}
                    onPick={(tokens) => void updateModel(active.id, { contextTokens: tokens })}
                  />
                  <WebSearchMenu value={webSearch} onChange={setWebSearch} available={webSearchChannel !== null} reason={webSearchReason} />
                  <MultiModelMenu
                    layout={multiLayout}
                    disabled={!multiModels.length || streaming}
                    hint={multiHint}
                  />
                </>
              )}
              {active ? (
                <ModelMenu
                  models={enabled}
                  activeId={settings?.activeModelId ?? null}
                  onPick={(id) => void activateModel(id)}
                  onManage={() => manage('settings')}
                  openRequest={modelPickerRequest}
                  // The switch changes what this model is able to be shown, so it is only drawn for the
                  // model that is answering: an empty id would PATCH `/models/` and change nothing.
                  onVision={(next) => void updateModel(active.id, { vision: next })}
                />
              ) : (
                // Nothing to toggle and nothing to pick: a switch that reads off and cannot be turned on
                // would be taken for a broken control, so the row says it is waiting for a model instead,
                // and leaves the door to settings where the model is chosen.
                <>
                  <ControlChip
                    refObject={modelChipRef}
                    label={t('assistant.composer.model')}
                    value={t('assistant.composer.model_none')}
                    icon={<Sparkles size={12} />}
                    disabled
                    hint={t('assistant.composer.model_none_hint')}
                    onClick={() => undefined}
                  />
                  <IconButton label={t('assistant.composer.manage_models')} size="sm" onClick={() => manage('settings')}>
                    <Settings2 size={14} />
                  </IconButton>
                </>
              )}
              <Divider vertical className="mx-0.5" />
              <VoiceButton onText={(chunk) => setValue((current) => `${current}${current && !current.endsWith(' ') ? ' ' : ''}${chunk}`)} />
              {streaming ? (
                <>
                  {/* Words typed while an answer streams are the next turn: the store holds up to five and
                      the strip above the box names them. The stop button stays beside it, because a reader
                      who wants the current answer to end should not have to erase the draft to reach it. */}
                  {value.trim() && !pending.length && (
                    <IconButton
                      label={t('assistant.chat.queue_send')}
                      size="sm"
                      variant="primary"
                      disabled={disabled || uploading}
                      onClick={submit}
                      className="size-8 rounded-[var(--r-md)]"
                    >
                      <ArrowUp size={15} />
                    </IconButton>
                  )}
                  <IconButton label={t('assistant.chat.stop')} size="sm" variant="secondary" onClick={onStop} className="size-8 rounded-[var(--r-md)]">
                    <Square size={12} className="fill-current" />
                  </IconButton>
                </>
              ) : (
                <IconButton
                  label={t('assistant.chat.send')}
                  size="sm"
                  variant="primary"
                  disabled={(!value.trim() && !pending.length) || disabled || uploading}
                  onClick={submit}
                  className="size-8 rounded-[var(--r-md)]"
                >
                  <ArrowUp size={15} />
                </IconButton>
              )}
            </div>
          </div>
        </div>
        <input ref={fileRef} type="file" multiple hidden accept={attachmentAccept} onChange={() => takeFiles(fileRef.current)} />
        <input
          ref={folderRef}
          type="file"
          multiple
          hidden
          {...CHAT_FOLDER_PICKER_ATTRS}
          onChange={() => takeFiles(folderRef.current)}
        />
        <NotePicker
          open={pickingNote}
          onClose={() => setPickingNote(false)}
          onPick={(row) => setValue((current) => `${current}${current && !current.endsWith(' ') ? ' ' : ''}${formatNoteMention(row.id, row.title)}`)}
          search={async (query) => {
            const response = await api.search(query || t('assistant.attach.note_prompt'), 12)
            return response.results.map((hit) => ({ id: hit.note.id, title: hit.note.title }))
          }}
        />
        <NotePicker
          open={pinningNote}
          onClose={() => setPinningNote(false)}
          title={t('assistant.attach.pin_note')}
          onPick={(row) => addTurnScope({ kind: 'note', id: row.id, name: row.title })}
          search={async (query) => {
            const response = await api.search(query || t('assistant.attach.note_prompt'), 12)
            return response.results.map((hit) => ({ id: hit.note.id, title: hit.note.title }))
          }}
        />
        {!active && (
          // Drawn rather than left to the chip's hover hint: the chip cannot be pressed, and a reason that
          // only a pointer can find would be unreachable on the touch screen that lacks a model most often.
          <p role="note" className="mt-1.5 text-center text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
            {t('assistant.composer.model_none_hint')}
          </p>
        )}
        <p className="mt-1.5 text-center text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
          {t('assistant.chat.disclaimer')}
        </p>
      </div>
    </div>
  )
})

