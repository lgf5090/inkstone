import { useEffect, useId, useState, type FormEvent, type ReactElement } from 'react'
import { Button } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { musicText } from '../../components/labels'

/** Small single-field dialog used for cloud drive rename, move and folder creation flows. */
export function R2TextDialog({
  open,
  title,
  description,
  label,
  initialValue = '',
  confirmLabel,
  allowEmpty = false,
  onClose,
  onSubmit,
}: {
  open: boolean
  title: string
  description?: string
  label: string
  initialValue?: string
  confirmLabel: string
  allowEmpty?: boolean
  onClose: () => void
  onSubmit: (value: string) => void | boolean | Promise<void | boolean>
}): ReactElement {
  const prefix = useId()
  const [value, setValue] = useState(initialValue)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (open) setValue(initialValue)
  }, [open, initialValue])

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const trimmed = value.trim()
    if ((!allowEmpty && !trimmed) || submitting) return
    setSubmitting(true)
    try {
      const answer = await onSubmit(trimmed)
      if (answer !== false) onClose()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={title} description={description} width={460}>
      <form className="flex flex-col gap-[var(--sp-3)]" onSubmit={submit}>
        <div className="flex flex-col gap-[var(--sp-1)]">
          <label htmlFor={`${prefix}-value`} className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {label}
          </label>
          <Input
            id={`${prefix}-value`}
            value={value}
            maxLength={255}
            onChange={(event) => setValue(event.target.value)}
          />
        </div>
        <div className="flex justify-end gap-[var(--sp-2)]">
          <Button variant="ghost" size="sm" type="button" onClick={onClose}>
            {musicText('common.cancel')}
          </Button>
          <Button variant="primary" size="sm" type="submit" disabled={submitting || (!allowEmpty && !value.trim())}>
            {confirmLabel}
          </Button>
        </div>
      </form>
    </Modal>
  )
}