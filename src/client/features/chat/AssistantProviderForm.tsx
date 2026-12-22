/** Form for adding an assistant provider and model. */
/**
 * The model tab: which provider answers, and which of its models are on.
 *
 * The provider rows and the add-provider form are one surface, because the form is how a provider
 * arrives — including the question it asks the vendor before anything is saved, so the ids it stores are
 * the ones that key can really call rather than a preset's guess.
 */
import { useEffect, useMemo, useState } from 'react'
import { Check, Download, Eye, EyeOff, KeyRound, Plus } from 'lucide-react'
import { type AssistantKeyProbeOutcome, type AssistantKeyProbeReason, type AssistantProtocol, type AssistantProvider, type ReasoningDialect } from '@shared/assistant'
import { ASSISTANT_PROTOCOLS, MAX_PROVIDER_KEYS, PROVIDER_PRESETS, endpointFieldState, parseProviderKeys } from '@shared/assistant'
import { iconForModel, iconForProvider } from '@shared/assistant-icons'
import { dialectsForProtocol } from '@shared/reasoning'

import { AssistantIconField } from './AssistantIconPicker'

import { ModelPickerDialog } from './ModelPickerDialog'

import { cn } from '../../lib/cn'
import { api } from '../../lib/api'

import { t, type MessageKey } from '../../lib/i18n'
import { Button, Divider } from '../../components/primitives'
import { Field, Input, Select, Switch } from '../../components/form'
import { Modal } from '../../components/overlay'

import { useAssistant, type ReportFailure, type WriteFailure } from './assistant-store'
import { DIALECT_LABELS, PROTOCOL_LABELS, SaveFailure, refusalFor } from './assistant-settings-shared'

import { PresetPicker, otherEndpoints } from './AssistantModelList'

/** One typed key's answer, keyed by its last four characters because a draft has no row to hang on. */
interface DraftProbe {
  keyHint: string
  outcome: AssistantKeyProbeOutcome
  reason: AssistantKeyProbeReason | null
  latencyMs: number | null
}

export function ProviderForm({ open, provider, onClose, onCreated }: {
  open: boolean
  provider?: AssistantProvider | null
  onClose: () => void
  /** The saved provider, so the caller can go straight on to listing what its key can actually call. */
  onCreated?: (provider: AssistantProvider) => void
}) {
  const addProvider = useAssistant((state) => state.addProvider)
  const updateProvider = useAssistant((state) => state.updateProvider)
  const editing = provider ?? null
  const [preset, setPreset] = useState(PROVIDER_PRESETS[0]!.id)
  const [label, setLabel] = useState('')
  const [icon, setIcon] = useState(PROVIDER_PRESETS[0]!.icon)
  const [baseUrl, setBaseUrl] = useState(PROVIDER_PRESETS[0]!.baseUrl)
  const [protocol, setProtocol] = useState<AssistantProtocol>(PROVIDER_PRESETS[0]!.protocol)
  const [apiKey, setApiKey] = useState('')
  const [models, setModels] = useState(PROVIDER_PRESETS[0]!.models.join(', '))
  const [extra, setExtra] = useState<Record<string, string>>({})
  // '' is "read it off the address". A pin the chosen protocol cannot honour is dropped rather than
  // offered: the two wires do not share a thinking shape, so one that no longer fits would only build a
  // body the far end ignores.
  const [dialect, setDialect] = useState<ReasoningDialect | ''>('')
  /** Keep one key for every turn instead of rotating: the reader's own cost/stability trade. */
  const [sticky, setSticky] = useState(false)
  /** Whether the key box shows what was typed. The plaintext is the reader's own, not a stored secret. */
  const [showKey, setShowKey] = useState(false)
  const [draftProbes, setDraftProbes] = useState<DraftProbe[]>([])
  const [probing, setProbing] = useState(false)
  /** A refused probe is its own fact, not a failed save: it gets a line of its own under the test button. */
  const [probeFailure, setProbeFailure] = useState<string | null>(null)
  /** How many keys this provider already rotates through, so an edit names the ring it is adding to. */
  const [ringCount, setRingCount] = useState(0)
  const [listing, setListing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<WriteFailure | null>(null)
  const chosen = PROVIDER_PRESETS.find((entry) => entry.id === preset) ?? PROVIDER_PRESETS[0]!
  const dialectChoices = dialectsForProtocol(protocol)
  const pinned = dialect && dialectChoices.includes(dialect) ? dialect : ''
  // The addresses drawn under the primary one are the *other* wires'. An entry for the wire the form is
  // on is never a field the reader can see, so it is neither checked nor sent: a value no box shows is one
  // the reader cannot correct, and letting it block the save left a disabled button with no reason on
  // screen.
  const extraProtocols = useMemo(() => ASSISTANT_PROTOCOLS.filter((entry) => entry !== protocol), [protocol])

  // Which box says what, and why the save would be refused. The optional addresses are checked here for
  // the same reason the route checks them: a browser can autocomplete a username into a text box sitting
  // above a password field, and that must not read as "adding a provider is broken".
  const problems = useMemo(() => {
    const out: Record<string, string> = {}
    const primary = endpointFieldState(baseUrl)
    if (primary !== 'ok') out.base_url = primary === 'empty' ? t('assistant.settings.address_missing') : t('assistant.settings.address_invalid')
    for (const entry of extraProtocols) {
      if (endpointFieldState(extra[entry] ?? '') === 'invalid') out[entry] = t('assistant.settings.address_invalid')
    }
    if (parseProviderKeys(apiKey).length > MAX_PROVIDER_KEYS) {
      out.api_key = t('assistant.settings.api_key_too_many', { max: MAX_PROVIDER_KEYS })
    }
    return out
  }, [baseUrl, extra, extraProtocols, apiKey])
  const sendable = Object.fromEntries(
    extraProtocols
      .map((entry) => [entry, extra[entry]] as const)
      .filter(([, url]) => endpointFieldState(url ?? '') === 'ok'),
  )
  // Listing needs both halves to be worth sending; the button says which one is missing instead of
  // opening a dialog that can only fail.
  const canList = parseProviderKeys(apiKey).length > 0 && endpointFieldState(baseUrl) === 'ok'
  // A draft with keys tests what was typed; an edit with an untouched box tests what is stored.
  const canProbe = endpointFieldState(baseUrl) === 'ok'
    && (parseProviderKeys(apiKey).length > 0 || Boolean(editing?.hasKey))

  /**
   * Switching the wire a provider is called on, and taking its address with it.
   *
   * The boxes under the primary address are the *other* wires' addresses, so the one just chosen stops
   * being drawn the moment it becomes the primary wire. Its text moves into the address box rather than
   * staying behind: a value no field shows is still a value the form would have judged and sent, and a
   * reader facing a disabled save or a refusal naming a box they cannot see has no way to fix either.
   */
  const switchProtocol = (next: AssistantProtocol) => {
    const moved = (extra[next] ?? '').trim()
    setProtocol(next)
    // A bare scheme is "nothing was entered", so it must not overwrite a usable address.
    if (moved && endpointFieldState(moved) !== 'empty') setBaseUrl(moved)
    setExtra((current) => {
      if (!(next in current)) return current
      const rest = { ...current }
      delete rest[next]
      return rest
    })
  }

  useEffect(() => {
    if (!open) return
    setListing(false)
    setFailure(null)
    if (editing) {
      // An edit starts from what is stored, not from a preset that would overwrite the reader's address.
      setLabel(editing.label)
      setIcon(editing.icon)
      setBaseUrl(editing.baseUrl)
      setProtocol(editing.protocol)
      // A stored entry for the provider's own wire is dropped here: the address box above already
      // carries that wire, and a second copy this form cannot show is what used to disable the save.
      setExtra(otherEndpoints(editing.endpoints, editing.protocol))
      setDialect(editing.reasoningDialect ?? '')
      setSticky(editing.sticky)
      setDraftProbes([])
      setShowKey(false)
      void api.assistant.providerKeys(editing.id)
        .then((answer) => setRingCount(answer.keys.length + (editing.hasKey ? 1 : 0)))
        .catch(() => setRingCount(editing.hasKey ? 1 : 0))
      setModels('')
      setApiKey('')
      return
    }
    setLabel(chosen.label)
    setIcon(chosen.icon)
    setBaseUrl(chosen.baseUrl)
    setProtocol(chosen.protocol)
    setModels(chosen.models.join(', '))
    setApiKey('')
    setExtra({})
    setDialect('')
    setSticky(false)
    setDraftProbes([])
    setShowKey(false)
    setRingCount(0)
  }, [open, chosen, editing])

  // An edit opens with an empty password box because the plaintext is not ours to show again. The box
  // still has to state that a key is stored — its last four characters while the store keeps them, and
  // the hint that blank means "keep" — or the empty box reads as a key that was lost.
  const storedHint = editing?.hasKey ? editing.keyHint : ''
  const apiKeyPlaceholder = editing?.hasKey
    ? (storedHint
      ? t('assistant.settings.api_key_saved_placeholder', { hint: storedHint })
      : t('assistant.settings.api_key_saved_placeholder_nohint'))
    : t('assistant.settings.api_key_placeholder')
  const apiKeyHint = editing?.hasKey
    ? (storedHint
      ? t('assistant.settings.api_key_edit_hint', { hint: storedHint })
      : t('assistant.settings.api_key_edit_hint_nohint'))
    : t('assistant.settings.api_key_hint')
  // The box is one ring rather than one credential. What the reader sees here is what the route parses,
  // so the count and the cap have to be visible before the save rather than discovered after it.
  const keyCount = parseProviderKeys(apiKey).length
  const apiKeyFieldHint = [
    apiKeyHint,
    t('assistant.settings.api_key_multi', { max: MAX_PROVIDER_KEYS }),
    keyCount > 1 ? t('assistant.settings.api_key_count', { count: keyCount }) : '',
  ].filter(Boolean).join(' ')

  /**
   * Asks the provider about the keys in front of the reader.
   *
   * A draft is tested as typed and never stored; an edit whose box is untouched tests the stored ring,
   * which is the same question asked of the keys that are already in rotation.
   */
  const probeDraft = async () => {
    if (probing) return
    setProbing(true)
    setDraftProbes([])
    setProbeFailure(null)
    try {
      const typed = parseProviderKeys(apiKey)
      if (typed.length) {
        // The worker only probes addresses this account already saved. An edit names that row so the
        // draft keys are tried against its stored baseUrl instead of an arbitrary typed host.
        const answer = await api.assistant.probeDraftKeys({
          protocol,
          baseUrl: baseUrl.trim(),
          apiKeys: typed,
          ...(editing ? { providerId: editing.id } : {}),
        })
        setDraftProbes(answer.results)
      } else if (editing) {
        const answer = await api.assistant.probeProviderKeys(editing.id)
        setDraftProbes(answer.results.map((entry) => ({
          keyHint: entry.keyHint, outcome: entry.outcome, reason: entry.reason, latencyMs: entry.latencyMs,
        })))
        setRingCount(answer.results.length)
      }
    } catch (error) {
      // A refused probe says nothing about the save: report it here, never as a "save failed" line.
      setProbeFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setProbing(false)
    }
  }

  // The save and its answer, in one place: the dialog stays open with the draft intact unless the write
  // says it landed, and the reason it refused is printed here rather than arriving as a toast over a
  // closed panel.
  const submit = async () => {
    if (saving) return
    setSaving(true)
    setFailure(null)
    if (editing) {
      const ok = await updateProvider(editing.id, {
        label: label.trim(),
        icon,
        protocol,
        baseUrl: baseUrl.trim(),
        endpoints: sendable,
        reasoningDialect: pinned || null,
        sticky,
        // A blank box means "keep the stored key", not "forget it": an untouched field is not
        // sent at all, and the worker keeps the ciphertext for a patch that carries no key.
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      }, setFailure)
      setSaving(false)
      if (ok) onClose()
      else setFailure(refusalFor)
      return
    }
    // Saving is also the moment the vendor can be asked what it offers, so the form hands the
    // created row back and the caller opens the listing on it.
    const created = await addProvider({
      label: label.trim(),
      icon,
      protocol,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      endpoints: sendable,
      reasoningDialect: pinned || null,
      sticky,
      models: models.split(',').map((entry) => entry.trim()).filter(Boolean),
    }, setFailure)
    setSaving(false)
    if (!created) {
      setFailure(refusalFor)
      return
    }
    onClose()
    onCreated?.(created)
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      // Closing a form whose save is still on the wire is how a draft gets lost, so the gestures that
      // would do it are put away until the write answers.
      dismissible={!saving}
      title={editing ? t('assistant.settings.edit_provider') : t('assistant.settings.add_provider')}
      width={520}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
          <Button
            icon={editing ? <Check size={14} /> : <Plus size={14} />}
            loading={saving}
            disabled={!label.trim() || Object.keys(problems).length > 0}
            onClick={() => void submit()}
          >
            {editing ? t('assistant.settings.edit_provider') : t('assistant.settings.add_provider')}
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3">
        {!editing && <PresetPicker value={preset} onPick={setPreset} />}
        <Field label={t('assistant.settings.provider_name')}>
          <Input value={label} maxLength={60} autoComplete="off" onChange={(event) => setLabel(event.target.value)} />
        </Field>
        <AssistantIconField
          value={icon}
          fallback={iconForProvider({ icon: '', label, baseUrl })}
          onChange={setIcon}
        />
        <Field label={t('assistant.settings.protocol')}>
          <Select value={protocol} onChange={(event) => switchProtocol(event.target.value as AssistantProtocol)}>
            {ASSISTANT_PROTOCOLS.map((entry) => <option key={entry} value={entry}>{PROTOCOL_LABELS[entry]?.()}</option>)}
          </Select>
        </Field>
        <Field label={t('assistant.settings.dialect')} hint={t('assistant.settings.dialect_hint')}>
          <Select aria-label={t('assistant.settings.dialect')} value={pinned} onChange={(event) => setDialect(event.target.value as ReasoningDialect | '')}>
            <option value="">{t('assistant.settings.dialect.auto')}</option>
            {dialectChoices.map((entry) => (
              <option key={entry} value={entry}>{t(DIALECT_LABELS[entry])}</option>
            ))}
          </Select>
        </Field>
        <div className="flex items-start gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2.5 py-2">
          <Switch checked={sticky} label={t('assistant.settings.sticky')} onChange={setSticky} />
          <div className="min-w-0 flex-1">
            <p className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('assistant.settings.sticky')}</p>
            <p className="mt-0.5 text-[length:var(--text-11)] leading-snug text-[var(--text-quaternary)]">{t('assistant.settings.sticky_hint')}</p>
          </div>
        </div>
        <Field label={t('assistant.settings.base_url')} hint={problems.base_url ?? t('assistant.settings.base_url_hint')}>
          <Input
            value={baseUrl}
            maxLength={300}
            autoComplete="off"
            invalid={Boolean(problems.base_url)}
            onChange={(event) => setBaseUrl(event.target.value)}
            className="font-mono text-[length:var(--text-12)]"
          />
        </Field>
        {extraProtocols.map((entry) => (
          <Field
            key={entry}
            label={`${t('assistant.settings.endpoint_other')} · ${PROTOCOL_LABELS[entry]?.()}`}
            hint={problems[entry] ?? t('assistant.settings.endpoint_hint')}
          >
            <Input
              aria-label={`${t('assistant.settings.endpoint_other')} ${PROTOCOL_LABELS[entry]?.()}`}
              value={extra[entry] ?? ''}
              maxLength={300}
              autoComplete="off"
              invalid={Boolean(problems[entry])}
              placeholder="https://"
              onChange={(event) => setExtra((current) => ({ ...current, [entry]: event.target.value }))}
              className="font-mono text-[length:var(--text-12)]"
            />
          </Field>
        ))}
        <Divider />
        {/* An edit opens with an empty password box because the plaintext is not ours to show again. The
            field still has to say that a key is stored, or the reader reads the empty box as "my key is
            gone" — the placeholder carries the last four characters, and the hint says blank keeps it. */}
        <Field label={t('assistant.settings.api_key')} hint={problems.api_key ?? apiKeyFieldHint}>
          <Input
            type={showKey ? 'text' : 'password'}
            value={apiKey}
            maxLength={4096}
            autoComplete="off"
            invalid={Boolean(problems.api_key)}
            leading={<KeyRound size={13} />}
            placeholder={apiKeyPlaceholder}
            onChange={(event) => setApiKey(event.target.value)}
            className="font-mono text-[length:var(--text-12)]"
            // The plaintext is the reader's own, typed seconds ago and not yet stored. Seeing it is how a
            // paste that lost a character gets noticed before it becomes a 401 nobody can explain.
            trailing={(
              <button
                type="button"
                aria-label={t(showKey ? 'assistant.settings.api_key_hide' : 'assistant.settings.api_key_show')}
                onClick={() => setShowKey((value) => !value)}
                className="flex size-5 items-center justify-center rounded-[var(--r-sm)] text-[var(--text-quaternary)] hover:text-[var(--text-secondary)]"
              >
                {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
            )}
          />
        </Field>
        {/* The test sits under the box rather than behind a save: what a reader wants to know about a key
            they just pasted is whether it works, and making them store it first is the wrong order. */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <Button
            size="sm"
            variant="secondary"
            disabled={!canProbe || probing}
            onClick={() => void probeDraft()}
          >
            {probing ? t('assistant.keys.probe_running') : t('assistant.keys.probe')}
          </Button>
          {draftProbes.map((entry, index) => (
            <span
              key={index}
              className={cn(
                'tabular text-[length:var(--text-11)]',
                entry.outcome === 'passed'
                  ? 'text-[var(--text-secondary)]'
                  : entry.outcome === 'failed' ? 'text-[var(--danger)]' : 'text-[var(--text-quaternary)]',
              )}
              title={entry.reason ? t(`assistant.keys.probe_reason.${entry.reason}`) : undefined}
            >
              <span className="font-mono">····{entry.keyHint}</span>
              {' '}
              {entry.outcome === 'passed'
                ? t('assistant.keys.probe_passed')
                : entry.outcome === 'failed' ? t('assistant.keys.probe_failed') : t('assistant.keys.probe_unknown')}
              {entry.outcome === 'passed' && entry.latencyMs !== null
                ? ` ${t('assistant.keys.probe_latency', { ms: entry.latencyMs })}`
                : ''}
            </span>
          ))}
          {editing && ringCount > 0 && (
            <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">
              {t('assistant.settings.ring_count', { count: ringCount })}
            </span>
          )}
        </div>
        {probeFailure && (
          <p role="alert" className="mt-1.5 text-[length:var(--text-11-5)] text-[var(--danger)]">
            {t('assistant.keys.probe_draft_failed' as MessageKey)}
            {probeFailure ? ` ${probeFailure}` : ''}
          </p>
        )}
        {!editing && (
          <>
            <Field label={t('assistant.settings.models')} hint={t('assistant.settings.models_hint')}>
              <Input value={models} onChange={(event) => setModels(event.target.value)} className="font-mono text-[length:var(--text-12)]" />
            </Field>
            {/* The preset's ids are a guess about this account. This is the question that replaces the
                guess, asked of the address and key the reader has already typed, before anything is
                saved — and the reason the button names what it is waiting for rather than sitting
                disabled without explanation. */}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                icon={<Download size={13} />}
                disabled={!canList}
                onClick={() => setListing(true)}
              >
                {t('assistant.settings.models_fetch')}
              </Button>
              {!canList && (
                <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                  {t('assistant.settings.models_fetch_hint')}
                </span>
              )}
            </div>
          </>
        )}
      </div>

      {failure && <SaveFailure failure={failure} />}

      {listing && (
        <ModelPickerDialog
          draft={{ protocol, baseUrl: baseUrl.trim(), apiKey: parseProviderKeys(apiKey)[0] ?? '', label: label.trim() || chosen.label }}
          existing={models.split(',').map((entry) => entry.trim()).filter(Boolean)}
          onPicked={(ids) => setModels(ids.join(', '))}
          onClose={() => setListing(false)}
        />
      )}
    </Modal>
  )
}

export function ModelForm({ provider, onClose, onAdd }: {
  provider: AssistantProvider | null
  onClose: () => void
  /** The write itself, awaited: the id stays in the box and the reason stays on the screen until it says yes. */
  onAdd: (body: Record<string, unknown>, report: ReportFailure) => Promise<boolean>
}) {
  const [model, setModel] = useState('')
  const [icon, setIcon] = useState('')
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<WriteFailure | null>(null)
  useEffect(() => {
    setModel('')
    setIcon('')
    setFailure(null)
  }, [provider])

  const submit = async () => {
    if (!provider || saving) return
    setSaving(true)
    setFailure(null)
    const ok = await onAdd({ providerId: provider.id, model: model.trim(), icon }, setFailure)
    setSaving(false)
    if (!ok) {
      setFailure(refusalFor)
      return
    }
    onClose()
  }

  return (
    <Modal
      open={!!provider}
      onClose={onClose}
      dismissible={!saving}
      title={t('assistant.settings.add_model')}
      width={420}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
          <Button
            icon={<Plus size={14} />}
            loading={saving}
            disabled={!model.trim()}
            onClick={() => void submit()}
          >
            {t('assistant.settings.add_model')}
          </Button>
        </>
      )}
    >
      {/* Which provider the id will be filed under is the one thing the reader can get wrong here, and
          the dialog's own title only says what is being added. */}
      {provider && (
        <p className="mb-2.5 flex items-center gap-1.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          <KeyRound size={12} className="shrink-0" />
          <span className="min-w-0 truncate">{provider.label}</span>
        </p>
      )}
      <Field label={t('assistant.settings.model_id')} hint={provider?.baseUrl}>
        <Input value={model} maxLength={120} autoFocus onChange={(event) => setModel(event.target.value)} className="font-mono text-[length:var(--text-12)]" />
      </Field>
      <AssistantIconField
        value={icon}
        fallback={provider ? iconForModel({ icon: '', model, label: model }, provider) : ''}
        onChange={setIcon}
      />
      {failure && <div className="mt-3"><SaveFailure failure={failure} /></div>}
    </Modal>
  )
}

