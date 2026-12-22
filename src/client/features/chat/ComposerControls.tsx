/**
 * The composer's control row.
 *
 * Each control is a menu anchored to a bare icon. Five of them share one row with the attachment chips
 * and the send button, and a word beside each icon pushed the row past the width of the box it sits in:
 * which model answers, how much it is asked to think, how much context it is given, and whether a write
 * waits for a click. What each one is set to therefore travels in the accessible name and in the tooltip
 * a pointer gets, never in a word drawn next to it.
 *
 * All four are per-conversation settings the assistant already stores — the chips are the same switches
 * the settings page has, moved to where the decision is actually made.
 */
import { useEffect } from 'react'
import { Brain, Bot, Check, Eye, FilePlus2, FileText, FolderPlus, Gauge, Globe, Hash, Folder, Link2, MessageSquareQuote, Plus, Settings2, ShieldQuestion, Sparkles, Wand2, X } from 'lucide-react'
import type { AssistantModel, AssistantReasoning, AssistantSkill, AssistantToolMode, AssistantTurnScope, Project } from '@shared/assistant'
import { ASSISTANT_TOOL_MODES, TOKEN_STEPS } from '@shared/assistant'
import { iconForModel } from '@shared/assistant-icons'

import { t, type MessageKey } from '../../lib/i18n'
import { Menu, Tooltip, submenuFor, type MenuItem } from '../../components/overlay'

import { IconButton } from '../../components/primitives'
import { useAssistant } from './assistant-store'
import { modelOptionLabel } from './assistant-settings-shared'
import { AssistantIcon } from './AssistantIcon'

import { ControlChip, useMenuAnchor } from './composer-selection-controls'
export * from './composer-selection-controls'

export function ModelMenu({
  models,
  activeId,
  onPick,
  onManage,
  onVision,
  openRequest = 0,
}: {
  models: AssistantModel[]
  activeId: string | null
  onPick: (id: string) => void
  onManage: () => void
  onVision: (next: boolean) => void
  /**
   * How many times something outside this row has asked for the menu — the command palette, mostly.
   *
   * Counted rather than boolean because the second ask has to be able to raise a menu the reader closed in
   * between, and zero means nothing was asked, so a fresh mount never opens one by itself.
   */
  openRequest?: number
}) {
  const anchor = useMenuAnchor()
  useEffect(() => {
    if (openRequest) anchor.openMenu()
    // Only the ask itself moves the menu: an anchor rebuilt every render would reopen it on any keystroke.

  }, [openRequest])
  const active = models.find((model) => model.id === activeId)
  const providers = useAssistant((state) => state.providers)
  const providerFor = (model: AssistantModel) => providers.find((entry) => entry.id === model.providerId) ?? null
  // Two providers may offer the same vendor model id; a menu of bare names then presents two rows the
  // reader cannot tell apart. `modelOptionLabel` names the provider only where the name repeats.
  const displayName = (model: AssistantModel): string => modelOptionLabel(model, models, providers)
  // Automatic routing is decided by the worker, per turn, out of this same catalogue: while it is on, the
  // standing pick is the fallback and not the answer. Naming the standing pick anyway would credit one model
  // with every turn in the thread — the reader would have no way to notice that a different one answered,
  // which is the whole fact a turn's cost and a turn's quality turn on.
  const autoRoute = useAssistant((state) => state.settings?.autoRoute === true)
  const standing = active ? displayName(active) : t('assistant.composer.model_none')
  const activeIcon = active ? iconForModel(active, providerFor(active)) : ''
  const items: MenuItem[] = [
    ...models.map((model) => {
      const name = displayName(model)
      return {
        id: model.id,
        // The tick marks the row this menu moves, and under routing what it moves is the standing default,
        // not the model answering. The row has to say so in words: a bare name under a tick keeps the claim
        // the chip above just gave up, which is the exact contradiction automatic routing creates.
        label: autoRoute && model.id === activeId ? t('assistant.composer.model_auto_default', { model: name }) : name,
        icon: (
          <span className="relative flex size-4 items-center justify-center">
            <AssistantIcon value={iconForModel(model, providerFor(model))} size={16} />
            {model.id === activeId && (
              <Check
                size={9}
                strokeWidth={3}
                className="absolute -bottom-0.5 -right-0.5 rounded-full bg-[var(--bg-surface)] text-[var(--accent)]"
              />
            )}
          </span>
        ),
        onSelect: () => onPick(model.id),
      }
    }),
    {
      id: 'vision',
      label: t('assistant.model.vision'),
      icon: <Eye size={13} />,
      checked: active?.vision === true,
      separatorBefore: true,
      // The switch changes what this model is able to be shown, so it stays a statement about the standing
      // pick even while routing decides which model answers — that is the row the reader is setting.
      onSelect: () => onVision(!(active?.vision ?? false)),
    },
    { id: 'manage', label: t('assistant.composer.manage_models'), icon: <Settings2 size={13} />, onSelect: onManage },
  ]
  return (
    <>
      <ControlChip
        refObject={anchor.ref}
        label={t('assistant.composer.model')}
        // While routing is on the row is a rule, not a name: the chip has to be read as "Automatic routing"
        // and the standing pick moves down into the sentence that explains the rule (the hint below).
        value={autoRoute ? t('assistant.composer.model_auto') : standing}
        hint={autoRoute ? t('assistant.composer.model_auto_hint', { count: models.length, model: standing }) : undefined}
        icon={autoRoute ? <Sparkles size={12} /> : <AssistantIcon value={activeIcon} size={14} />}
        active={anchor.open}
        onClick={anchor.toggle}
      />
      <Menu anchor={anchor.ref} open={anchor.open} onClose={anchor.close} items={items} width={230} align="end" label={t('assistant.composer.model')} />
    </>
  )
}

/**
 * Which Agent answers this conversation.
 *
 * The project menu is the same row the conversation menu writes, moved to where the choice is made:
 * an Agent is the standing brief plus its model, tools and knowledge, so switching one is a change to
 * this thread and not to the account. "Default" is the absence of a project, never a row that could be
 * deleted by accident.
 */
export function ProjectMenu({
  projects,
  value,
  onPick,
  disabled,
}: {
  projects: Project[]
  value: string | null
  onPick: (id: string | null) => void
  disabled?: boolean
}) {
  const anchor = useMenuAnchor()
  const active = value ? projects.find((project) => project.id === value) ?? null : null
  const items: MenuItem[] = [
    {
      id: 'default',
      label: t('assistant.composer.agent_default'),
      icon: value === null ? <Check size={13} /> : <Bot size={13} />,
      onSelect: () => onPick(null),
    },
    ...projects.map((project) => ({
      id: project.id,
      label: project.name,
      icon: value === project.id ? <Check size={13} /> : <Bot size={13} />,
      onSelect: () => onPick(project.id),
    })),
  ]
  return (
    <>
      <ControlChip
        refObject={anchor.ref}
        label={t('assistant.composer.agent')}
        value={active?.name ?? t('assistant.composer.agent_default')}
        icon={<Bot size={12} />}
        active={anchor.open}
        disabled={disabled}
        onClick={anchor.toggle}
      />
      <Menu anchor={anchor.ref} open={anchor.open} onClose={anchor.close} items={items} width={220} align="end" label={t('assistant.composer.agent')} searchable={projects.length > 8} />
    </>
  )
}

export const REASONING_LABELS: Record<AssistantReasoning, MessageKey> = {  auto: 'assistant.reasoning.auto',
  off: 'assistant.reasoning.off',
  minimal: 'assistant.reasoning.minimal',
  low: 'assistant.reasoning.low',
  medium: 'assistant.reasoning.medium',
  high: 'assistant.reasoning.high',
  xhigh: 'assistant.reasoning.xhigh',
  max: 'assistant.reasoning.max',
}

export function ReasoningMenu({
  value,
  rungs,
  disabled,
  onChange,
}: {
  value: AssistantReasoning
  /** The levels this model's own service has, in the order it publishes them. */
  rungs: AssistantReasoning[]
  disabled: boolean
  onChange: (next: AssistantReasoning) => void
}) {
  const anchor = useMenuAnchor()
  const items: MenuItem[] = rungs.map((level) => ({
    id: level,
    label: t(REASONING_LABELS[level]),
    icon: level === value ? <Check size={13} /> : undefined,
    disabled: level !== 'auto' && level !== 'off' && disabled,
    onSelect: () => onChange(level),
  }))
  return (
    <>
      <ControlChip
        refObject={anchor.ref}
        label={t('assistant.composer.thinking')}
        value={t(REASONING_LABELS[value])}
        icon={<Brain size={12} />}
        active={anchor.open}
        onClick={anchor.toggle}
      />
      <Menu anchor={anchor.ref} open={anchor.open} onClose={anchor.close} items={items} width={180} align="end" label={t('assistant.composer.thinking')} />
    </>
  )
}

/** The token count, spelled the way the reference's slider spells it: 32K, 128K, 262K. */
export function formatContext(tokens: number): string {
  return tokens >= 1024 ? `${Math.round(tokens / 1024)}K` : `${tokens}`
}

export function ContextMenu({
  value,
  onPick,
}: {
  value: number | null
  onPick: (tokens: number | null) => void
}) {
  const anchor = useMenuAnchor()
  const items: MenuItem[] = [
    {
      id: 'global',
      label: t('assistant.context.follow_global'),
      icon: value === null ? <Check size={13} /> : <Gauge size={13} />,
      onSelect: () => onPick(null),
    },
    ...TOKEN_STEPS.map((tokens) => ({
      id: String(tokens),
      label: formatContext(tokens),
      icon: value === tokens ? <Check size={13} /> : undefined,
      onSelect: () => onPick(tokens),
    })),
  ]
  return (
    <>
      <ControlChip
        refObject={anchor.ref}
        label={t('assistant.composer.context')}
        value={value === null ? t('assistant.context.follow_global') : formatContext(value)}
        icon={<Gauge size={12} />}
        active={anchor.open}
        onClick={anchor.toggle}
      />
      <Menu anchor={anchor.ref} open={anchor.open} onClose={anchor.close} items={items} width={160} align="end" label={t('assistant.composer.context')} />
    </>
  )
}

/**
 * The web-search chip.
 *
 * It asks for a live web search this turn. What that means depends on the model: two protocols have a
 * vendor-side search tool that is sent as-is; where there is none the worker queries the search engine the
 * reader configured with its own tool, and only if that is not set either does it fall back to pinning a
 * search-capable tool from the reader's MCP servers. A switch that could do none of the three would be
 * worse than no switch, because it would be believed.
 */
const SEARCH_REF: React.RefObject<HTMLButtonElement | null> = { current: null }

export function WebSearchMenu({ value, onChange, available = true, reason }: {
  value: boolean
  onChange: (next: boolean) => void
  /**
   * Whether this model can search at all.
   *
   * Three channels carry the switch, the same three the runner resolves: the vendor's own search on this
   * protocol, the built-in tool against an engine the reader configured, or a search-capable tool from the
   * reader's MCP servers. When none of them holds, the switch is drawn disabled with the reason, because a
   * switch that turns on and does nothing is worse than one that cannot be pressed.
   */
  available?: boolean
  /**
   * Which channel is missing, for the reader who has to fix it.
   *
   * Said by the caller, which is the only place that knows what was checked: a disabled control that names
   * one door is a setting to change, while one that names none is a broken app.
   */
  reason?: string
}) {
  const on = value && available
  return (
    <ControlChip
      label={t('assistant.composer.search')}
      value={on ? t('assistant.search.on') : t('assistant.search.off')}
      icon={<Globe size={12} />}
      active={on}
      pressed={on}
      disabled={!available}
      hint={available ? t('assistant.search.hint') : (reason ?? t('assistant.search.unavailable'))}
      onClick={() => onChange(!value)}
      refObject={SEARCH_REF}
    />
  )
}

export function ApprovalMenu({ mode, onChange }: { mode: AssistantToolMode, onChange: (next: AssistantToolMode) => void }) {
  const anchor = useMenuAnchor()
  const items: MenuItem[] = ASSISTANT_TOOL_MODES.map((entry) => ({
    id: entry,
    label: t(`assistant.approval.${entry}` as 'assistant.approval.ask'),
    icon: mode === entry ? <Check size={13} /> : undefined,
    onSelect: () => onChange(entry),
  }))
  return (
    <>
      <ControlChip
        refObject={anchor.ref}
        label={t('assistant.composer.approval')}
        value={t(`assistant.approval.${mode}` as 'assistant.approval.ask')}
        icon={<ShieldQuestion size={12} />}
        active={anchor.open}
        onClick={anchor.toggle}
      />
      <Menu anchor={anchor.ref} open={anchor.open} onClose={anchor.close} items={items} width={190} align="end" label={t('assistant.composer.approval')} />
    </>
  )
}

/**
 * One row of the composer's skill submenu.
 *
 * `text` is what goes into the box — a saved skill shows its title and inserts its words, while the
 * app's own openers have nothing behind them but the label. `skill` is the saved row itself, and a row
 * that has one brings its tools, its knowledge and its model along with the words.
 */
export interface QuickSkillRow {
  id: string
  label: string
  text?: string
  skill?: AssistantSkill
}

export function PlusMenu({
  onFiles,
  onFolder,
  onUrl,
  onNote,
  onPinNote,
  onSkill,
  skills,
  onManageSkills,
}: {
  onFiles: () => void
  onFolder: () => void
  onUrl: () => void
  onNote: () => void
  /** Add a note to the turn as a chip rather than citing it in the words. */
  onPinNote: () => void
  onSkill: (row: QuickSkillRow) => void
  skills: QuickSkillRow[]
  onManageSkills: () => void
}) {
  const anchor = useMenuAnchor()
  // The submenu's own list and the keyboard/search list are built from one array, so the manager entry cannot
  // appear in one and be missing from the other.
  const skillRows: QuickSkillRow[] = [...skills, { id: '__manage', label: t('assistant.skills.manage') }]
  const items: MenuItem[] = [
    { id: 'note', label: t('assistant.attach.reference_note'), icon: <MessageSquareQuote size={13} />, onSelect: onNote },
    { id: 'pin-note', label: t('assistant.attach.pin_note'), icon: <FileText size={13} />, onSelect: onPinNote },
    { id: 'file', label: t('assistant.attach.add_file'), icon: <FilePlus2 size={13} />, onSelect: onFiles },
    { id: 'folder', label: t('assistant.attach.add_folder'), icon: <FolderPlus size={13} />, onSelect: onFolder },
    { id: 'url', label: t('assistant.attach.add_url'), icon: <Link2 size={13} />, onSelect: onUrl },
    {
      id: 'skills',
      label: t('assistant.attach.quick_skills'),
      icon: <Wand2 size={13} />,
      separatorBefore: true,
      subItems: skillRows.map((skillEntry) => ({ id: skillEntry.id, label: skillEntry.label })),
      // The app's own submenu renderer, because the bare one it replaces drew its rows straight onto
      // the page: with no panel background the composer's own words showed through the menu.
      submenu: submenuFor(skillRows.map((skillEntry) => ({
        id: skillEntry.id,
        label: skillEntry.label,
        onSelect: () => (skillEntry.id === '__manage' ? onManageSkills() : onSkill(skillEntry)),
      })), 220),
    },
  ]
  return (
    <>
      <IconButton ref={anchor.ref} label={t('assistant.attach.menu')} size="sm" onClick={anchor.toggle} className="size-7 rounded-[var(--r-md)]">
        <Plus size={15} />
      </IconButton>
      <Menu anchor={anchor.ref} open={anchor.open} onClose={anchor.close} items={items} width={220} label={t('assistant.attach.menu')} />
    </>
  )
}

/** Picks a note to write about; the assistant reads it with its own note tools. */
export const SCOPE_KIND_LABELS: Record<AssistantTurnScope['kind'], MessageKey> = {
  tag: 'assistant.scope.kind.tag',
  folder: 'assistant.scope.kind.folder',
  note: 'assistant.scope.kind.note',
}

function scopeIcon(kind: AssistantTurnScope['kind'], size: number) {
  if (kind === 'folder') return <Folder size={size} />
  if (kind === 'note') return <FileText size={size} />
  return <Hash size={size} />
}

/**
 * One scope the current turn is limited to, drawn as a control rather than a label.
 *
 * A chip that only shows a name hides two things the reader coming back to the composer needs: what the
 * pin actually does (it narrows what the assistant may read this turn), and where to change it (the `#`
 * picker). So the name of the chip says "this turn is limited to the folder …" in full, the body is a
 * button that reaches the control that changes it, and only the small X removes it. Nothing here opens a
 * settings page — it hands the reader back to the composer's own scope control.
 */
export function ScopeChip({ scope, onDrop, onOpenScopes }: {
  scope: AssistantTurnScope
  onDrop: () => void
  onOpenScopes: () => void
}) {
  const name = t('assistant.scope.chip', { kind: t(SCOPE_KIND_LABELS[scope.kind]), name: scope.name })
  return (
    <Tooltip label={t('assistant.scope.open')}>
      <span className="flex max-w-full items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-default)] bg-[var(--bg-sunken)] py-[var(--r-1)] pl-0.5 pr-0.5 text-[length:var(--text-11)] text-[var(--text-secondary)]">
        <button
          type="button"
          aria-label={name}
          onClick={onOpenScopes}
          className="inline-flex min-w-0 items-center gap-1 rounded-[var(--r-sm)] px-1 py-0.5 transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
        >
          <span aria-hidden className="shrink-0">{scopeIcon(scope.kind, 11)}</span>
          <span className="min-w-0 truncate">{scope.name}</span>
        </button>
        <button
          type="button"
          aria-label={t('assistant.trigger.drop_scope', { name: scope.name })}
          onClick={onDrop}
          className="ink-tap-pad relative flex size-4 shrink-0 items-center justify-center rounded-full text-[var(--text-tertiary)] hover:text-[var(--danger)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
        >
          <X size={9} />
        </button>
      </span>
    </Tooltip>
  )
}

/**
 * What a stored answer was allowed to read, spelled out where the reader can actually find it.
 *
 * The turn's scopes are stored with the message, but stored is not the same as surfaced: a chip that only
 * carries a mouse `title` is invisible to a keyboard and to a screen reader, and to a reader coming back
 * to an old thread it is the whole point — knowing the answer only saw this folder. So the names are in
 * the accessible text, grouped under a label that says what they limit, not hidden behind a hover.
 */
export function AnswerScopeProvenance({ scopes }: { scopes: AssistantTurnScope[] }) {
  if (!scopes.length) return null
  return (
    <div
      role="group"
      aria-label={t('assistant.scope.answer_saw')}
      className="flex flex-wrap items-center gap-1 text-[length:var(--text-10)] text-[var(--text-quaternary)]"
    >
      <span className="shrink-0">{t('assistant.scope.answer_saw')}</span>
      {scopes.map((scope) => (
        <span
          key={`${scope.kind}:${scope.id}`}
          className="inline-flex max-w-[180px] items-center gap-1 truncate rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-1.5 py-0.5"
        >
          <span aria-hidden className="shrink-0">{scopeIcon(scope.kind, 10)}</span>
          <span className="min-w-0 truncate">
            {t(SCOPE_KIND_LABELS[scope.kind])} · {scope.name}
          </span>
        </span>
      ))}
    </div>
  )
}

