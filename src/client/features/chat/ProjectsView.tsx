/**
 * The assistants screen: saved briefs the chat answers under.
 *
 * An assistant is not another place to file things — conversations already live in the notebook's
 * folders. It is a brief, a model and a knowledge selection every conversation inside it inherits.
 *
 * The screen follows the shape the reader already knows from the chat client this app replaces: a
 * grouped list on the left, and one editor with a tab per decision (basic, model, system prompt,
 * prompts, built-in tools, knowledge, MCP). The list stays a list rather than becoming a form: which
 * assistant a thread answers under is the thing to see at a glance, so the editor gets the room.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, FileText, FolderOpen, ListChecks, MessageSquare, Pencil, Plus, Sparkles, Trash2, X } from 'lucide-react'
import { ASSISTANT_TOOL_SPECS, MAX_PROJECT_NOTES, type AssistantConversation, type AssistantCustomParam, type Project, type ProjectMcpMode } from '@shared/assistant'
import type { MessageKey } from '../../lib/i18n'
import { NotePicker } from './ComposerControls'
import { AssistantIcon } from './AssistantIcon'
import { api } from '../../lib/api'
import { Button, IconButton } from '../../components/primitives'
import { Checkbox, Input, Switch } from '../../components/form'
import { Menu, confirm, type MenuItem } from '../../components/overlay'
import { Empty } from '../../components/feedback'
import { useNotes } from '../../store/notes'
import { useUi } from '../../store/ui'
import { t } from '../../lib/i18n'
import { useAssistant } from './assistant-store'
import { ProjectEditorView } from './ProjectEditorView'

const MAX_INSTRUCTIONS = 4000

const EDITOR_TABS = ['basic', 'model', 'system', 'prompts', 'builtin', 'knowledge', 'mcp'] as const
type EditorTab = (typeof EDITOR_TABS)[number]

const TAB_LABELS: Record<EditorTab, MessageKey> = {
  basic: 'assistant.projects.tab_basic',
  model: 'assistant.projects.tab_model',
  system: 'assistant.projects.tab_system',
  prompts: 'assistant.projects.tab_prompts',
  builtin: 'assistant.projects.tab_builtin',
  knowledge: 'assistant.projects.tab_knowledge',
  mcp: 'assistant.projects.tab_mcp',
}

export interface Draft {
  id: string | null
  name: string
  description: string
  icon: string
  instructions: string
  group: string
  noteScope: string[]
  excludeScope: string[]
  noteIds: string[]
  modelId: string | null
  tools: string[]
  toolsLimited: boolean
  toolOverrides: Record<string, string>
  skillIds: string[]
  temperature: number | null
  topP: number | null
  maxOutputTokens: number | null
  stream: boolean
  maxToolRounds: number | null
  keepRecentMessages: number | null
  contextCustom: boolean
  autoCompactMode: Project['autoCompactMode']
  autoCompactTokens: number
  autoCompactRatio: number
  customParams: AssistantCustomParam[]
  mcpMode: ProjectMcpMode
  mcpServerIds: string[]
  knowledgeBaseIds: string[]
  focusSync: boolean
  timeAware: boolean
  readProjectInstructions: boolean
}

const EMPTY: Draft = {
  id: null,
  name: '',
  description: '',
  icon: '',
  instructions: '',
  group: '',
  noteScope: [],
  excludeScope: [],
  noteIds: [],
  modelId: null,
  tools: [],
  toolsLimited: false,
  toolOverrides: {},
  skillIds: [],
  temperature: null,
  topP: null,
  maxOutputTokens: null,
  stream: true,
  maxToolRounds: null,
  keepRecentMessages: null,
  contextCustom: false,
  autoCompactMode: 'off',
  autoCompactTokens: 100_000,
  autoCompactRatio: 0.8,
  customParams: [],
  mcpMode: 'auto',
  mcpServerIds: [],
  knowledgeBaseIds: [],
  focusSync: true,
  timeAware: true,
  readProjectInstructions: false,
}

function draftFrom(project: Project): Draft {
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    icon: project.icon,
    instructions: project.instructions,
    group: project.group,
    noteScope: project.noteScope,
    excludeScope: project.excludeScope,
    noteIds: project.noteIds,
    modelId: project.modelId,
    tools: project.tools,
    toolsLimited: project.toolsLimited,
    toolOverrides: project.toolOverrides,
    skillIds: project.skillIds,
    temperature: project.temperature,
    topP: project.topP,
    maxOutputTokens: project.maxOutputTokens,
    stream: project.stream,
    maxToolRounds: project.maxToolRounds,
    keepRecentMessages: project.keepRecentMessages,
    contextCustom: project.contextCustom,
    autoCompactMode: project.autoCompactMode,
    autoCompactTokens: project.autoCompactTokens,
    autoCompactRatio: project.autoCompactRatio,
    customParams: project.customParams,
    mcpMode: project.mcpMode,
    mcpServerIds: project.mcpServerIds,
    knowledgeBaseIds: project.knowledgeBaseIds,
    focusSync: project.focusSync,
    timeAware: project.timeAware,
    readProjectInstructions: project.readProjectInstructions,
  }
}

export function ProjectsView({ onOpen }: { onOpen?: () => void }) {
  const toast = useUi((s) => s.toast)
  const projects = useAssistant((state) => state.projects)
  const conversations = useAssistant((state) => state.conversations)
  const models = useAssistant((state) => state.models)
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)

  // A write changes both the assistant rows and which conversation sits in which, so both are re-read;
  // `bootstrap` alone would leave the list showing the assistant the reader just made.
  const refresh = () => Promise.all([useAssistant.getState().loadProjects(), useAssistant.getState().bootstrap(true)])
  useEffect(() => {
    void useAssistant.getState().loadProjects().finally(() => setLoading(false))
    void useAssistant.getState().loadSkills()
    void useAssistant.getState().loadKnowledgeBases()
    void useAssistant.getState().loadMcpServers()
  }, [])

  const selected = projects.find((project) => project.id === selectedId) ?? null
  // The newest reader lands on a screen with one assistant and no selection; showing the first is what
  // every chat client this replaces does, and the list still says which row is open.
  useEffect(() => {
    if (!projects.length) { setSelectedId(null); return }
    if (!selectedId || !projects.some((project) => project.id === selectedId)) setSelectedId(projects[0]!.id)
  }, [projects, selectedId])

  const save = async () => {
    if (!draft || !draft.name.trim()) return
    setBusy(true)
    try {
      const body = {
        name: draft.name,
        description: draft.description,
        icon: draft.icon,
        instructions: draft.instructions,
        group: draft.group,
        noteScope: draft.noteScope,
        excludeScope: draft.excludeScope,
        noteIds: draft.noteIds,
        modelId: draft.modelId,
        tools: draft.tools,
        toolsLimited: draft.toolsLimited,
        toolOverrides: draft.toolOverrides,
        skillIds: draft.skillIds,
        temperature: draft.temperature,
        topP: draft.topP,
        maxOutputTokens: draft.maxOutputTokens,
        stream: draft.stream,
        maxToolRounds: draft.maxToolRounds,
        keepRecentMessages: draft.keepRecentMessages,
        contextCustom: draft.contextCustom,
        autoCompactMode: draft.autoCompactMode,
        autoCompactTokens: draft.autoCompactTokens,
        autoCompactRatio: draft.autoCompactRatio,
        customParams: draft.customParams.filter((param) => param.name.trim()),
        mcpMode: draft.mcpMode,
        mcpServerIds: draft.mcpServerIds,
        knowledgeBaseIds: draft.knowledgeBaseIds,
        focusSync: draft.focusSync,
        timeAware: draft.timeAware,
        readProjectInstructions: draft.readProjectInstructions,
      }
      const saved = draft.id
        ? await api.assistant.updateProject(draft.id, body)
        : await api.assistant.createProject(body)
      await refresh()
      setSelectedId(saved.project.id)
      setDraft(null)
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('assistant.toast.failed'), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (project: Project) => {
    const conversationsIn = conversations.filter((entry) => entry.projectId === project.id).length
    const agreed = await confirm({
      title: t('assistant.projects.delete_title', { name: project.name }),
      description: t('assistant.projects.delete_hint', { count: conversationsIn }),
      confirmLabel: t('common.delete'),
      tone: 'danger',
    })
    if (!agreed) return
    setBusy(true)
    try {
      await api.assistant.deleteProject(project.id)
      await refresh()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('assistant.toast.failed'), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const move = async (conversationId: string, projectId: string | null) => {
    try {
      await api.assistant.setConversationProject(conversationId, projectId)
      await refresh()
      onOpen?.()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('assistant.toast.failed'), tone: 'danger' })
    }
  }

  const inProject = (id: string) => conversations.filter((entry) => entry.projectId === id)
  const unfiled = conversations.filter((entry) => !entry.projectId)
  const modelLabel = (id: string) => models.find((model) => model.id === id)?.label ?? t('assistant.projects.model_unknown')

  const openConversations = async (projectId: string) => {
    await useAssistant.getState().setProjectFilter(projectId)
    useAssistant.getState().setView('chat')
    onOpen?.()
  }

  const groups = useMemo(() => {
    const buckets = new Map<string, Project[]>()
    for (const project of projects) {
      const key = project.group.trim()
      buckets.set(key, [...(buckets.get(key) ?? []), project])
    }
    return [...buckets.entries()].sort((left, right) => {
      if (!left[0]) return -1
      if (!right[0]) return 1
      return left[0].localeCompare(right[0])
    })
  }, [projects])

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      <aside className="flex max-h-[45%] w-full shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] md:max-h-none md:w-56 md:border-r md:border-b-0">
        <div className="p-2">
          <Button size="sm" variant="primary" icon={<Plus size={14} />} className="w-full justify-center" onClick={() => setDraft(EMPTY)}>
            {t('assistant.projects.add')}
          </Button>
        </div>
        <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
          {loading ? (
            <p className="py-8 text-center text-[length:var(--text-12)] text-[var(--text-quaternary)]">…</p>
          ) : !projects.length ? (
            <p className="px-2 py-6 text-center text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-quaternary)]">{t('assistant.projects.empty')}</p>
          ) : groups.map(([group, rows]) => (
            <section key={group || 'ungrouped'} className="mb-1">
              <h3 className="px-2 py-1 text-[length:var(--text-10-5)] font-semibold uppercase tracking-[var(--tracking-label)] text-[var(--text-quaternary)]">
                {group || t('assistant.projects.ungrouped')}
              </h3>
              {rows.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  onClick={() => setSelectedId(project.id)}
                  className={`flex w-full items-center gap-2 rounded-[var(--r-md)] px-2 py-1.5 text-left text-[length:var(--text-12-5)] transition-colors duration-[var(--dur-fast)] ${project.id === selected?.id ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'}`}
                >
                  <AssistantIcon value={project.icon} fallback="lucide:bot" size={15} />
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  {project.id === selected?.id && <span aria-hidden className="h-4 w-0.5 rounded-full bg-[var(--accent)]" />}
                </button>
              ))}
            </section>
          ))}
        </div>
      </aside>

        <div className="no-scrollbar min-w-0 flex-1 overflow-y-auto py-0 md:py-0">
          <div className="mx-auto flex w-full max-w-[720px] flex-col gap-3 px-4 py-4 md:px-8">
          {selected ? (
            <AssistantDetail
              project={selected}
              conversations={inProject(selected.id)}
              modelLabel={selected.modelId ? modelLabel(selected.modelId) : t('assistant.projects.model_default')}
              busy={busy}
              onEdit={() => setDraft(draftFrom(selected))}
              onOpenConversations={() => void openConversations(selected.id)}
              onRemove={() => void remove(selected)}
              onRemoveConversation={(conversationId) => void move(conversationId, null)}
            />
          ) : (
            <Empty art="notes" compact title={t('assistant.projects.select_hint')} />
          )}

          {unfiled.length > 0 && (
            <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] p-3">
              <p className="mb-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('assistant.projects.unfiled')}</p>
              {projects.length ? (
                <ul className="no-scrollbar max-h-64 space-y-0.5 overflow-y-auto">
                  {unfiled.map((conversation) => (
                    <li key={conversation.id} className="flex items-center gap-2 text-[length:var(--text-12)]">
                      <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">{conversation.title || t('assistant.chat.untitled')}</span>
                      <MoveIntoProjectMenu
                        projects={projects}
                        disabled={busy}
                        onMove={(projectId) => void move(conversation.id, projectId)}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('assistant.projects.move_needs_project')}</p>
              )}
            </div>
          )}
        </div>
      </div>

      {draft && (
        <ProjectEditor draft={draft} busy={busy} onChange={setDraft} onSave={() => void save()} onClose={() => setDraft(null)} />
      )}
    </div>
  )
}

/** What one assistant is, as a page, before the editor opens on top of it. */
function AssistantDetail({ project, conversations, modelLabel, busy, onEdit, onOpenConversations, onRemove, onRemoveConversation }: {
  project: Project
  conversations: AssistantConversation[]
  modelLabel: string
  busy: boolean
  onEdit: () => void
  onOpenConversations: () => void
  onRemove: () => void
  onRemoveConversation: (conversationId: string) => void
}) {
  const skillIds = useAssistant((state) => state.skills.filter((skill) => skill.kind === 'prompt' && project.skillIds.includes(skill.id)).length)
  const mcpModeLabels: Record<ProjectMcpMode, MessageKey> = {
    off: 'assistant.projects.mcp_off',
    auto: 'assistant.projects.mcp_auto',
    manual: 'assistant.projects.mcp_manual',
  }
  const chips = [
    { icon: <Sparkles size={11} />, text: modelLabel },
    ...(project.group ? [{ icon: <ListChecks size={11} />, text: project.group }] : []),
    ...(project.toolsLimited ? [{ icon: <Check size={11} />, text: t('assistant.projects.summary_tools', { count: project.tools.length }) }] : []),
    ...(project.mcpMode !== 'auto' ? [{ icon: <ListChecks size={11} />, text: t('assistant.projects.summary_mcp_mode', { mode: t(mcpModeLabels[project.mcpMode]) }) }] : []),
    ...(project.knowledgeBaseIds.length ? [{ icon: <FolderOpen size={11} />, text: t('assistant.projects.summary_kb', { count: project.knowledgeBaseIds.length }) }] : []),
    ...(skillIds ? [{ icon: <FileText size={11} />, text: t('assistant.projects.summary_prompts', { count: skillIds }) }] : []),
  ]
  return (
    <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
      <div className="flex items-start gap-3">
        <AssistantIcon value={project.icon} fallback="lucide:bot" size={28} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">{project.name}</h2>
          <p className="mt-0.5 text-[length:var(--text-12)] leading-relaxed text-[var(--text-tertiary)]">{project.description || t('assistant.projects.detail_hint')}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="primary" icon={<Pencil size={13} />} onClick={onEdit}>{t('assistant.projects.edit')}</Button>
          <IconButton label={t('assistant.projects.open_conversations')} size="sm" onClick={onOpenConversations}><MessageSquare size={14} /></IconButton>
          <IconButton label={t('common.delete')} size="sm" className="text-[var(--danger)]" disabled={busy} onClick={onRemove}><Trash2 size={14} /></IconButton>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {chips.map((chip, index) => (
          <span key={index} className="flex items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {chip.icon}
            {chip.text}
          </span>
        ))}
      </div>
      {project.instructions && (
        <p className="mt-3 whitespace-pre-wrap rounded-[var(--r-md)] bg-[var(--bg-inset)] px-2.5 py-2 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
          {project.instructions}
        </p>
      )}
      <div className="mt-3 border-t border-[var(--border-subtle)] pt-2">
        <p className="mb-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
          {t('assistant.projects.members', { count: conversations.length })}
        </p>
        {conversations.length ? conversations.map((conversation) => (
          <div key={conversation.id} className="flex items-center gap-2 py-0.5 text-[length:var(--text-12)]">
            <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">{conversation.title || t('assistant.chat.untitled')}</span>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRemoveConversation(conversation.id)}>
              {t('assistant.projects.remove_conversation')}
            </Button>
          </div>
        )) : (
          <p className="py-1 text-[length:var(--text-12)] text-[var(--text-quaternary)]">{t('assistant.projects.no_conversations')}</p>
        )}
      </div>
    </div>
  )
}

/** A switch, its label, and the control that only exists while the switch is on. */
function ToggleRow({ title, description, checked, onChange, children }: {
  title: string
  description?: string
  checked: boolean
  onChange: (next: boolean) => void
  children?: ReactNode
}) {
  return (
    <div className="border-b border-[var(--border-subtle)] py-2.5 last:border-b-0">
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 text-[length:var(--text-12-5)] text-[var(--text-primary)]">{title}</span>
        <Switch checked={checked} label={title} onChange={onChange} />
      </div>
      {description && <p className="mt-0.5 text-[length:var(--text-11)] leading-relaxed text-[var(--text-quaternary)]">{description}</p>}
      {checked && children && <div className="mt-2">{children}</div>}
    </div>
  )
}

function ProjectEditor({ draft, busy, onChange, onSave, onClose }: {
  draft: Draft
  busy: boolean
  onChange: (draft: Draft) => void
  onSave: () => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<EditorTab>('basic')
  const [newGroup, setNewGroup] = useState('')
  const [creatingGroup, setCreatingGroup] = useState(false)
  const [promptDraft, setPromptDraft] = useState<{ title: string, content: string } | null>(null)
  const [binding, setBinding] = useState(false)
  const bindRef = useRef<HTMLButtonElement>(null)
  const models = useAssistant((state) => state.models)
  const providers = useAssistant((state) => state.providers)
  const projects = useAssistant((state) => state.projects)
  const skills = useAssistant((state) => state.skills)
  const knowledgeBases = useAssistant((state) => state.knowledgeBases)
  const mcpServers = useAssistant((state) => state.mcpServers)
  const patch = (part: Partial<Draft>) => onChange({ ...draft, ...part })
  const groups = useMemo(
    () => [...new Set(projects.map((project) => project.group.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right)),
    [projects],
  )
  const boundPrompts = useMemo(
    () => skills.filter((skill) => skill.kind === 'prompt' && draft.skillIds.includes(skill.id)),
    [skills, draft.skillIds],
  )
  const bindablePrompts = useMemo(
    () => skills.filter((skill) => skill.kind === 'prompt' && !draft.skillIds.includes(skill.id)),
    [skills, draft.skillIds],
  )
  const linkedBases = knowledgeBases.filter((base) => draft.knowledgeBaseIds.includes(base.id))
  const availableBases = knowledgeBases.filter((base) => !draft.knowledgeBaseIds.includes(base.id))

  const createPrompt = async () => {
    const title = promptDraft?.title.trim() ?? ''
    const content = promptDraft?.content.trim() ?? ''
    if (!title || !content) return
    const skill = await useAssistant.getState().createSkill({ title, content, kind: 'prompt' })
    if (!skill) return
    patch({ skillIds: [...draft.skillIds, skill.id] })
    setPromptDraft(null)
  }

  const toggleServer = (id: string) => {
    const all = mcpServers.map((server) => server.id)
    const current = draft.mcpServerIds.length ? draft.mcpServerIds : all
    const next = current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]
    patch({ mcpServerIds: next.length === all.length ? [] : next })
  }

  return <ProjectEditorView onClose={onClose} draft={draft} busy={busy} onSave={onSave} tab={tab} setTab={setTab} patch={patch} models={models} providers={providers} creatingGroup={creatingGroup} newGroup={newGroup} setNewGroup={setNewGroup} setCreatingGroup={setCreatingGroup} groups={groups} setPromptDraft={setPromptDraft} bindRef={bindRef} bindablePrompts={bindablePrompts} setBinding={setBinding} binding={binding} promptDraft={promptDraft} createPrompt={createPrompt} boundPrompts={boundPrompts} availableBases={availableBases} linkedBases={linkedBases} mcpServers={mcpServers} toggleServer={toggleServer} EDITOR_TABS={EDITOR_TABS} TAB_LABELS={TAB_LABELS} ToggleRow={ToggleRow} MAX_INSTRUCTIONS={MAX_INSTRUCTIONS} ProjectToolsPicker={ProjectToolsPicker} ProjectSkillsPicker={ProjectSkillsPicker} AddKnowledgeBaseMenu={AddKnowledgeBaseMenu} ProjectNotesPicker={ProjectNotesPicker} />;
}

/** The knowledge bases this assistant may link, as a searchable menu. */
function AddKnowledgeBaseMenu({ available, onPick }: {
  available: Array<{ id: string, label: string }>
  onPick: (id: string) => void
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button ref={ref} size="sm" variant="ghost" icon={<Plus size={13} />} disabled={!available.length} onClick={() => setOpen((value) => !value)}>
        {t('assistant.projects.kb_add')}
      </Button>
      <Menu
        anchor={ref}
        open={open}
        onClose={() => setOpen(false)}
        items={available.map((base): MenuItem => ({
          id: base.id,
          label: base.label,
          icon: <FolderOpen size={13} />,
          onSelect: () => onPick(base.id),
        }))}
        width={220}
        searchable={available.length > 8}
        label={t('assistant.projects.kb_search')}
      />
    </>
  )
}

/**
 * The pages a project names by hand.
 *
 * The chips show titles because the reader picked by title, while the ids are what travels; a page deleted
 * since it was named keeps its id on the chip rather than vanishing, so what is on screen is what the row
 * holds. Reaching the cap is said in text under the button — a control that simply stops working, with the
 * reason only in a hover hint, is a bug the reader cannot report.
 */
function ProjectNotesPicker({ value, onChange, disabled }: {
  value: string[]
  onChange: (ids: string[]) => void
  disabled: boolean
}) {
  const notes = useNotes((state) => state.notes)
  const [picking, setPicking] = useState(false)
  const full = value.length >= MAX_PROJECT_NOTES
  const titleOf = (id: string): string => notes[id]?.title ?? id
  return (
    <div className="space-y-1.5">
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1">
          {value.map((id) => (
            <li key={id} className="flex items-center gap-1 rounded-[var(--r-sm)] bg-[var(--bg-inset)] py-0.5 pr-0.5 pl-1.5 text-[length:var(--text-11)] text-[var(--text-secondary)]">
              <FileText size={11} className="shrink-0 text-[var(--text-quaternary)]" />
              <span className="max-w-[200px] truncate">{titleOf(id)}</span>
              <IconButton size="sm" label={t('assistant.projects.note_drop', { name: titleOf(id) })} disabled={disabled} onClick={() => onChange(value.filter((entry) => entry !== id))}>
                <X size={11} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <Button size="sm" variant="ghost" icon={<Plus size={13} />} disabled={disabled || full} onClick={() => setPicking(true)}>
        {t('assistant.projects.note_add')}
      </Button>
      {full && (
        <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('assistant.projects.notes_full', { count: MAX_PROJECT_NOTES })}</p>
      )}
      <NotePicker
        open={picking}
        onClose={() => setPicking(false)}
        title={t('assistant.projects.note_add')}
        onPick={(row) => {
          setPicking(false)
          if (!value.includes(row.id)) onChange([...value, row.id])
        }}
        search={async (query) => {
          const response = await api.search(query || t('assistant.attach.note_prompt'), 12)
          return response.results.map((hit) => ({ id: hit.note.id, title: hit.note.title }))
        }}
      />
    </div>
  )
}

/**
 * The row-level way into a project.
 *
 * A menu rather than a `<select>`: a form field that is greyed out whenever there is nothing to pick
 * reads as broken, and a menu states the action and explains itself when it cannot run.
 */
function MoveIntoProjectMenu({ projects, disabled, onMove }: {
  projects: Project[]
  disabled: boolean
  onMove: (projectId: string) => void
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const items: MenuItem[] = projects.map((project) => ({
    id: project.id,
    label: project.name,
    icon: <ListChecks size={13} />,
    onSelect: () => onMove(project.id),
  }))
  return (
    <>
      <Button
        ref={ref}
        size="sm"
        variant="ghost"
        disabled={disabled}
        icon={<FolderOpen size={13} />}
        onClick={() => setOpen((value) => !value)}
      >
        {t('assistant.projects.move_into')}
      </Button>
      <Menu
        anchor={ref}
        open={open}
        onClose={() => setOpen(false)}
        items={items}
        align="end"
        width={200}
        searchable={projects.length > 8}
        label={t('assistant.projects.move_into')}
      />
    </>
  )
}

/**
 * The tools an Agent may use.
 *
 * The account's policy is the ceiling; this list is the Agent's own narrowing. The switch is separate
 * from the list because "no tools" and "no restriction" are both an empty array.
 */
function ProjectToolsPicker({ value, limited, onChange, onLimitedChange }: {
  value: string[]
  limited: boolean
  onChange: (names: string[]) => void
  onLimitedChange: (limited: boolean) => void
}) {
  const [query, setQuery] = useState('')
  const rows = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return ASSISTANT_TOOL_SPECS.filter((spec) =>
      !needle || spec.name.toLocaleLowerCase().includes(needle) || t(spec.labelKey).toLocaleLowerCase().includes(needle))
  }, [query])
  const toggle = (name: string) => {
    onChange(value.includes(name) ? value.filter((entry) => entry !== name) : [...value, name])
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('assistant.projects.tools_limit')}</span>
        <Switch checked={limited} label={t('assistant.projects.tools_limit')} onChange={onLimitedChange} />
      </div>
      {limited ? (
        <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)]">
          <div className="border-b border-[var(--border-subtle)] p-1.5">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('assistant.projects.tools_search')}
              aria-label={t('assistant.projects.tools_search')}
              className="h-8 text-[length:var(--text-12)]"
            />
          </div>
          <div className="max-h-44 overflow-y-auto p-1.5">
            {rows.map((spec) => (
              <Checkbox
                key={spec.name}
                checked={value.includes(spec.name)}
                onChange={() => toggle(spec.name)}
                label={t(spec.labelKey)}
                className="w-full min-h-8 text-[length:var(--text-12)]"
              />
            ))}
            {!rows.length && <p className="px-2 py-2 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('assistant.projects.tools_none')}</p>}
          </div>
          <p className="border-t border-[var(--border-subtle)] px-2 py-1.5 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
            {t('assistant.projects.tools_count', { count: value.length })}
          </p>
        </div>
      ) : (
        <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('assistant.projects.tools_all')}</p>
      )}
    </div>
  )
}

function ProjectSkillsPicker({ value, onChange }: { value: string[], onChange: (ids: string[]) => void }) {
  const skills = useAssistant((state) => state.skills)
  const toggle = (id: string) => {
    onChange(value.includes(id) ? value.filter((entry) => entry !== id) : [...value, id])
  }
  if (!skills.length) return <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('assistant.projects.skills_none')}</p>
  return (
    <div className="max-h-40 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] p-1.5">
      {skills.map((skill) => (
        <Checkbox
          key={skill.id}
          checked={value.includes(skill.id)}
          onChange={() => toggle(skill.id)}
          label={skill.title || t('assistant.skills.untitled')}
          className="w-full min-h-8 text-[length:var(--text-12)]"
        />
      ))}
    </div>
  )
}
