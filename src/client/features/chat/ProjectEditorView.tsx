/** Presentation view for ProjectEditor. */
import { type ReactNode } from 'react'
import { Check, FileText, FolderOpen, Pencil, Plus, Trash2, X } from 'lucide-react'
import { ASSISTANT_PARAM_TYPES, MAX_CUSTOM_PARAMS, estimateTokens, type AssistantParamType } from '@shared/assistant'
import type { MessageKey } from '../../lib/i18n'
import { isImeComposing } from '../../lib/ime'
import { NoteScopePicker } from './NoteScopePicker'
import { AssistantIconField } from './AssistantIconPicker'
import { Button, IconButton } from '../../components/primitives'
import { Field, Input, Segmented, Select, SettingRow, Slider, Switch, Textarea } from '../../components/form'
import { Menu, Modal, type MenuItem } from '../../components/overlay'
import { t } from '../../lib/i18n'
import { useAssistant } from './assistant-store'
import { modelOptionLabel } from './assistant-settings-shared'
import type { Draft } from './project-draft'

import type { Dispatch, SetStateAction, RefObject, JSX } from 'react'
import type { AssistantModel } from '@shared/assistant-models'
import type { AssistantProvider } from '@shared/assistant-providers'
import type { AssistantSkill } from '@shared/assistant-skills'
import type { KnowledgeBase } from '@shared/assistant-records'
import type { AssistantMcpServer } from '@shared/assistant-mcp'
export interface ProjectEditorViewProps {
  onClose: () => void;
  draft: Draft;
  busy: boolean;
  onSave: () => void;
  tab: "basic" | "model" | "system" | "prompts" | "builtin" | "knowledge" | "mcp";
  setTab: Dispatch<SetStateAction<"basic" | "model" | "system" | "prompts" | "builtin" | "knowledge" | "mcp">>;
  patch: (part: Partial<Draft>) => void;
  models: AssistantModel[];
  providers: AssistantProvider[];
  creatingGroup: boolean;
  newGroup: string;
  setNewGroup: Dispatch<SetStateAction<string>>;
  setCreatingGroup: Dispatch<SetStateAction<boolean>>;
  groups: string[];
  setPromptDraft: Dispatch<SetStateAction<{ title: string; content: string; } | null>>;
  bindRef: RefObject<HTMLButtonElement | null>;
  bindablePrompts: AssistantSkill[];
  setBinding: Dispatch<SetStateAction<boolean>>;
  binding: boolean;
  promptDraft: { title: string; content: string; } | null;
  createPrompt: () => Promise<void>;
  boundPrompts: AssistantSkill[];
  availableBases: KnowledgeBase[];
  linkedBases: KnowledgeBase[];
  mcpServers: AssistantMcpServer[];
  toggleServer: (id: string) => void;
  EDITOR_TABS: readonly ["basic", "model", "system", "prompts", "builtin", "knowledge", "mcp"];
  TAB_LABELS: Record<"basic" | "model" | "system" | "prompts" | "builtin" | "knowledge" | "mcp", MessageKey>;
  ToggleRow: ({ title, description, checked, onChange, children }: { title: string; description?: string; checked: boolean; onChange: (next: boolean) => void; children?: ReactNode; }) => JSX.Element;
  MAX_INSTRUCTIONS: 4000;
  ProjectToolsPicker: ({ value, limited, onChange, onLimitedChange }: { value: string[]; limited: boolean; onChange: (names: string[]) => void; onLimitedChange: (limited: boolean) => void; }) => JSX.Element;
  ProjectSkillsPicker: ({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void; }) => JSX.Element;
  AddKnowledgeBaseMenu: ({ available, onPick }: { available: Array<{ id: string; label: string; }>; onPick: (id: string) => void; }) => JSX.Element;
  ProjectNotesPicker: ({ value, onChange, disabled }: { value: string[]; onChange: (ids: string[]) => void; disabled: boolean; }) => JSX.Element;
}

export function ProjectEditorView({
  onClose,
  draft,
  busy,
  onSave,
  tab,
  setTab,
  patch,
  models,
  providers,
  creatingGroup,
  newGroup,
  setNewGroup,
  setCreatingGroup,
  groups,
  setPromptDraft,
  bindRef,
  bindablePrompts,
  setBinding,
  binding,
  promptDraft,
  createPrompt,
  boundPrompts,
  availableBases,
  linkedBases,
  mcpServers,
  toggleServer,
  EDITOR_TABS,
  TAB_LABELS,
  ToggleRow,
  MAX_INSTRUCTIONS,
  ProjectToolsPicker,
  ProjectSkillsPicker,
  AddKnowledgeBaseMenu,
  ProjectNotesPicker,
}: ProjectEditorViewProps) {
  return (<Modal
      open
      onClose={onClose}
      title={draft.id ? t('assistant.projects.edit') : t('assistant.projects.add')}
      width={920}
      footer={(
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!draft.name.trim()} onClick={onSave}>{t('common.save')}</Button>
        </>
      )}
    >
      <div className="flex max-h-[68vh] min-h-[460px]">
        <nav className="w-36 shrink-0 border-r border-[var(--border-subtle)] pr-2" role="tablist" aria-label={t('assistant.projects.edit')}>
          <div className="flex flex-col gap-0.5">
            {EDITOR_TABS.map((entry) => (
              <button
                key={entry}
                type="button"
                role="tab"
                aria-selected={tab === entry}
                onClick={() => setTab(entry)}
                className={`rounded-[var(--r-md)] px-2.5 py-1.5 text-left text-[length:var(--text-12)] transition-colors duration-[var(--dur-fast)] ${tab === entry ? 'bg-[var(--bg-hover)] font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'}`}
              >
                {t(TAB_LABELS[entry])}
              </button>
            ))}
          </div>
        </nav>
        <div className="no-scrollbar min-w-0 flex-1 overflow-y-auto pl-4" role="tabpanel" aria-label={t(TAB_LABELS[tab])}>
          {tab === 'basic' && (
            <div className="space-y-3">
              <AssistantIconField value={draft.icon} fallback="lucide:bot" onChange={(icon) => patch({ icon })} />
              <Field label={t('assistant.projects.name')}>
                <Input value={draft.name} maxLength={200} onChange={(event) => patch({ name: event.target.value })} />
              </Field>
              <Field label={t('assistant.projects.description')}>
                <Textarea value={draft.description} rows={2} maxLength={2000} onChange={(event) => patch({ description: event.target.value })} />
              </Field>
              <Field label={t('assistant.projects.model')} hint={t('assistant.projects.model_hint')}>
                <Select
                  aria-label={t('assistant.projects.model')}
                  value={draft.modelId ?? ''}
                  onChange={(event) => patch({ modelId: event.target.value || null })}
                >
                  <option value="">{t('assistant.projects.model_default')}</option>
                  {models.map((model) => <option key={model.id} value={model.id}>{modelOptionLabel(model, models, providers)}</option>)}
                </Select>
              </Field>
              <Field label={t('assistant.projects.group')}>
                {creatingGroup ? (
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={newGroup}
                      autoFocus
                      maxLength={60}
                      aria-label={t('assistant.projects.group_new')}
                      placeholder={t('assistant.projects.group_placeholder')}
                      onChange={(event) => setNewGroup(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter' || !newGroup.trim()) return
                        // A composition owns Enter; creating a group under an IME commit would eat the
                        // character the reader was still choosing.
                        if (isImeComposing(event.nativeEvent)) return
                        event.preventDefault()
                        patch({ group: newGroup.trim() })
                        setCreatingGroup(false)
                        setNewGroup('')
                      }}
                    />
                    <IconButton label={t('assistant.projects.group_create')} size="sm" disabled={!newGroup.trim()} onClick={() => { patch({ group: newGroup.trim() }); setCreatingGroup(false); setNewGroup('') }}>
                      <Check size={13} />
                    </IconButton>
                    <IconButton label={t('common.cancel')} size="sm" onClick={() => setCreatingGroup(false)}><X size={13} /></IconButton>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <Select
                      aria-label={t('assistant.projects.group')}
                      value={groups.includes(draft.group) ? draft.group : ''}
                      onChange={(event) => {
                        if (event.target.value === '__new') { setCreatingGroup(true); return }
                        patch({ group: event.target.value })
                      }}
                      className="min-w-0 flex-1"
                    >
                      <option value="">{t('assistant.projects.group_none')}</option>
                      {groups.map((group) => <option key={group} value={group}>{group}</option>)}
                      <option value="__new">{t('assistant.projects.group_new')}</option>
                    </Select>
                    {draft.group && !groups.includes(draft.group) && (
                      <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{draft.group}</span>
                    )}
                  </div>
                )}
              </Field>
            </div>
          )}

          {tab === 'model' && (
            <div>
              <ToggleRow
                title={t('assistant.projects.temperature')}
                description={t('assistant.projects.temperature_hint')}
                checked={draft.temperature !== null}
                onChange={(on) => patch({ temperature: on ? 1 : null })}
              >
                <Slider value={draft.temperature ?? 1} min={0} max={1.5} step={0.1} onChange={(temperature) => patch({ temperature })} label={t('assistant.projects.temperature')} />
              </ToggleRow>
              <ToggleRow
                title={t('assistant.projects.top_p')}
                checked={draft.topP !== null}
                onChange={(on) => patch({ topP: on ? 1 : null })}
              >
                <Slider value={draft.topP ?? 1} min={0} max={1} step={0.05} onChange={(topP) => patch({ topP })} label={t('assistant.projects.top_p')} />
              </ToggleRow>
              <ToggleRow
                title={t('assistant.projects.max_tokens')}
                checked={draft.maxOutputTokens !== null}
                onChange={(on) => patch({ maxOutputTokens: on ? 4096 : null })}
              >
                <Input
                  type="number"
                  min={64}
                  max={200000}
                  aria-label={t('assistant.projects.max_tokens')}
                  value={draft.maxOutputTokens ?? 4096}
                  onChange={(event) => patch({ maxOutputTokens: Math.max(64, Number(event.target.value) || 64) })}
                  className="w-36"
                />
              </ToggleRow>
              <ToggleRow title={t('assistant.projects.stream')} description={t('assistant.projects.stream_hint')} checked={draft.stream} onChange={(stream) => patch({ stream })} />
              <ToggleRow
                title={t('assistant.projects.max_tool_rounds')}
                checked={draft.maxToolRounds !== null}
                onChange={(on) => patch({ maxToolRounds: on ? 20 : null })}
              >
                <Input
                  type="number"
                  min={1}
                  max={50}
                  aria-label={t('assistant.projects.max_tool_rounds')}
                  value={draft.maxToolRounds ?? 20}
                  onChange={(event) => patch({ maxToolRounds: Math.min(50, Math.max(1, Number(event.target.value) || 1)) })}
                  className="w-28"
                />
              </ToggleRow>
              <ToggleRow
                title={t('assistant.projects.keep_recent')}
                checked={draft.keepRecentMessages !== null}
                onChange={(on) => patch({ keepRecentMessages: on ? 20 : null })}
              >
                <Input
                  type="number"
                  min={1}
                  max={200}
                  aria-label={t('assistant.projects.keep_recent')}
                  value={draft.keepRecentMessages ?? 20}
                  onChange={(event) => patch({ keepRecentMessages: Math.min(200, Math.max(1, Number(event.target.value) || 1)) })}
                  className="w-28"
                />
              </ToggleRow>
              <ToggleRow
                title={t('assistant.projects.context_custom')}
                description={draft.contextCustom ? undefined : t('assistant.projects.context_global')}
                checked={draft.contextCustom}
                onChange={(contextCustom) => patch({ contextCustom })}
              >
                <div className="space-y-2">
                  <Segmented
                    value={draft.autoCompactMode}
                    options={[
                      { value: 'off', label: t('assistant.projects.compact_off') },
                      { value: 'absolute', label: t('assistant.projects.compact_absolute') },
                      { value: 'ratio', label: t('assistant.projects.compact_ratio') },
                    ]}
                    onChange={(autoCompactMode) => patch({ autoCompactMode })}
                    size="sm"
                  />
                  {draft.autoCompactMode === 'absolute' && (
                    <Field label={t('assistant.projects.compact_tokens')}>
                      <Input
                        type="number"
                        min={10000}
                        max={2000000}
                        value={draft.autoCompactTokens}
                        onChange={(event) => patch({ autoCompactTokens: Math.min(2000000, Math.max(10000, Number(event.target.value) || 10000)) })}
                        className="w-40"
                      />
                    </Field>
                  )}
                  {draft.autoCompactMode === 'ratio' && (
                    <Slider
                      value={Math.round(draft.autoCompactRatio * 100)}
                      min={30}
                      max={95}
                      step={5}
                      suffix="%"
                      label={t('assistant.projects.compact_ratio_label')}
                      onChange={(percent) => patch({ autoCompactRatio: percent / 100 })}
                    />
                  )}
                </div>
              </ToggleRow>
              <div className="pt-2.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[length:var(--text-12-5)] text-[var(--text-primary)]">{t('assistant.projects.custom_params')}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Plus size={13} />}
                    disabled={draft.customParams.length >= MAX_CUSTOM_PARAMS}
                    onClick={() => patch({ customParams: [...draft.customParams, { name: '', type: 'string', value: '' }] })}
                  >
                    {t('assistant.projects.param_add')}
                  </Button>
                </div>
                {!draft.customParams.length && <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('assistant.projects.params_empty')}</p>}
                <div className="mt-1.5 space-y-1.5">
                  {draft.customParams.map((param, index) => (
                    <div key={index} className="flex items-center gap-1.5">
                      <Input
                        value={param.name}
                        aria-label={t('assistant.projects.param_name')}
                        placeholder={t('assistant.projects.param_name')}
                        maxLength={41}
                        onChange={(event) => patch({ customParams: draft.customParams.map((entry, at) => at === index ? { ...entry, name: event.target.value } : entry) })}
                        className="min-w-0 flex-1"
                      />
                      <Select
                        aria-label={t('assistant.projects.param_type')}
                        value={param.type}
                        onChange={(event) => patch({ customParams: draft.customParams.map((entry, at) => at === index ? { ...entry, type: event.target.value as AssistantParamType } : entry) })}
                        className="w-28 shrink-0"
                      >
                        {ASSISTANT_PARAM_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                      </Select>
                      <Input
                        value={param.value}
                        aria-label={t('assistant.projects.param_value')}
                        placeholder={t('assistant.projects.param_value')}
                        onChange={(event) => patch({ customParams: draft.customParams.map((entry, at) => at === index ? { ...entry, value: event.target.value } : entry) })}
                        className="min-w-0 flex-1"
                      />
                      <IconButton
                        label={t('assistant.projects.param_remove')}
                        size="sm"
                        className="text-[var(--danger)]"
                        onClick={() => patch({ customParams: draft.customParams.filter((_entry, at) => at !== index) })}
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === 'system' && (
            <div className="space-y-4">
              <Field label={t('assistant.projects.tab_system')} hint={t('assistant.projects.instructions_hint')}>
                <Textarea
                  value={draft.instructions}
                  maxLength={MAX_INSTRUCTIONS}
                  rows={12}
                  onChange={(event) => patch({ instructions: event.target.value })}
                />
                <p className="mt-1 text-right text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                  {t('assistant.projects.instructions_tokens', { count: estimateTokens(draft.instructions) })}
                </p>
              </Field>
              <div className="space-y-1.5 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2.5">
                <SettingRow title={t('assistant.projects.focus_sync')} description={t('assistant.projects.focus_sync_hint')}>
                  <Switch checked={draft.focusSync} label={t('assistant.projects.focus_sync')} onChange={(focusSync) => patch({ focusSync })} />
                </SettingRow>
                <SettingRow title={t('assistant.projects.time_aware')} description={t('assistant.projects.time_aware_hint')}>
                  <Switch checked={draft.timeAware} label={t('assistant.projects.time_aware')} onChange={(timeAware) => patch({ timeAware })} />
                </SettingRow>
                <SettingRow title={t('assistant.projects.read_project_instructions')} description={t('assistant.projects.read_project_instructions_hint')}>
                  <Switch
                    checked={draft.readProjectInstructions}
                    label={t('assistant.projects.read_project_instructions')}
                    onChange={(readProjectInstructions) => patch({ readProjectInstructions })}
                  />
                </SettingRow>
              </div>
            </div>
          )}

          {tab === 'prompts' && (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-[length:var(--text-12-5)] text-[var(--text-primary)]">
                  {t('assistant.projects.tab_prompts')}
                  <span className="ml-1.5 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('assistant.projects.prompts_current')}</span>
                </span>
                <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={() => useAssistant.getState().setView('skills')}>
                  {t('assistant.projects.prompt_manage')}
                </Button>
                <Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={() => setPromptDraft({ title: '', content: '' })}>
                  {t('assistant.projects.prompt_add')}
                </Button>
                <Button ref={bindRef} size="sm" variant="ghost" icon={<Plus size={13} />} disabled={!bindablePrompts.length} onClick={() => setBinding((open) => !open)}>
                  {t('assistant.projects.prompt_bind')}
                </Button>
                <Menu
                  anchor={bindRef}
                  open={binding}
                  onClose={() => setBinding(false)}
                  items={bindablePrompts.map((skill): MenuItem => ({
                    id: skill.id,
                    label: skill.title || t('assistant.skills.untitled'),
                    icon: <FileText size={13} />,
                    onSelect: () => patch({ skillIds: [...draft.skillIds, skill.id] }),
                  }))}
                  width={220}
                  searchable={bindablePrompts.length > 8}
                  label={t('assistant.projects.prompt_bind')}
                />
              </div>

              {promptDraft && (
                <div className="space-y-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2.5">
                  <Input
                    value={promptDraft.title}
                    placeholder={t('assistant.projects.prompt_new_title')}
                    aria-label={t('assistant.projects.prompt_new_title')}
                    maxLength={200}
                    onChange={(event) => setPromptDraft({ ...promptDraft, title: event.target.value })}
                  />
                  <Textarea
                    value={promptDraft.content}
                    placeholder={t('assistant.projects.prompt_new_content')}
                    aria-label={t('assistant.projects.prompt_new_content')}
                    rows={3}
                    onChange={(event) => setPromptDraft({ ...promptDraft, content: event.target.value })}
                  />
                  <div className="flex justify-end gap-1.5">
                    <Button size="sm" variant="ghost" onClick={() => setPromptDraft(null)}>{t('common.cancel')}</Button>
                    <Button size="sm" variant="primary" disabled={!promptDraft.title.trim() || !promptDraft.content.trim()} onClick={() => void createPrompt()}>
                      {t('assistant.projects.prompt_create')}
                    </Button>
                  </div>
                </div>
              )}

              {boundPrompts.length ? (
                <ul className="space-y-1.5">
                  {boundPrompts.map((skill) => (
                    <li key={skill.id} className="flex items-start gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2.5 py-2">
                      <FileText size={13} className="mt-0.5 shrink-0 text-[var(--text-quaternary)]" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[length:var(--text-12-5)] text-[var(--text-primary)]">{skill.title || t('assistant.skills.untitled')}</p>
                        <p className="truncate text-[length:var(--text-11)] text-[var(--text-quaternary)]">{skill.content.replace(/\s+/g, ' ').slice(0, 120)}</p>
                      </div>
                      <IconButton
                        label={t('assistant.projects.prompt_unbind', { name: skill.title || t('assistant.skills.untitled') })}
                        size="sm"
                        onClick={() => patch({ skillIds: draft.skillIds.filter((id) => id !== skill.id) })}
                      >
                        <X size={12} />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="rounded-[var(--r-md)] border border-dashed border-[var(--border-default)] px-3 py-6 text-center">
                  <FileText size={18} className="mx-auto text-[var(--text-quaternary)]" />
                  <p className="mt-1 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('assistant.projects.prompts_empty')}</p>
                </div>
              )}
            </div>
          )}

          {tab === 'builtin' && (
            <div className="space-y-4">
              <Field label={t('assistant.projects.tools')} hint={t('assistant.projects.tools_hint')}>
                <ProjectToolsPicker
                  value={draft.tools}
                  limited={draft.toolsLimited}
                  onChange={(tools) => patch({ tools })}
                  onLimitedChange={(toolsLimited) => patch({ toolsLimited })}
                />
              </Field>
              <Field label={t('assistant.projects.skills')} hint={t('assistant.projects.skills_hint')}>
                <ProjectSkillsPicker value={draft.skillIds} onChange={(skillIds) => patch({ skillIds })} />
              </Field>
            </div>
          )}

          {tab === 'knowledge' && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 text-[length:var(--text-12-5)] text-[var(--text-primary)]">{t('assistant.projects.kb_linked')}</span>
                  <AddKnowledgeBaseMenu
                    available={availableBases.map((base) => ({ id: base.id, label: base.name }))}
                    onPick={(id) => patch({ knowledgeBaseIds: [...draft.knowledgeBaseIds, id] })}
                  />
                </div>
                <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('assistant.projects.kb_hint')}</p>
                {linkedBases.length ? (
                  <ul className="flex flex-wrap gap-1.5">
                    {linkedBases.map((base) => (
                      <li key={base.id} className="flex items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] py-0.5 pr-0.5 pl-1.5 text-[length:var(--text-11)] text-[var(--text-secondary)]">
                        <FolderOpen size={11} className="shrink-0 text-[var(--text-quaternary)]" />
                        <span className="max-w-[200px] truncate">{base.name}</span>
                        <IconButton label={t('assistant.projects.kb_remove', { name: base.name })} size="sm" onClick={() => patch({ knowledgeBaseIds: draft.knowledgeBaseIds.filter((id) => id !== base.id) })}>
                          <X size={11} />
                        </IconButton>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-default)] px-3 py-4 text-center text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('assistant.projects.kb_empty')}</p>
                )}
              </div>
              <Field label={t('assistant.projects.knowledge')} hint={t('assistant.projects.knowledge_hint')}>
                <NoteScopePicker value={draft.noteScope} onChange={(ids) => patch({ noteScope: ids })} disabled={busy} />
              </Field>
              <Field label={t('assistant.projects.exclude_scope')} hint={t('assistant.projects.exclude_scope_hint')}>
                <NoteScopePicker value={draft.excludeScope} onChange={(ids) => patch({ excludeScope: ids })} disabled={busy} />
              </Field>
              <Field label={t('assistant.projects.notes')} hint={t('assistant.projects.notes_hint')}>
                <ProjectNotesPicker value={draft.noteIds} onChange={(ids) => patch({ noteIds: ids })} disabled={busy} />
              </Field>
            </div>
          )}

          {tab === 'mcp' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[length:var(--text-12-5)] text-[var(--text-primary)]">{t('assistant.projects.mcp_mode')}</span>
                <Segmented
                  value={draft.mcpMode}
                  options={[
                    { value: 'off', label: t('assistant.projects.mcp_off') },
                    { value: 'auto', label: t('assistant.projects.mcp_auto') },
                    { value: 'manual', label: t('assistant.projects.mcp_manual') },
                  ]}
                  onChange={(mcpMode) => patch({ mcpMode })}
                  size="sm"
                />
              </div>
              {draft.mcpMode === 'manual' && (
                <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('assistant.projects.mcp_manual_hint')}</p>
              )}
              <div>
                <p className="mb-1 text-[length:var(--text-12-5)] text-[var(--text-primary)]">{t('assistant.projects.mcp_servers')}</p>
                {mcpServers.length ? (
                  <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)]">
                    {mcpServers.map((server) => {
                      const checked = !draft.mcpServerIds.length || draft.mcpServerIds.includes(server.id)
                      return (
                        <div key={server.id} className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-2.5 py-1.5 last:border-b-0">
                          <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-secondary)]">{server.label}</span>
                          <Switch
                            checked={checked}
                            label={server.label}
                            disabled={draft.mcpMode === 'off'}
                            onChange={() => toggleServer(server.id)}
                          />
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <p className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('assistant.projects.mcp_none')}</p>
                )}
              </div>
            </div>
          )}

        </div>
      </div>
    </Modal>);
}
