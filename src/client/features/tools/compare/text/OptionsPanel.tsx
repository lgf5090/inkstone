/**
 * The comparison options, all of which change the answer rather than the look.
 *
 * Every switch here is applied to the line keys before two lines are judged equal, so turning one on
 * can make a change disappear from the count and from the exported patch. The range boxes are for
 * reading one section of two long files; everything outside them is left alone.
 */
import { useEffect, useId, useState, type KeyboardEvent } from 'react'
import { Button } from '../../../../components/primitives'
import { Input, SettingRow, Switch } from '../../../../components/form'
import { regexProblemCode } from '@shared/tools/compare/engine'
import type { LineRange, TextCompareOptions } from '@shared/tools/compare/types'
import { cn } from '../../../../lib/cn'
import { isImeComposing } from '../../../../lib/ime'
import { t } from '../../../../lib/i18n'

function rangeText(range: LineRange | null, field: 'from' | 'to'): string {
  return range ? String(range[field]) : ''
}

export function OptionsPanel({
  options,
  onChange,
  onReset,
}: {
  options: TextCompareOptions
  onChange: (patch: Partial<TextCompareOptions>) => void
  onReset: () => void
}) {
  const [regexDraft, setRegexDraft] = useState(options.ignoreRegex)
  const [drafts, setDrafts] = useState({
    leftFrom: rangeText(options.leftRange, 'from'),
    leftTo: rangeText(options.leftRange, 'to'),
    rightFrom: rangeText(options.rightRange, 'from'),
    rightTo: rangeText(options.rightRange, 'to'),
  })
  const [rangeInvalid, setRangeInvalid] = useState({ left: false, right: false })
  const regexId = useId()
  const regexErrorId = useId()
  const code = regexProblemCode(regexDraft)
  const regexMessage = code === 'syntax'
    ? t('tools.compare.option.regex_syntax')
    : code === 'unsafe'
      ? t('tools.compare.option.regex_unsafe')
      : null

  // Options can change from outside the panel (opening a saved project, Reset); drafts follow them.
  useEffect(() => {
    setRegexDraft(options.ignoreRegex)
  }, [options.ignoreRegex])
  useEffect(() => {
    setDrafts({
      leftFrom: rangeText(options.leftRange, 'from'),
      leftTo: rangeText(options.leftRange, 'to'),
      rightFrom: rangeText(options.rightRange, 'from'),
      rightTo: rangeText(options.rightRange, 'to'),
    })
    setRangeInvalid({ left: false, right: false })
  }, [options.leftRange, options.rightRange])

  const commitRange = (side: 'left' | 'right') => {
    const fromText = drafts[`${side}From`].trim()
    const toText = drafts[`${side}To`].trim()
    const key = side === 'left' ? 'leftRange' : 'rightRange'
    if (!fromText && !toText) {
      setRangeInvalid((current) => ({ ...current, [side]: false }))
      if (options[key] !== null) onChange({ [key]: null })
      return
    }
    // A half-filled range is not committed yet; the reader may still be typing the other bound.
    if (!fromText || !toText) return
    const from = Number.parseInt(fromText, 10)
    const to = Number.parseInt(toText, 10)
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 1 || to < 1 || from > to) {
      setRangeInvalid((current) => ({ ...current, [side]: true }))
      return
    }
    setRangeInvalid((current) => ({ ...current, [side]: false }))
    onChange({ [key]: { from, to } })
  }

  const changeRange = (side: 'left' | 'right', field: 'from' | 'to', raw: string) => {
    setDrafts((current) => ({ ...current, [`${side}${field === 'from' ? 'From' : 'To'}`]: raw }))
  }

  return (
    <div className="flex flex-col rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3">
      <SettingRow title={t('tools.compare.option.ignore_whitespace')} description={t('tools.compare.option.ignore_whitespace_desc')}>
        <Switch
          checked={options.ignoreWhitespace}
          onChange={(value) => onChange({ ignoreWhitespace: value })}
          label={t('tools.compare.option.ignore_whitespace')}
        />
      </SettingRow>
      <SettingRow title={t('tools.compare.option.ignore_case')} description={t('tools.compare.option.ignore_case_desc')}>
        <Switch
          checked={options.ignoreCase}
          onChange={(value) => onChange({ ignoreCase: value })}
          label={t('tools.compare.option.ignore_case')}
        />
      </SettingRow>
      <SettingRow title={t('tools.compare.option.ignore_line_endings')} description={t('tools.compare.option.ignore_line_endings_desc')}>
        <Switch
          checked={options.ignoreLineEndings}
          onChange={(value) => onChange({ ignoreLineEndings: value })}
          label={t('tools.compare.option.ignore_line_endings')}
        />
      </SettingRow>
      <SettingRow title={t('tools.compare.option.ignore_regex')} description={t('tools.compare.option.ignore_regex_desc')}>
        <div className="flex flex-col items-end gap-1">
          <Input
            id={regexId}
            value={regexDraft}
            onChange={(event) => {
              const value = event.target.value
              setRegexDraft(value)
              if (!regexProblemCode(value)) onChange({ ignoreRegex: value })
            }}
            placeholder={t('tools.compare.option.regex_placeholder')}
            aria-label={t('tools.compare.option.ignore_regex')}
            aria-invalid={Boolean(regexMessage)}
            aria-describedby={regexMessage ? regexErrorId : undefined}
            invalid={Boolean(regexMessage)}
            spellCheck={false}
            className="w-[220px] font-mono text-[length:var(--text-12)]"
          />
          {regexMessage && <span id={regexErrorId} role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{regexMessage}</span>}
        </div>
      </SettingRow>

      <SettingRow title={t('tools.compare.option.ranges')} description={t('tools.compare.option.ranges_desc')}>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <RangeBoxes
            label={t('tools.compare.text.left')}
            from={drafts.leftFrom}
            to={drafts.leftTo}
            active={Boolean(options.leftRange)}
            invalid={rangeInvalid.left}
            onChange={(field, value) => changeRange('left', field, value)}
            onCommit={() => commitRange('left')}
          />
          <RangeBoxes
            label={t('tools.compare.text.right')}
            from={drafts.rightFrom}
            to={drafts.rightTo}
            active={Boolean(options.rightRange)}
            invalid={rangeInvalid.right}
            onChange={(field, value) => changeRange('right', field, value)}
            onCommit={() => commitRange('right')}
          />
        </div>
      </SettingRow>

      <div className="flex justify-end py-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setRegexDraft('')
            setDrafts({ leftFrom: '', leftTo: '', rightFrom: '', rightTo: '' })
            setRangeInvalid({ left: false, right: false })
            onReset()
          }}
        >
          {t('tools.compare.option.reset')}
        </Button>
      </div>
    </div>
  )
}

function RangeBoxes({
  label,
  from,
  to,
  active,
  invalid,
  onChange,
  onCommit,
}: {
  label: string
  from: string
  to: string
  active: boolean
  invalid: boolean
  onChange: (field: 'from' | 'to', value: string) => void
  onCommit: () => void
}) {
  const errorId = useId()
  const commitOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) return
    if (event.key === 'Enter') {
      event.preventDefault()
      onCommit()
    }
  }
  return (
    <fieldset
      aria-invalid={invalid}
      aria-describedby={invalid ? errorId : undefined}
      className={cn(
        'flex items-center gap-1 rounded-[var(--r-sm)] border px-1.5 py-1',
        invalid ? 'border-[var(--danger)]' : active ? 'border-[var(--accent)]/50' : 'border-[var(--border-subtle)]',
      )}
    >
      <legend className="px-1 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{label}</legend>
      <Input
        type="number"
        min={1}
        value={from}
        onChange={(event) => onChange('from', event.target.value)}
        onBlur={onCommit}
        onKeyDown={commitOnEnter}
        aria-label={`${label} ${t('tools.compare.option.range_from')}`}
        aria-invalid={invalid}
        placeholder={t('tools.compare.option.range_from')}
        className="h-7 w-[64px] px-1.5 text-center font-mono text-[length:var(--text-11)]"
      />
      <span aria-hidden="true" className="text-[var(--text-quaternary)]">–</span>
      <Input
        type="number"
        min={1}
        value={to}
        onChange={(event) => onChange('to', event.target.value)}
        onBlur={onCommit}
        onKeyDown={commitOnEnter}
        aria-label={`${label} ${t('tools.compare.option.range_to')}`}
        aria-invalid={invalid}
        placeholder={t('tools.compare.option.range_to')}
        className="h-7 w-[64px] px-1.5 text-center font-mono text-[length:var(--text-11)]"
      />
      {invalid && (
        <span id={errorId} role="alert" className="basis-full pt-0.5 text-[length:var(--text-10-5)] text-[var(--danger)]">{t('tools.compare.option.range_invalid')}</span>
      )}
    </fieldset>
  )
}