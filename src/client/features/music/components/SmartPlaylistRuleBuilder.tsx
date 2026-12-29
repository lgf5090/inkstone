/** Visual condition-group builder for smart playlist rules V2. */
import { useId, type ReactElement } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { SmartPlaylistCondition, SmartPlaylistRulesV2 } from '@shared/music/model'
import { Button, IconButton } from '../../../components/primitives'
import { Checkbox, Input, Segmented, Select } from '../../../components/form'
import { musicText } from './labels'
import {
  SMART_CONDITION_MAX,
  SMART_FIELD_OPTIONS,
  SMART_LIMIT_MAX,
  SMART_LIMIT_MIN,
  SMART_MATCH_OPTIONS,
  SMART_OP_OPTIONS,
  SMART_SORT_OPTIONS,
  SMART_SOURCE_OPTIONS,
  conditionForField,
  conditionForOp,
  createEmptyCondition,
  fieldTypeOf,
  type SmartPlaylistFieldType,
} from '../smart-playlist-editor'

function betweenValue(condition: SmartPlaylistCondition): [number, number] {
  if (Array.isArray(condition.value)) {
    return [Number(condition.value[0]) || 0, Number(condition.value[1]) || 0]
  }
  const scalar = typeof condition.value === 'number' && Number.isFinite(condition.value) ? condition.value : 0
  return [scalar, scalar]
}

function conditionValueInput(
  condition: SmartPlaylistCondition,
  disabled: boolean,
  index: number,
  update: (next: SmartPlaylistCondition) => void,
): ReactElement {
  const type: SmartPlaylistFieldType = fieldTypeOf(condition.field)
  if (type === 'boolean') {
    return <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{musicText('music.smart.condition_boolean_hint')}</span>
  }
  if (type === 'number') {
    if (condition.op === 'between') {
      const [min, max] = betweenValue(condition)
      return (
        <div className="flex min-w-0 flex-1 items-center gap-[var(--sp-1)]">
          <Input
            type="number"
            value={String(min)}
            disabled={disabled}
            aria-label={musicText('music.smart.condition_between_min', { index: index + 1 })}
            onChange={(event) => update({ ...condition, value: [Number(event.target.value) || 0, max] })}
          />
          <span className="text-[var(--text-tertiary)]">–</span>
          <Input
            type="number"
            value={String(max)}
            disabled={disabled}
            aria-label={musicText('music.smart.condition_between_max', { index: index + 1 })}
            onChange={(event) => update({ ...condition, value: [min, Number(event.target.value) || 0] })}
          />
        </div>
      )
    }
    const scalar = typeof condition.value === 'number' && Number.isFinite(condition.value) ? condition.value : 0
    return (
      <Input
        type="number"
        value={String(scalar)}
        disabled={disabled}
        wrapperClassName="min-w-0 flex-1"
        aria-label={musicText('music.smart.condition_value', { index: index + 1 })}
        onChange={(event) => update({ ...condition, value: Number(event.target.value) || 0 })}
      />
    )
  }
  return (
    <Input
      value={typeof condition.value === 'string' ? condition.value : ''}
      maxLength={100}
      disabled={disabled}
      wrapperClassName="min-w-0 flex-1"
      aria-label={musicText('music.smart.condition_value', { index: index + 1 })}
      onChange={(event) => update({ ...condition, value: event.target.value })}
    />
  )
}

export function SmartPlaylistRuleBuilder({
  idPrefix,
  rules,
  onChange,
  disabled,
}: {
  idPrefix: string
  rules: SmartPlaylistRulesV2
  onChange: (next: SmartPlaylistRulesV2) => void
  disabled: boolean
}): ReactElement {
  const conditionsId = useId()
  const updateCondition = (index: number, next: SmartPlaylistCondition): void => {
    onChange({
      ...rules,
      conditions: rules.conditions.map((condition, position) => (position === index ? next : condition)),
    })
  }
  const removeCondition = (index: number): void => {
    onChange({ ...rules, conditions: rules.conditions.filter((_, position) => position !== index) })
  }

  return (
    <div className="flex flex-col gap-[var(--sp-3)]">
      <div className="flex flex-col gap-1">
        <label htmlFor={`${idPrefix}-query`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
          {musicText('music.smart.query_label')}
        </label>
        <Input
          id={`${idPrefix}-query`}
          value={rules.query}
          maxLength={200}
          disabled={disabled}
          onChange={(event) => onChange({ ...rules, query: event.target.value })}
        />
      </div>

      <Segmented
        value={rules.source}
        options={SMART_SOURCE_OPTIONS.map((option) => ({ value: option.value, label: musicText(option.labelKey) }))}
        onChange={(source) => onChange({ ...rules, source })}
        label={musicText('music.smart.source_label')}
        disabled={disabled}
      />

      <div className="flex flex-col gap-[var(--sp-2)]" role="group" aria-labelledby={conditionsId}>
        <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)]">
          <span id={conditionsId} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText('music.smart.conditions_label')}
          </span>
          <Segmented
            value={rules.match}
            options={SMART_MATCH_OPTIONS.map((option) => ({ value: option.value, label: musicText(option.labelKey) }))}
            onChange={(match) => onChange({ ...rules, match: match === 'any' ? 'any' : 'all' })}
            label={musicText('music.smart.match_label')}
            disabled={disabled}
          />
        </div>
        {rules.conditions.length === 0 && (
          <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {musicText('music.smart.conditions_empty')}
          </p>
        )}
        {rules.conditions.map((condition, index) => {
          const type = fieldTypeOf(condition.field)
          const ops = SMART_OP_OPTIONS[type]
          return (
            <div
              key={`${index}-${condition.field}`}
              className="flex flex-wrap items-center gap-[var(--sp-1)] rounded-[var(--r-sm)] border border-[var(--border-subtle)] p-[var(--sp-2)]"
            >
              <Select
                density="sm"
                value={condition.field}
                disabled={disabled}
                wrapperClassName="w-auto min-w-[110px]"
                aria-label={musicText('music.smart.condition_field', { index: index + 1 })}
                onChange={(event) => {
                  const field = SMART_FIELD_OPTIONS.find((option) => option.field === event.target.value)?.field
                  if (field) updateCondition(index, conditionForField(condition, field))
                }}
              >
                {SMART_FIELD_OPTIONS.map((option) => (
                  <option key={option.field} value={option.field}>{musicText(option.labelKey)}</option>
                ))}
              </Select>
              <Select
                density="sm"
                value={condition.op}
                disabled={disabled}
                wrapperClassName="w-auto min-w-[100px]"
                aria-label={musicText('music.smart.condition_op', { index: index + 1 })}
                onChange={(event) => {
                  const op = ops.find((option) => option.op === event.target.value)?.op
                  if (op) updateCondition(index, conditionForOp(condition, op))
                }}
              >
                {ops.map((option) => (
                  <option key={option.op} value={option.op}>{musicText(option.labelKey)}</option>
                ))}
              </Select>
              {conditionValueInput(condition, disabled, index, (next) => updateCondition(index, next))}
              <IconButton
                size="xs"
                label={musicText('music.smart.condition_remove', { index: index + 1 })}
                disabled={disabled}
                onClick={() => removeCondition(index)}
              >
                <Trash2 size={13} />
              </IconButton>
            </div>
          )
        })}
        <div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            icon={<Plus size={14} />}
            disabled={disabled || rules.conditions.length >= SMART_CONDITION_MAX}
            onClick={() => onChange({ ...rules, conditions: [...rules.conditions, createEmptyCondition()] })}
          >
            {musicText('music.smart.condition_add')}
          </Button>
        </div>
      </div>

      <div className="grid gap-[var(--sp-2)] sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-sort`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText('music.smart.sort_label')}
          </label>
          <Select
            id={`${idPrefix}-sort`}
            value={rules.sort}
            disabled={disabled}
            onChange={(event) => {
              const sort = SMART_SORT_OPTIONS.find((option) => option.value === event.target.value)?.value ?? 'recent'
              onChange({ ...rules, sort })
            }}
          >
            {SMART_SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{musicText(option.labelKey)}</option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-limit`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText('music.smart.limit_label')}
          </label>
          <Input
            id={`${idPrefix}-limit`}
            type="number"
            min={SMART_LIMIT_MIN}
            max={SMART_LIMIT_MAX}
            step={1}
            value={String(rules.limit)}
            disabled={disabled}
            onChange={(event) => onChange({
              ...rules,
              limit: Math.min(SMART_LIMIT_MAX, Math.max(SMART_LIMIT_MIN, Number(event.target.value) || SMART_LIMIT_MIN)),
            })}
          />
        </div>
      </div>

      <Checkbox
        checked={rules.favoritesOnly}
        disabled={disabled}
        label={musicText('music.smart.favorites_only')}
        onChange={(favoritesOnly) => onChange({ ...rules, favoritesOnly })}
      />
    </div>
  )
}
