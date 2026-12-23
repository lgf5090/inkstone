import { useId, type Ref } from 'react'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { t } from '../../../lib/i18n'
import { Input } from '../../../components/form'
import type { CellEditControl } from './grid-enhancements'

export function GridEditCell({
  inputRef,
  column,
  value,
  inputType,
  control,
  fkOptions,
  onChange,
  onCommit,
  onCancel,
}: {
  inputRef: Ref<HTMLInputElement | HTMLSelectElement>
  column: string
  value: string
  inputType: 'date' | 'time' | 'datetime-local' | undefined
  control: CellEditControl | null
  fkOptions: string[]
  onChange: (value: string) => void
  onCommit: (value?: string) => void
  onCancel: () => void
}) {
  const listId = useId()

  if (control) {
    const options = [...control.options]
    if (value && !options.some((option) => option.value === value)) {
      options.unshift({ value, label: value })
    }
    return (
      <select
        ref={inputRef as Ref<HTMLSelectElement>}
        value={value}
        onChange={(event) => {
          const next = event.target.value
          onChange(next)
          onCommit(next)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onCancel()
          } else if (isEnterKey(event)) {
            event.stopPropagation()
            onCommit()
          }
        }}
        onClick={(event) => event.stopPropagation()}
        aria-label={column}
        className="h-[32px] w-full rounded-none border-2 border-[var(--accent)] bg-[var(--bg-inset)] px-1 text-[length:var(--text-12)] text-[var(--text-primary)] outline-none"
      >
        {!value && <option value="" disabled>{t('development.database.grid.edit_placeholder')}</option>}
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    )
  }

  return (
    <>
      <Input
        ref={inputRef as Ref<HTMLInputElement>}
        type={inputType ?? 'text'}
        value={value}
        list={fkOptions.length > 0 ? listId : undefined}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return
          if (isEnterKey(event)) {
            event.stopPropagation()
            onCommit()
          } else if (event.key === 'Escape') {
            event.stopPropagation()
            onCancel()
          }
        }}
        onClick={(event) => event.stopPropagation()}
        className="h-[32px] rounded-none border-2 border-[var(--accent)] px-1.5 text-[length:var(--text-12)]"
      />
      {fkOptions.length > 0 && (
        <datalist id={listId}>
          {fkOptions.map((option) => <option key={option} value={option} />)}
        </datalist>
      )}
    </>
  )
}