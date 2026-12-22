import { type ReactNode } from 'react'

import type { AssistantCustomParam, AssistantModel, AssistantModelKind, AssistantModelPurpose, AssistantParamType, AssistantPricePeriod, AssistantReasoning } from '@shared/assistant'
import { formatTokenStep } from '@shared/assistant'

import type { AssistantModelModality, AssistantProtocol } from '@shared/assistant'

import { ChipRow } from './assistant-settings-shared'

import { t } from '../../lib/i18n'
import { Field, Input } from '../../components/form'

export const PURPOSE_KEYS: Record<AssistantModelPurpose, Parameters<typeof t>[0]> = {
  chat: 'assistant.model.purpose.chat',
  image_generate: 'assistant.model.purpose.image_generate',
  image_edit: 'assistant.model.purpose.image_edit',
  realtime: 'assistant.model.purpose.realtime',
}

export const PROTOCOL_NAMES: Record<AssistantProtocol, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
}

export const KIND_KEYS: Record<AssistantModelKind, Parameters<typeof t>[0]> = {
  text: 'assistant.model.kind.text',
  image: 'assistant.model.kind.image',
  embedding: 'assistant.model.kind.embedding',
  rerank: 'assistant.model.kind.rerank',
}

export const PARAM_TYPE_KEYS: Record<AssistantParamType, Parameters<typeof t>[0]> = {
  string: 'assistant.model.type_string',
  number: 'assistant.model.type_number',
  boolean: 'assistant.model.type_boolean',
}

export interface ModelDraft {
  label: string
  /** A stored mark, or '' to infer one from the model id and provider. */
  icon: string
  purpose: AssistantModelPurpose
  kind: AssistantModelKind
  supportsTools: boolean
  /** The account's standing refusal, kept apart from `supportsTools`: that is the vendor's claim, this is
   *  what the reader will let the model do. See `AssistantModel.noTools`. */
  noTools: boolean
  /** The three switches the model row now draws as its own icons, edited at their full depth here. */
  reasoning: AssistantReasoning
  vision: boolean
  /** The three token numbers, each of which may be left empty — see the fields' own hints for what a
   *  blank one means. None of them is required, and a blank is not the same as typing the default in. */
  contextTokens: number | null
  maxInputTokens: number | null
  maxOutputTokens: number | null
  modalities: AssistantModelModality[]
  temperature: number | null
  topP: number | null
  customParams: AssistantCustomParam[]
  /** Null means the model is called on whatever wire its provider speaks. */
  protocol: AssistantProtocol | null
  /** The model to try when this one cannot answer at all. Null is no spare, which is what most models are. */
  fallbackModelId: string | null
  /** What a million tokens cost, so the usage screen can put a number on a turn. Blank is unpriced. */
  inputPrice: number | null
  outputPrice: number | null
  priceCurrency: string
  /** The windows that override the base price; an empty list leaves the base rates as the whole story. */
  pricePeriods: AssistantPricePeriod[]
}

export function draftFromModel(model: AssistantModel): ModelDraft {
  return {
    label: model.label,
    icon: model.icon,
    purpose: model.purpose,
    kind: model.kind,
    supportsTools: model.supportsTools,
    noTools: model.noTools === true,
    reasoning: model.reasoning,
    vision: model.vision,
    contextTokens: model.contextTokens,
    maxInputTokens: model.maxInputTokens,
    modalities: [...model.modalities],
    maxOutputTokens: model.maxOutputTokens,
    temperature: model.temperature,
    topP: model.topP,
    customParams: model.customParams.map((param) => ({ ...param })),
    protocol: model.protocol,
    fallbackModelId: model.fallbackModelId,
    inputPrice: model.inputPrice,
    outputPrice: model.outputPrice,
    priceCurrency: model.priceCurrency,
    pricePeriods: model.pricePeriods.map((period) => ({ ...period, days: [...period.days] })),
  }
}

/** A typed price, or null for a field the reader has cleared. */
export function priceValue(raw: string): number | null {
  if (!raw.trim()) return null
  const numeric = Number(raw)
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null
}

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const

/** A stable handle for a new window; usage rows keep pointing at it after the list is reordered. */
export function newPricePeriodId(): string {
  const random = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  return `p${random.replace(/[^a-z0-9]/gi, '').slice(0, 20)}`
}

export function periodPricePlaceholder(base: number | null): string {
  return base === null ? t('assistant.model.price_period_inherit') : String(base)
}

export const MODALITY_KEYS: Record<AssistantModelModality, Parameters<typeof t>[0]> = {
  audio: 'assistant.model.modality.audio',
}

/**
 * One of the three token numbers: the field, its quick picks, and what a blank one means.
 *
 * Drawn as a full-width row rather than a third of one, because the picks are a row of seven buttons wide: in a
 * column each set wrapped onto three ragged lines and the three settings read as one crowded block.
 *
 * The box around the number and the note it inherits is a wrapper, not the control, so `Field` names the group
 * and this field's input carries its own `aria-label` — the label the row's title would otherwise have to lend.
 */
export function TokenField({ labelKey, hintKey, value, inherited, steps, columns = 5, warning, onChange }: {
  labelKey: Parameters<typeof t>[0]
  hintKey: Parameters<typeof t>[0]
  value: number | null
  /** The account ceiling that answers while this field is empty, named beside it so the reader can see it. */
  inherited: number
  steps: readonly number[]
  columns?: 3 | 5 | 6 | 7
  /** Said under the field's own note rather than as a toast, because it belongs to this number. */
  warning?: ReactNode
  onChange: (tokens: number | null) => void
}) {
  const label = t(labelKey)
  return (
    <Field
      label={label}
      hint={(
        <>
          {t(hintKey)}
          {warning && <span className="mt-0.5 block text-[var(--warning)]">{warning}</span>}
        </>
      )}
    >
      {/* The note on the right is what a narrow dialog used to clip: it has a line of its own to fall back
          to, and a fixed input and unshrunk note otherwise never squeeze past the panel's edge. */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <Input
          type="number"
          inputMode="numeric"
          aria-label={label}
          value={value ?? ''}
          placeholder={t('assistant.model.unset')}
          onChange={(event) => onChange(numberOrNull(event.target.value))}
          className="w-36 shrink-0"
        />
        <span className="shrink-0 text-right text-[length:var(--text-10-5)] tabular-nums text-[var(--text-quaternary)]">
          {value === null ? t('assistant.model.value_inherited', { tokens: formatTokenStep(inherited) }) : t('assistant.model.value_own')}
        </span>
      </div>
      <ChipRow label={label} steps={steps} value={value} columns={columns} onPick={onChange} />
    </Field>
  )
}

export function numberOrNull(value: string): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const numeric = Math.trunc(Number(trimmed))
  return Number.isFinite(numeric) ? numeric : null
}

