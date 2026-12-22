/** Assistant model list, provider card, and preset selector components. */
/**
 * The model tab: which provider answers, and which of its models are on.
 *
 * The provider rows and the add-provider form are one surface, because the form is how a provider
 * arrives — including the question it asks the vendor before anything is saved, so the ids it stores are
 * the ones that key can really call rather than a preset's guess.
 */
import { useCallback, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { AudioLines, Brain, Check, ChevronDown, Download, Eye, GalleryVerticalEnd, Image, KeyRound, MoreHorizontal, Plus, Power, Search, Settings2, Trash2, Wand2, Wrench } from 'lucide-react'
import { type AssistantKeyProbe, type AssistantModel, type AssistantModelKind, type AssistantModelPurpose, type AssistantProtocol, type AssistantProvider } from '@shared/assistant'
import { PROVIDER_PRESETS } from '@shared/assistant'
import { iconForModel, iconForProvider } from '@shared/assistant-icons'

import { AssistantIcon } from './AssistantIcon'

import { ProviderKeys, useProviderBalances, WalletChips } from './ProviderKeys'
import { cn } from '../../lib/cn'
import { matchesQuery } from '../../lib/fuzzy'
import { t, type MessageKey } from '../../lib/i18n'
import { IconButton } from '../../components/primitives'
import { Field, Input, useRovingRadio } from '../../components/form'
import { Menu, Tooltip, confirm, useClickOutside, useEscape, type MenuItem } from '../../components/overlay'

import { useAssistant } from './assistant-store'
import { PROTOCOL_LABELS, storedKeyLabel } from './assistant-settings-shared'

/**
 * One model in the choice: the radio, a short read-only account of what it can do, and one menu holding
 * every control that changes it. Six unlabelled icons in a row could not say which was a switch, which
 * was pressed and which was about to delete the row; the words and the checked menu rows do, and the
 * row keeps a single extra tab stop.
 */
export function ModelRow({ provider, model, active, itemRef, tabIndex, keyHandler, onEdit }: {
  provider: AssistantProvider
  model: AssistantModel
  active: boolean
  itemRef: (element: HTMLButtonElement | null) => void
  tabIndex: 0 | -1
  keyHandler: (event: ReactKeyboardEvent<HTMLButtonElement>) => void
  onEdit: (model: AssistantModel) => void
}) {
  const activateModel = useAssistant((state) => state.activateModel)
  const updateModel = useAssistant((state) => state.updateModel)
  const removeModel = useAssistant((state) => state.removeModel)
  const [menuOpen, setMenuOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const mark = specialMark(model)
  const capabilities = [
    model.reasoning !== 'off' ? t('assistant.model.reasoning_short') : null,
    model.supportsTools ? t('assistant.model.tools_short') : null,
    model.vision ? t('assistant.model.vision_short') : null,
  ].filter((label): label is string => label !== null)
  const optionsLabel = t('assistant.chat.options', { title: model.label })

  const remove = () => {
    // Deleting a model is one click from a row of them and there is no way back: its turns keep the
    // label but the fallback chain that named it stops one model short.
    void confirm({
      title: t('assistant.settings.delete_model'),
      description: t('assistant.settings.delete_model_hint', { label: model.label }),
      confirmLabel: t('assistant.settings.delete_model'),
      tone: 'danger',
    }).then((yes) => { if (yes) void removeModel(model.id) })
  }

  const items: MenuItem[] = [
    { id: 'edit', label: t('assistant.model.edit'), icon: <Settings2 size={13} />, onSelect: () => onEdit(model) },
    {
      id: 'reasoning', label: t('assistant.model.reasoning_short'), icon: <Brain size={13} />,
      checked: model.reasoning !== 'off', separatorBefore: true,
      onSelect: () => void updateModel(model.id, { reasoning: model.reasoning === 'off' ? 'auto' : 'off' }),
    },
    {
      id: 'tools', label: t('assistant.model.tools_short'), icon: <Wrench size={13} />,
      checked: model.supportsTools,
      onSelect: () => void updateModel(model.id, { supportsTools: !model.supportsTools }),
    },
    {
      id: 'vision', label: t('assistant.model.vision_short'), icon: <Eye size={13} />,
      checked: model.vision,
      onSelect: () => void updateModel(model.id, { vision: !model.vision }),
    },
    {
      id: 'shown', label: t('assistant.model.shown'), icon: <Power size={13} />,
      checked: model.enabled,
      onSelect: () => void updateModel(model.id, { enabled: !model.enabled }),
    },
    {
      id: 'delete', label: t('assistant.settings.delete_model'), icon: <Trash2 size={13} />,
      tone: 'danger', separatorBefore: true, onSelect: remove,
    },
  ]

  return (
    <div className={cn(
      'relative flex items-center rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2 py-1.5',
      'transition-[background-color,border-color] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
      active ? 'bg-[var(--accent-softer)]' : 'hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]',
    )}>
      {/* The default is named by a bar and a word; danger red on this screen belongs to failures. */}
      {active && <span aria-hidden className="absolute inset-y-1.5 left-0 w-[var(--sp-0-75)] rounded-r-[var(--r-sm)] bg-[var(--accent)]" />}
      <button
        ref={itemRef}
        type="button"
        role="radio"
        aria-checked={active}
        tabIndex={tabIndex}
        onKeyDown={keyHandler}
        onClick={() => void activateModel(model.id)}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left text-[length:var(--text-12-5)]',
          active ? 'text-[var(--accent-on-soft)]' : 'text-[var(--text-secondary)]',
        )}
      >
        <AssistantIcon
          value={iconForModel(model, provider)}
          size={20}
          className={active ? 'ring-1 ring-[var(--accent)]' : undefined}
        />
        {mark && (
          <Tooltip label={t(mark.key)}>
            <span aria-hidden className="shrink-0 text-[var(--text-quaternary)]">{mark.icon}</span>
          </Tooltip>
        )}
        <span className="min-w-0 flex-1 truncate">{model.label}</span>
        {active && (
          <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-1.5 text-[length:var(--text-10-5)] text-[var(--accent-on-soft)]">
            {t('assistant.model.default')}
          </span>
        )}
        <span className="hidden shrink-0 font-mono text-[length:var(--text-10-5)] text-[var(--text-quaternary)] md:block">{model.model}</span>
      </button>
      {/* Read-only words: a capability is no longer something a colour has to say on its own. */}
      {capabilities.length > 0 && (
        <span className="ml-1 hidden max-w-[120px] shrink-0 truncate text-[length:var(--text-10-5)] text-[var(--text-tertiary)] lg:block">
          {capabilities.join(' · ')}
        </span>
      )}
      <span ref={anchor} className="ink-model-options ml-1 shrink-0">
        <IconButton label={optionsLabel} size="sm" onClick={() => setMenuOpen((open) => !open)}>
          <MoreHorizontal size={14} />
        </IconButton>
      </span>
      <Menu anchor={anchor} open={menuOpen} onClose={() => setMenuOpen(false)} items={items} label={optionsLabel} />
    </div>
  )
}

/**
 * The mark a model wears when it is not a plain text chat model.
 *
 * A picture generator sitting in a list of chat models is the one thing the name alone does not say, and
 * the row has no words left for it. Null for the ordinary case, so the icons that mean something are the
 * only ones drawn.
 */
export function specialMark(model: AssistantModel): { key: MessageKey, icon: React.ReactNode } | null {
  const purpose: Partial<Record<AssistantModelPurpose, { key: MessageKey, icon: React.ReactNode }>> = {
    image_generate: { key: 'assistant.model.purpose.image_generate', icon: <Image size={12} /> },
    image_edit: { key: 'assistant.model.purpose.image_edit', icon: <Wand2 size={12} /> },
    realtime: { key: 'assistant.model.purpose.realtime', icon: <AudioLines size={12} /> },
  }
  const kind: Partial<Record<AssistantModelKind, { key: MessageKey, icon: React.ReactNode }>> = {
    embedding: { key: 'assistant.model.kind.embedding', icon: <GalleryVerticalEnd size={12} /> },
    rerank: { key: 'assistant.model.kind.rerank', icon: <GalleryVerticalEnd size={12} /> },
  }
  return purpose[model.purpose] ?? kind[model.kind] ?? null
}

/**
 * The id a provider's own name wears.
 *
 * Derived from the provider id rather than from `useId`, because the name and the list of models it labels
 * are rendered by two components and a screen reader needs one address for both.
 */
export const providerLabelId = (providerId: string): string => `assistant-provider-${providerId}`

/**
 * The extra addresses a saved provider carries, minus the one for the wire it is called on.
 *
 * The form draws boxes for the *other* protocols only, so an entry for the provider's own protocol is
 * one it can neither show nor clear. Left in the draft, such a value was still judged and sent: an
 * invalid one disabled the save over a box that was not on screen, and a stored one could be refused
 * by the route under a field the reader had no way to reach.
 */
export function otherEndpoints(
  endpoints: Partial<Record<AssistantProtocol, string>>,
  protocol: AssistantProtocol,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [entry, url] of Object.entries(endpoints)) {
    if (entry !== protocol && typeof url === 'string') out[entry] = url
  }
  return out
}

/**
 * One provider's models, as the choice between them that it is.
 *
 * Activating a model picks exactly one of the row, and every row already says so with `role="radio"`. What
 * was missing is the group those radios belong to: its name, one stop in the tab order instead of one per
 * model, and the arrows that move the choice. `useRovingRadio` is the helper the segmented control already
 * uses, so the keys mean the same thing here as they do everywhere else in the app.
 */
export function ModelList({ provider, models, activeModelId, labelId, onEdit }: {
  provider: AssistantProvider
  models: readonly AssistantModel[]
  activeModelId: string | null
  /** The id of the provider's own name, which is what labels this group. */
  labelId: string
  onEdit: (model: AssistantModel) => void
}) {
  const activateModel = useAssistant((state) => state.activateModel)
  const roving = useRovingRadio(models.map((model) => model.id), activeModelId ?? '', (id) => void activateModel(id))
  return (
    <div role="radiogroup" aria-labelledby={labelId} className="flex flex-col gap-1 pl-9">
      {models.map((model, index) => (
        <ModelRow
          key={model.id}
          provider={provider}
          model={model}
          active={activeModelId === model.id}
          itemRef={roving.setItemRef(index)}
          tabIndex={roving.tabIndexFor(index)}
          keyHandler={roving.keyHandlerFor(index)}
          onEdit={onEdit}
        />
      ))}
    </div>
  )
}

/**
 * One provider's card: its own row, the keys it rotates through, and the models switched on under it.
 *
 * The card is the smallest thing that can answer "what is this provider worth to me", which is why the
 * balance lives here rather than in the tab: one read of the wallet feeds the chips in the header and the
 * rows in the ring below, so the two can never show two different numbers for the same key.
 */
export function ProviderCard({ provider, models, activeModelId, onEditProvider, onPickModels, onAddModel, onEditModel }: {
  provider: AssistantProvider
  models: AssistantModel[]
  activeModelId: string | null
  onEditProvider: (provider: AssistantProvider) => void
  onPickModels: (provider: AssistantProvider) => void
  onAddModel: (provider: AssistantProvider) => void
  onEditModel: (model: AssistantModel) => void
}) {
  const removeProvider = useAssistant((state) => state.removeProvider)
  const wallet = useProviderBalances(provider)
  const [hasFailedKey, setHasFailedKey] = useState(false)
  const onProbes = useCallback((probes: AssistantKeyProbe[]) => {
    setHasFailedKey(probes.some((entry) => entry.outcome === 'failed'))
  }, [])

  return (
    <div className={cn(
      'flex flex-col gap-1.5 rounded-[var(--r-md)] border border-transparent py-3',
      hasFailedKey && 'border-[color-mix(in_oklab,var(--danger)_35%,transparent)] bg-[color-mix(in_oklab,var(--danger)_5%,transparent)]',
    )}>
      <div className="flex items-center gap-2.5">
        {/* The brand says who answers; the small key badge keeps the one fact about this provider that
            costs a round trip to learn without taking the vendor's mark away. */}
        <span className="relative shrink-0">
          <AssistantIcon value={iconForProvider(provider)} size={28} />
          <span
            aria-hidden
            className={cn(
              'absolute -bottom-1 -right-1 flex size-3.5 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]',
              provider.hasKey ? 'text-[var(--accent)]' : 'text-[var(--text-quaternary)]',
            )}
          >
            <KeyRound size={9} />
          </span>
        </span>
        <div className="min-w-0 flex-1">
          <p id={providerLabelId(provider.id)} className="truncate text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{provider.label}</p>
          <p className="truncate text-[length:var(--text-11)] text-[var(--text-quaternary)]">
            {PROTOCOL_LABELS[provider.protocol]?.()} · {provider.baseUrl} · {storedKeyLabel(provider)}
          </p>
        </div>
        <WalletChips wallet={wallet} />
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton label={t('assistant.settings.edit_provider')} size="xs" onClick={() => onEditProvider(provider)}>
            <Settings2 size={13} />
          </IconButton>
          <IconButton label={t('assistant.picker.open')} size="xs" onClick={() => onPickModels(provider)}>
            <Download size={13} />
          </IconButton>
          <IconButton label={t('assistant.settings.add_model')} size="xs" onClick={() => onAddModel(provider)}>
            <Plus size={13} />
          </IconButton>
          <IconButton
            label={t('assistant.settings.delete_provider')}
            size="xs"
            onClick={() => {
              void confirm({
                title: t('assistant.settings.delete_provider'),
                description: t('assistant.settings.delete_provider_hint', { label: provider.label }),
                confirmLabel: t('assistant.settings.delete_provider'),
                tone: 'danger',
              }).then((yes) => {
                if (yes) void removeProvider(provider.id)
              })
            }}
          >
            <Trash2 size={13} />
          </IconButton>
        </div>
      </div>
      <ProviderKeys provider={provider} wallet={wallet} onProbes={onProbes} />
      {models.length === 0 ? (
        <p className="pl-9 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('assistant.settings.no_models')}</p>
      ) : (
        <ModelList
          provider={provider}
          models={models}
          activeModelId={activeModelId}
          labelId={providerLabelId(provider.id)}
          onEdit={onEditModel}
        />
      )}
    </div>
  )
}

/**
 * Which vendor a new provider is, as a list that can be searched rather than a `<select>` that can only be
 * scrolled. Eight presets over two alphabets is already past the point where the reader knows the name they
 * want and would rather type it: the label, the id and the address are all searched, so a reader who
 * remembers "openrouter" or "api.moonshot.cn" but not the display name still finds the row.
 *
 * The panel is drawn in the dialog beside its trigger instead of being portalled over it: a menu on the
 * document body sits outside the focus trap the dialog installs, so its rows would be reachable by pointer
 * and unreachable by keyboard.
 */
export function PresetPicker({ value, onPick }: { value: string, onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const panelId = useId()
  const boxRef = useRef<HTMLDivElement>(null)
  const chosen = PROVIDER_PRESETS.find((entry) => entry.id === value) ?? PROVIDER_PRESETS[0]!
  const rows = PROVIDER_PRESETS.filter((entry) => matchesQuery(`${entry.label} ${entry.id} ${entry.baseUrl}`, query))
  useEscape(open, () => setOpen(false))
  // The trigger is inside the watched box, so opening and closing are the trigger's own decision.
  useClickOutside([boxRef], open, () => setOpen(false))

  return (
    <div ref={boxRef} className="flex flex-col gap-2">
      <Field label={t('assistant.settings.preset')}>
        <button
          type="button"
          aria-expanded={open}
          {...(open ? { 'aria-controls': panelId } : {})}
          onClick={() => {
            setQuery('')
            setOpen((current) => !current)
          }}
          className={cn(
            'flex h-11 w-full items-center justify-between gap-2 rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-inset)] px-2.5 text-left md:h-[34px]',
            'transition-[border-color,box-shadow] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:border-[var(--border-strong)]',
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <AssistantIcon value={chosen.icon} size={16} />
            <span className="truncate text-[length:var(--text-13)] text-[var(--text-primary)]">{chosen.label}</span>
          </span>
          <ChevronDown size={14} className={cn('shrink-0 text-[var(--text-tertiary)] transition-transform duration-[var(--dur-fast)]', open && 'rotate-180')} />
        </button>
      </Field>

      {open && (
        <div id={panelId} className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-1.5">
          <Input
            autoFocus
            leading={<Search size={13} />}
            value={query}
            aria-label={t('assistant.settings.preset_search')}
            placeholder={t('assistant.settings.preset_search')}
            className="h-8 text-[length:var(--text-12)]"
            onChange={(event) => setQuery(event.target.value)}
          />
          {rows.length === 0 ? (
            <p className="px-2 py-3 text-center text-[length:var(--text-12)] text-[var(--text-quaternary)]">{t('assistant.settings.preset_none')}</p>
          ) : (
            <ul className="mt-1 max-h-[190px] overflow-y-auto">
              {rows.map((entry) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    aria-current={entry.id === value}
                    onClick={() => {
                      onPick(entry.id)
                      setOpen(false)
                    }}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-left text-[length:var(--text-12-5)]',
                      'transition-colors duration-[var(--dur-fast)]',
                      entry.id === value
                        ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    <AssistantIcon value={entry.icon} size={18} />
                    <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                    {entry.id === value && <Check size={13} className="shrink-0" />}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

