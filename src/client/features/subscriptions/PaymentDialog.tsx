/**
 * Correcting one receipt.
 *
 * Only the four fields a receipt actually carries are editable. The period it bought is not one of them:
 * moving a receipt's dates would silently move the subscription's expiry with it, and a reader fixing a
 * typo in an amount should not have to reason about that.
 */
import { useId, useState, type ReactElement } from 'react'
import { t } from '../../lib/i18n'
import { Button } from '../../components/primitives'
import { Field, Input, Select } from '../../components/form'
import { Modal } from '../../components/overlay'
import { DatePicker } from '../../components/date-picker'
import { formatDateInputInTimezone } from '@shared/subscriptions/time'
import { CURRENCY_CODES, type CurrencyCode, type PaymentRecord } from '@shared/subscriptions/model'

export function PaymentDialog({
  payment,
  timezone,
  saving,
  onClose,
  onSubmit,
  refund = false,
}: {
  payment: PaymentRecord | null
  timezone: string
  saving: boolean
  onClose: () => void
  onSubmit: (patch: { date: string; amount: number; currency: CurrencyCode; note: string }) => Promise<boolean>
  refund?: boolean
}): ReactElement {
  const formId = useId()
  const [date, setDate] = useState(formatDateInputInTimezone(payment?.paidAt ?? Date.now(), timezone))
  const [amount, setAmount] = useState(payment ? String(Math.abs(payment.amount)) : '')
  const [currency, setCurrency] = useState<CurrencyCode>(payment?.currency ?? 'CNY')
  const [note, setNote] = useState(payment?.note ?? '')

  const submit = async (): Promise<void> => {
    const ok = await onSubmit({
      date,
      amount: amount === '' ? 0 : Number(amount),
      currency,
      note: note.trim(),
    })
    if (ok) onClose()
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={refund ? t('subscriptions.payments.refund') : t('subscriptions.payments.edit')}
      width={420}
      bodyClassName="px-4 py-3"
      footer={(
        <div className="flex w-full items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t('subscriptions.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={saving}>{t('subscriptions.save')}</Button>
        </div>
      )}
    >
      <form
        id={formId}
        onSubmit={(event) => { event.preventDefault(); void submit() }}
        className="space-y-3"
      >
        <div className="grid grid-cols-2 gap-2.5">
          <Field label={t('subscriptions.renew.date')}>
            <DatePicker label={t('subscriptions.renew.date')} value={date} onChange={setDate} timezone={timezone} />
          </Field>
          <Field label={t('subscriptions.payments.amount')}>
            <Input type="number" min={0} step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} />
          </Field>
        </div>
        {/* Charged in the wrong currency is as common a typo as the wrong amount — a plan billed in HKD
            recorded as HKD-amount-in-CNY is a month of spending that reads high. The worker already
            accepted a currency here; only this form had not offered one. */}
        <div className="grid grid-cols-2 gap-2.5">
          <Field label={t('subscriptions.form.currency')}>
            <Select value={currency} onChange={(event) => setCurrency(event.target.value as CurrencyCode)}>
              {CURRENCY_CODES.map((code) => <option key={code} value={code}>{code}</option>)}
            </Select>
          </Field>
          <Field label={t('subscriptions.renew.note')}>
            <Input value={note} onChange={(event) => setNote(event.target.value)} />
          </Field>
        </div>
      </form>
    </Modal>
  )
}
